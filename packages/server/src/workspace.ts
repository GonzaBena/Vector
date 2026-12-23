import {
  createDocument,
  findNode,
  newFromTemplate,
  readVct,
  type TraceOptions,
  type TracePreviewResult,
  type VctFile,
} from "@vector/core";
import { acquireDocLock, releaseDocLock, type LockOptions } from "./doc-lock";
import type { SystemFonts } from "./fonts/system";
import { canonicalPath, isUntitledPath } from "./paths";
import {
  commitTmp,
  isEexist,
  isEnoent,
  nodeFsFacade,
  removeIfExists,
  uniqueTmp,
  writeAtomic,
  writeExclusive,
  writeTmp,
  type DiskStamp,
  type FsFacade,
} from "./fs";
import {
  parseOperation,
  toVectorError,
  VectorError,
  type ActiveDocumentResult,
  type CloseResult,
  type EditorContextOperation,
  type FileOperation,
  type OpenResult,
  type Operation,
  type OperationName,
  type OperationResult,
  type ResultOf,
  type SaveResult,
  type SelectionResult,
  type SessionOperation,
} from "./protocol";
import { DocumentSession } from "./session";
import { vctEncoder } from "./vct-encoder";

export type WorkspaceDeps = {
  /** Loaded once per process by the caller and shared: the font scan is slow. */
  systemFonts: SystemFonts;
  /** Reads imported images/PDFs. Defaults to `fs.readFile`. */
  readFile?: (path: string) => Promise<Uint8Array>;
  /** Defaults to node:fs/promises. */
  fs?: FsFacade;
  /** How long after an edit its autosave is written (ms). Default 1000: what a crash can lose. */
  autosaveDelayMs?: number;
  /** Where autosave failures are reported. Defaults to stderr. */
  log?: (message: string) => void;
  /** Override process PID used for cross-process `.lock` files (for tests). */
  pid?: number;
  /** Override liveness check for `.lock` files (for tests). */
  isPidAlive?: (pid: number) => boolean;
};

export type OperationSource = "mcp" | "editor";

export type EditorSelectionState = {
  ids: string[];
  scope: string | null;
  layers: string[];
};

export type WorkspaceEvent =
  | {
      type: "changed";
      path: string;
      version: number;
      dirty: boolean;
      op: OperationName;
      label?: string;
      source?: OperationSource;
      clientName?: string;
    }
  | {
      type: "selection";
      path: string;
      ids: string[];
      scope: string | null;
      layers: string[];
      source?: OperationSource;
    }
  /** An autosave was written or, with `warning`, could not be. */
  | { type: "autosaved"; path: string; version: number; warning?: string }
  | { type: "moved"; from: string; to: string }
  | { type: "closed"; path: string };

type Of<K extends FileOperation["op"]> = Extract<FileOperation, { op: K }>;


/** An autosave being written to `tmp`, for whoever has the path's lock to put in place. */
type AutosaveJob = {
  tmp: string;
  /** The version of the document it has. */
  version: number;
  /** The file was saved meanwhile: it must not be put in place. */
  stale: boolean;
  /** Settles (never rejects) once `tmp` is written, or with the error, and then there is no `tmp`. */
  written: Promise<{ error?: unknown }>;
};

/**
 * An open document. `path` changes when a `saveAs` re-keys the session. `disk` is the file's
 * stamp at load or at the last successful save/create (undefined if it could not be read).
 * `persisted` is false for in-RAM (`untitled:<id>`) sessions until they are saved to disk.
 */
type Entry = {
  path: string;
  session: DocumentSession;
  disk: DiskStamp | undefined;
  persisted: boolean;
  /** There are edits that neither the autosave nor `autosaveJob` has. */
  autosaveDue?: boolean;
  autosaveTimer?: ReturnType<typeof setTimeout> | undefined;
  autosaveJob?: AutosaveJob | undefined;
  /** Why the last autosave could not be written, until one is (or the file is saved). */
  autosaveWarning?: string | undefined;
};

const AUTOSAVE_DELAY_MS = 1000;

const FILE_CHANGED_DETAIL = "el archivo cambió en disco desde que se abrió (otro proceso lo guardó)";

const autosavePath = (path: string) => `${path}.autosave`;

function writeFailed(path: string, e: unknown): VectorError {
  return new VectorError("WRITE_FAILED", `${path}: ${e instanceof Error ? e.message : String(e)}`);
}

/**
 * Connects in-memory DocumentSessions to `.vct` files: one session per path, one operation in
 * flight per path, atomic saves (`.tmp` + rename) and an autosave shortly after every change (at
 * most one per `autosaveDelayMs`, since it zips the whole document; closing writes it at once).
 * Operations do not wait for an autosave being written: only putting it in place takes a turn.
 */
export class Workspace {
  private readonly fs: FsFacade;
  private readonly sessions = new Map<string, Entry>();
  /** Tail of the operation chain for each path. */
  private readonly locks = new Map<string, Promise<void>>();
  /** Paths whose autosave failure was already logged. */
  private readonly warned = new Set<string>();
  private arrivals: Promise<void> = Promise.resolve();
  private readonly listeners = new Set<(e: WorkspaceEvent) => void>();
  private readonly openers = new Map<string, OperationSource>();
  /** Open paths currently opened or touched by an MCP client, with optional client name. */
  private readonly mcpDocs = new Map<string, { clientName?: string }>();
  private editorConnected = false;
  private activeDocPath: string | null = null;
  private readonly selections = new Map<string, EditorSelectionState>();

  constructor(private readonly deps: WorkspaceDeps) {
    this.fs = deps.fs ?? nodeFsFacade;
  }

  /** Syncs the hub's live active editor tab & selection into the workspace. */
  syncEditorContext(ctx: {
    editorConnected: boolean;
    activePath: string | null;
    selection?: EditorSelectionState;
  }): void {
    this.editorConnected = ctx.editorConnected;
    this.activeDocPath = ctx.activePath;
    if (ctx.activePath !== null && ctx.selection !== undefined) {
      this.selections.set(ctx.activePath, {
        ids: [...ctx.selection.ids],
        scope: ctx.selection.scope,
        layers: [...ctx.selection.layers],
      });
    }
  }

  /** Canonical path of the document currently active in the editor, if any. */
  activePath(): string | null {
    return this.activeDocPath;
  }

  /** The font index this workspace embeds from (the HTTP API lists and serves it). */
  get systemFonts(): SystemFonts {
    return this.deps.systemFonts;
  }

  handle<O extends Operation>(op: O, ctx?: { source?: OperationSource; clientName?: string }): Promise<ResultOf<O["op"]>>;
  handle(input: unknown, ctx?: { source?: OperationSource; clientName?: string }): Promise<OperationResult>;
  async handle(input: unknown, ctx: { source?: OperationSource; clientName?: string } = {}): Promise<OperationResult> {
    try {
      const parsed = parseOperation(input);
      // Canonicalizing is async: operations pass through it one at a time so that they still
      // claim their locks in arrival order.
      const prev = this.arrivals;
      let pass!: () => void;
      this.arrivals = new Promise<void>((r) => (pass = r));
      let pending: Promise<OperationResult>;
      try {
        await prev;
        // Hub/editor context operations may omit `path` (defaulting to the editor's active document).
        if (parsed.op === "getActiveDocument" || parsed.op === "getSelection" || parsed.op === "setSelection") {
          const canonOpt =
            "path" in parsed && typeof parsed.path === "string" ? await canonicalPath(parsed.path) : undefined;
          const resolvedOp = (canonOpt !== undefined ? { ...parsed, path: canonOpt } : parsed) as EditorContextOperation;
          pending = this.runEditorContextOp(resolvedOp, ctx.source);
        } else {
          // Documents are keyed by real path, so a symlink and its target are one session.
          const op = { ...parsed, path: await canonicalPath(parsed.path) } as Exclude<Operation, EditorContextOperation>;
          if (op.op === "newFromTemplate") op.templatePath = await canonicalPath(op.templatePath);
          if (op.op === "save" && op.saveAs !== undefined) op.saveAs = await canonicalPath(op.saveAs);
          const keys = op.op === "save" && op.saveAs !== undefined ? [op.path, op.saveAs] : [op.path];
          pending = this.withLock(keys, () => this.runAndNotify(op, ctx.source, ctx.clientName));
        }
      } finally {
        pass();
      }
      return await pending;
    } catch (e) {
      throw toVectorError(e);
    }
  }

  /** Calls `fn` for every event. Returns the function that unsubscribes it. */
  onEvent(fn: (e: WorkspaceEvent) => void): () => void {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  }

  /** The source of the operation that opened `path` (a canonical path), if it said. */
  openedBy(path: string): OperationSource | undefined {
    return this.openers.get(path);
  }

  /** Whether an MCP client opened or actively operated on `path` while open. */
  isMcpActive(path: string): boolean {
    return this.mcpDocs.has(path) || this.openers.get(path) === "mcp";
  }

  /** The MCP client name that opened or last operated on `path`, if reported. */
  mcpClient(path: string): string | undefined {
    return this.mcpDocs.get(path)?.clientName;
  }

  private emit(e: WorkspaceEvent): void {
    for (const fn of [...this.listeners]) {
      try {
        fn(e);
      } catch {
        // a faulty listener must not affect the operation
      }
    }
  }

  /** Runs `op` (inside its lock) and then emits what changed. */
  private async runAndNotify(
    op: Exclude<Operation, EditorContextOperation>,
    source: OperationSource | undefined,
    clientName: string | undefined,
  ): Promise<OperationResult> {
    const pre = this.sessions.get(op.path);
    const before = { version: pre?.session.version ?? 0, dirty: pre?.session.dirty ?? false };
    let result: OperationResult | undefined;
    let failure: { error: unknown } | undefined;
    try {
      result = await this.run(op, source, clientName);
    } catch (error) {
      failure = { error };
    }
    // After a saveAs the session lives on under `entry.path`.
    const entry = pre ?? this.sessions.get(op.path);
    if (op.op === "close") {
      if (failure === undefined) this.emit({ type: "closed", path: op.path });
    } else if (entry !== undefined && this.sessions.get(entry.path) === entry) {
      if (pre === undefined && failure === undefined && source !== undefined) {
        if (op.op === "open" || op.op === "create" || op.op === "newFromTemplate") this.openers.set(entry.path, source);
      }
      if (entry.path !== op.path) {
        const opener = this.openers.get(op.path);
        this.openers.delete(op.path);
        if (opener !== undefined) this.openers.set(entry.path, opener);
        const mcp = this.mcpDocs.get(op.path);
        this.mcpDocs.delete(op.path);
        if (mcp !== undefined) this.mcpDocs.set(entry.path, mcp);
        const sel = this.selections.get(op.path);
        this.selections.delete(op.path);
        if (sel !== undefined) this.selections.set(entry.path, sel);
        if (this.activeDocPath === op.path) this.activeDocPath = entry.path;
        this.emit({ type: "moved", from: op.path, to: entry.path });
      }
      if (failure === undefined && source === "mcp") {
        const prevMcp = this.mcpDocs.get(entry.path);
        const resolvedName = clientName ?? prevMcp?.clientName;
        this.mcpDocs.set(entry.path, resolvedName !== undefined ? { clientName: resolvedName } : {});
      }
      const after = { version: entry.session.version, dirty: entry.session.dirty };
      if (after.version !== before.version || after.dirty !== before.dirty) {
        const label = op.op === "commands" || op.op === "pasteNodes" ? op.label : undefined;
        const resolvedClient = source === "mcp" ? (clientName ?? this.mcpDocs.get(entry.path)?.clientName) : undefined;
        this.emit({
          type: "changed",
          path: entry.path,
          ...after,
          op: op.op,
          ...(label !== undefined ? { label } : {}),
          ...(source !== undefined ? { source } : {}),
          ...(resolvedClient !== undefined ? { clientName: resolvedClient } : {}),
        });
      }
    }
    if (failure !== undefined) throw failure.error;
    return result!;
  }

  private async runEditorContextOp(
    op: EditorContextOperation,
    source: OperationSource | undefined,
  ): Promise<ActiveDocumentResult | SelectionResult> {
    if (op.op === "getActiveDocument") {
      const openDocuments = [...this.sessions.values()].map((e) => ({
        path: e.path,
        name: e.session.document.name,
        dirty: e.session.dirty,
        persisted: e.persisted,
      }));
      const active = this.activeDocPath;
      if (active === null || !this.sessions.has(active)) {
        return {
          active: false,
          editorConnected: this.editorConnected,
          path: null,
          openDocuments,
        };
      }
      return this.withLock([active], async (): Promise<ActiveDocumentResult> => {
        const entry = this.sessions.get(active);
        if (!entry) {
          return { active: false, editorConnected: this.editorConnected, path: null, openDocuments };
        }
        const doc = entry.session.document;
        const selState = this.selections.get(active) ?? { ids: [], scope: null, layers: [] };
        const described = entry.session.describeSelection(
          selState.ids,
          selState.scope,
          selState.layers,
          this.editorConnected,
          active,
        );
        return {
          active: true,
          editorConnected: this.editorConnected,
          path: active,
          name: doc.name,
          persisted: entry.persisted,
          dirty: entry.session.dirty,
          colorMode: doc.colorMode,
          page: { width: doc.page.width, height: doc.page.height },
          selection: {
            ids: described.ids,
            count: described.count,
            bounds: described.bounds,
          },
          openDocuments,
        };
      });
    }

    const targetPath = op.path ?? this.activeDocPath;
    if (op.op === "getSelection") {
      if (targetPath === null) {
        return {
          path: null,
          editorConnected: this.editorConnected,
          ids: [],
          count: 0,
          scope: null,
          layers: [],
          bounds: null,
          pageBounds: null,
          items: [],
        };
      }
      return this.withLock([targetPath], async (): Promise<SelectionResult> => {
        let entry = this.sessions.get(targetPath);
        if (entry === undefined) {
          if (op.path === undefined) {
            return {
              path: null,
              editorConnected: this.editorConnected,
              ids: [],
              count: 0,
              scope: null,
              layers: [],
              bounds: null,
              pageBounds: null,
              items: [],
            };
          }
          if (isUntitledPath(targetPath)) throw new VectorError("NOT_OPEN", targetPath);
          entry = (await this.load(targetPath, "implicit")).entry;
        }
        const selState = this.selections.get(targetPath) ?? { ids: [], scope: null, layers: [] };
        return entry.session.describeSelection(
          selState.ids,
          selState.scope,
          selState.layers,
          this.editorConnected,
          targetPath,
        );
      });
    }

    // setSelection
    if (targetPath === null) {
      throw new VectorError("NOT_OPEN", "no hay ningún documento activo en el editor; abrí un documento o indicá `path`");
    }
    return this.withLock([targetPath], async (): Promise<SelectionResult> => {
      let entry = this.sessions.get(targetPath);
      if (entry === undefined) {
        if (isUntitledPath(targetPath)) throw new VectorError("NOT_OPEN", targetPath);
        entry = (await this.load(targetPath, "implicit")).entry;
      }
      const validated = entry.session.validateSelection(op.ids, op.scope);
      const next: EditorSelectionState = { ids: validated.ids, scope: validated.scope, layers: [] };
      this.selections.set(targetPath, next);
      this.emit({
        type: "selection",
        path: targetPath,
        ids: next.ids,
        scope: next.scope,
        layers: next.layers,
        ...(source !== undefined ? { source } : {}),
      });
      return entry.session.describeSelection(next.ids, next.scope, next.layers, this.editorConnected, targetPath);
    });
  }

  /** Takes a canonical path (what `canonicalPath` returns): sessions are keyed by it. */
  isOpen(path: string): boolean {
    return this.sessions.has(path);
  }

  /**
   * The bytes and mime of asset `id` of the open document at `path` (canonical), read under the
   * path's lock so it never sees half an operation. `undefined` if the document is not open or has
   * no such asset.
   */
  assetBytes(path: string, id: string): Promise<{ bytes: Uint8Array; mime: string } | undefined> {
    return this.withLock([path], async () => {
      const file = this.sessions.get(path)?.session.file;
      const asset = file === undefined || !Object.hasOwn(file.document.assets, id) ? undefined : file.document.assets[id];
      const bytes = file?.assets.get(id);
      return asset === undefined || bytes === undefined ? undefined : { bytes, mime: asset.mime };
    });
  }

  /**
   * Read-only preview trace of an ImageNode in an open document (canonical `path`).
   * Snapshots the node + asset bytes under the path lock and runs VTracer outside the lock.
   */
  async tracePreview(path: string, nodeId: string, options?: TraceOptions): Promise<TracePreviewResult> {
    const snap = await this.withLock([path], async () => {
      const file = this.sessions.get(path)?.session.file;
      if (!file) throw new VectorError("NOT_OPEN", path);
      const found = findNode(file.document, nodeId);
      if (!found) throw new VectorError("NODE_NOT_FOUND", nodeId);
      if (found.node.type !== "image") {
        throw new VectorError("INVALID_OPERATION", `el nodo "${nodeId}" no es una imagen (es ${found.node.type})`);
      }
      const bytes = file.assets.get(found.node.asset);
      if (!bytes) throw new VectorError("INVALID_IMAGE", `faltan los bytes del asset "${found.node.asset}"`);
      return {
        image: { ...found.node, transform: { ...found.node.transform } },
        bytes,
        colorMode: file.document.colorMode,
        baseName: found.node.name ?? file.document.assets[found.node.asset]?.name,
      };
    });
    const { traceImageBytes } = await import("./trace/vtracer");
    const built = await traceImageBytes(snap.bytes, snap.image, snap.colorMode, options, {
      ...(snap.baseName !== undefined ? { baseName: snap.baseName } : {}),
    });
    return {
      svg: built.previewSvg,
      width: snap.image.width,
      height: snap.image.height,
      stats: built.stats,
    };
  }

  /** Takes a canonical path (see `isOpen`). */
  isDirty(path: string): boolean {
    return this.sessions.get(path)?.session.dirty ?? false;
  }

  /** Whether the open session at `path` is backed by a `.vct`/`.vctt` file on disk. */
  isPersisted(path: string): boolean {
    return this.sessions.get(path)?.persisted ?? true;
  }

  /** Internal document name of an open session, if open. */
  documentName(path: string): string | undefined {
    return this.sessions.get(path)?.session.document.name;
  }

  /** The canonical paths of the open documents. */
  openPaths(): string[] {
    return [...this.sessions.keys()];
  }

  /** Closes every open document (waiting for operations in flight). Autosaves are kept. */
  async closeAll(): Promise<void> {
    await Promise.all(this.openPaths().map((path) => this.handle({ op: "close", path }).catch(() => undefined)));
  }

  // ---------- serialization ----------

  /**
   * Runs `fn` once every earlier operation on any of `keys` has finished. All keys are claimed
   * synchronously, so two operations sharing keys always run in arrival order (no deadlock).
   */
  private async withLock<T>(keys: string[], fn: () => Promise<T>): Promise<T> {
    const unique = [...new Set(keys)];
    const before = unique.map((k) => this.locks.get(k));
    let release!: () => void;
    const done = new Promise<void>((r) => (release = r));
    for (const k of unique) this.locks.set(k, done);
    try {
      await Promise.all(before);
      return await fn();
    } finally {
      release();
      for (const k of unique) if (this.locks.get(k) === done) this.locks.delete(k);
    }
  }

  // ---------- dispatch ----------

  private async run(
    op: Exclude<Operation, EditorContextOperation>,
    source: OperationSource | undefined,
    clientName: string | undefined,
  ): Promise<OperationResult> {
    switch (op.op) {
      case "create":
        return this.create(op);
      case "open":
        return this.open(op.path, op.recover);
      case "newFromTemplate":
        return this.fromTemplate(op);
      case "save":
        return this.save(op);
      case "close":
        return this.close(op);
      default:
        return this.sessionOp(op, source, clientName);
    }
  }

  private async sessionOp(
    op: SessionOperation,
    source: OperationSource | undefined,
    clientName: string | undefined,
  ): Promise<OperationResult> {
    let entry = this.sessions.get(op.path);
    if (entry === undefined) {
      if (isUntitledPath(op.path)) throw new VectorError("NOT_OPEN", op.path);
      entry = (await this.load(op.path, "implicit")).entry;
    }
    return this.tracked(entry, () =>
      entry.session.apply(op, {
        ...(source !== undefined ? { source } : {}),
        ...(clientName !== undefined ? { clientName } : {}),
      }),
    );
  }

  /**
   * Runs `fn` and, if it changed the document (even when it then failed, e.g. an export that
   * embedded fonts before failing), schedules the autosave. Change = a new `history.doc` object while
   * the session is dirty and persisted on disk; a successful save clears `dirty`, so it does not
   * rewrite the autosave.
   */
  private async tracked<T>(entry: Entry, fn: () => Promise<T>): Promise<T> {
    const before = entry.session.document;
    const changed = () =>
      entry.persisted && entry.session.document !== before && entry.session.dirty && this.sessions.get(entry.path) === entry;
    let result: T;
    try {
      result = await fn();
    } catch (e) {
      if (changed()) this.scheduleAutosave(entry);
      throw e;
    }
    // A failing autosave does not fail the edits, but the caller must know they are not on disk.
    const warning = changed() ? entry.autosaveWarning : undefined;
    if (changed()) this.scheduleAutosave(entry);
    if (warning !== undefined && typeof result === "object" && result !== null) return { ...result, warning };
    return result;
  }

  // ---------- open ----------

  /** See the `open` operation in protocol.ts for the three `recover` states. */
  private async open(path: string, recover: boolean | undefined): Promise<OpenResult> {
    const existing = this.sessions.get(path);
    // Already open: never reload (that would drop unsaved edits).
    if (existing) return { summary: await this.summary(existing), recoveredAvailable: false };
    const mode = recover === undefined ? "implicit" : recover ? "recover" : "discard";
    const { entry, recoveredAvailable } = await this.load(path, mode);
    return { summary: await this.summary(entry), recoveredAvailable };
  }

  private get lockOpts(): LockOptions {
    return {
      ...(this.deps.pid !== undefined ? { pid: this.deps.pid } : {}),
      ...(this.deps.isPidAlive !== undefined ? { isAlive: this.deps.isPidAlive } : {}),
    };
  }

  private async lockDoc(path: string): Promise<void> {
    try {
      await acquireDocLock(path, this.lockOpts);
    } catch (e) {
      if (e instanceof VectorError) throw e;
      throw writeFailed(`${path}.lock`, e);
    }
  }

  private unlockDoc(path: string): Promise<void> {
    return releaseDocLock(path, this.lockOpts).catch(() => undefined);
  }

  /**
   * Opens `path` from disk. When `<path>.autosave` is at least as new as the file:
   * - "implicit" (an op other than open, or open without `recover`): RECOVERY_AVAILABLE, nothing
   *   opened or changed;
   * - "recover": the session starts from the autosave, dirty;
   * - "discard": the autosave is moved to `<path>.autosave.discarded` (still recoverable by hand).
   */
  private async load(
    path: string,
    mode: "implicit" | "recover" | "discard",
  ): Promise<{ entry: Entry; recoveredAvailable: boolean }> {
    const notFound = (e: unknown) =>
      new VectorError("FILE_NOT_FOUND", `${path}: ${e instanceof Error ? e.message : String(e)}`);
    let disk: DiskStamp;
    try {
      const st = await this.fs.stat(path);
      // Stamped before the read: a write in between reads newer bytes with an older stamp, so the
      // next save reports FILE_CHANGED (safe) instead of silently overwriting.
      disk = { mtimeMs: st.mtimeMs, size: st.size };
    } catch (e) {
      throw notFound(e);
    }
    const mtime = disk.mtimeMs;

    await this.lockDoc(path);
    try {
      const auto = autosavePath(path);
      let autoMtime: number | undefined;
      try {
        autoMtime = (await this.fs.stat(auto)).mtimeMs;
      } catch {
        // no (readable) autosave
      }
      // >=: an autosave written in the same mtime tick as the file must not be lost.
      const recoveredAvailable = autoMtime !== undefined && autoMtime >= mtime;
      if (recoveredAvailable && mode === "implicit") {
        throw new VectorError(
          "RECOVERY_AVAILABLE",
          `${path} has unsaved changes from ${new Date(autoMtime!).toISOString()}; call open with recover: true to restore them or recover: false to discard`,
        );
      }
      const recovered = recoveredAvailable && mode === "recover";
      let file: VctFile;
      if (recovered) {
        // The main file only has to exist: a corrupt .vct with a good autosave is still recoverable.
        try {
          file = readVct(await this.fs.readFile(auto));
        } catch (e) {
          const detail = toVectorError(e).detail ?? "unreadable";
          throw new VectorError("INVALID_VCT", `${auto}: ${detail}; open with recover: false to discard it`);
        }
      } else {
        let bytes: Uint8Array;
        try {
          bytes = await this.fs.readFile(path);
        } catch (e) {
          throw notFound(e);
        }
        file = readVct(bytes);
        // Discard only once the file on disk is known to be readable.
        if (recoveredAvailable) await this.discardAutosave(path);
      }

      const entry = this.register(path, file, disk);
      if (recovered) entry.session.markDirty();
      return { entry, recoveredAvailable };
    } catch (e) {
      await this.unlockDoc(path);
      throw e;
    }
  }

  /**
   * Moves `<path>.autosave` (if any) to `<path>.autosave.discarded`. If an older `.discarded`
   * already exists, uses a timestamped `<path>.autosave.<ts>.discarded` name so nothing is lost.
   */
  private async discardAutosave(path: string): Promise<void> {
    const auto = autosavePath(path);
    try {
      await this.fs.stat(auto);
    } catch (e) {
      if (isEnoent(e)) return;
      throw writeFailed(`${auto} (checking autosave)`, e);
    }
    const exists = async (p: string): Promise<boolean> => {
      try {
        await this.fs.stat(p);
        return true;
      } catch (e) {
        if (isEnoent(e)) return false;
        throw e;
      }
    };
    let dest = `${auto}.discarded`;
    try {
      if (await exists(dest)) {
        const now = new Date();
        const pad = (n: number, w = 2) => String(n).padStart(w, "0");
        const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}-${pad(now.getMilliseconds(), 3)}`;
        dest = `${auto}.${stamp}.discarded`;
        let suffix = 1;
        while (await exists(dest)) dest = `${auto}.${stamp}-${suffix++}.discarded`;
      }
      await this.fs.rename(auto, dest);
    } catch (e) {
      if (isEnoent(e)) return;
      throw writeFailed(`${auto} (moving it to .discarded)`, e);
    }
  }

  private register(path: string, file: VctFile, disk: DiskStamp | undefined, persisted = true): Entry {
    const session = new DocumentSession(
      file,
      {
        systemFonts: this.deps.systemFonts,
        readFile: this.deps.readFile ?? ((p) => this.fs.readFile(p)),
        fs: this.fs,
      },
      { persisted },
    );
    const entry: Entry = { path, session, disk, persisted };
    this.sessions.set(path, entry);
    return entry;
  }

  /** The file's current stamp, or undefined if missing (ENOENT). Other stat errors propagate. */
  private async stamp(path: string): Promise<DiskStamp | undefined> {
    try {
      const st = await this.fs.stat(path);
      return { mtimeMs: st.mtimeMs, size: st.size };
    } catch (e) {
      if (isEnoent(e)) return undefined;
      throw writeFailed(path, e);
    }
  }

  private async summary(entry: Entry) {
    return (await entry.session.apply({ op: "summary", path: entry.path })).summary;
  }

  // ---------- create ----------

  private async create(op: Of<"create">): Promise<OpenResult> {
    const document = createDocument({
      name: op.name,
      width: op.width,
      height: op.height,
      colorMode: op.colorMode,
      ...(op.bleed ? { bleed: op.bleed } : {}),
      ...(op.artboards ? { artboards: op.artboards } : {}),
    });
    if (isUntitledPath(op.path)) return this.openInMemory(op.path, { document, assets: new Map() });
    await this.assertFree(op.path);
    return this.writeAndOpen(op.path, { document, assets: new Map() });
  }

  private async fromTemplate(op: Of<"newFromTemplate">): Promise<OpenResult> {
    let bytes: Uint8Array;
    try {
      bytes = await this.fs.readFile(op.templatePath);
    } catch (e) {
      throw new VectorError("FILE_NOT_FOUND", `${op.templatePath}: ${e instanceof Error ? e.message : String(e)}`);
    }
    const file = newFromTemplate(readVct(bytes), op.name);
    if (isUntitledPath(op.path)) return this.openInMemory(op.path, file);
    await this.assertFree(op.path);
    return this.writeAndOpen(op.path, file);
  }

  /** Opens a brand-new document in RAM only (`untitled:<id>`): no file, lock or autosave on disk. */
  private async openInMemory(path: string, file: VctFile): Promise<OpenResult> {
    if (this.sessions.has(path)) throw new VectorError("FILE_EXISTS", path);
    const entry = this.register(path, file, undefined, false);
    entry.session.markDirty();
    return { summary: await this.summary(entry), recoveredAvailable: false };
  }

  /** FILE_EXISTS if `path` is open or exists on disk (early check; the link in writeExclusive is the real guard). */
  private async assertFree(path: string): Promise<void> {
    if (this.sessions.has(path)) throw new VectorError("FILE_EXISTS", path);
    try {
      await this.fs.stat(path);
    } catch (e) {
      if (isEnoent(e)) return;
      throw e;
    }
    throw new VectorError("FILE_EXISTS", path);
  }

  private async writeAndOpen(path: string, file: VctFile): Promise<OpenResult> {
    const { bytes, preview } = await this.encode(file);
    await this.lockDoc(path);
    try {
      // An orphaned autosave would otherwise be offered as this new document's unsaved changes.
      await this.discardAutosave(path);
      let disk: DiskStamp | undefined;
      try {
        disk = await writeExclusive(this.fs, path, bytes);
      } catch (e) {
        if (isEexist(e)) throw new VectorError("FILE_EXISTS", path);
        throw writeFailed(path, e);
      }
      const entry = this.register(path, { ...file, preview }, disk);
      return { summary: await this.summary(entry), recoveredAvailable: false };
    } catch (e) {
      await this.unlockDoc(path);
      throw e;
    }
  }

  // ---------- save ----------

  /** Renders the 256 px preview (white background) and has the file zipped with it, off this thread. */
  private async encode(file: VctFile): Promise<{ bytes: Uint8Array; preview: Uint8Array }> {
    const { renderPreviewPng } = await import("./render/png");
    const png = await renderPreviewPng(file);
    const bytes = await vctEncoder().encode({ document: file.document, assets: file.assets, preview: png });
    return { bytes, preview: png };
  }

  private async save(op: Of<"save">): Promise<SaveResult> {
    const target = op.saveAs ?? op.path;
    const isCopy = op.copy === true;
    if (target !== op.path && this.sessions.has(target)) throw new VectorError("FILE_EXISTS", `${target} is open`);
    let entry = this.sessions.get(op.path);
    if (entry === undefined) {
      if (isUntitledPath(op.path)) throw new VectorError("NOT_OPEN", op.path);
      entry = (await this.load(op.path, "implicit")).entry;
    }
    if (!entry.persisted && op.saveAs === undefined) {
      throw new VectorError("INVALID_OPERATION", "el documento todavía no fue guardado en disco; indicá saveAs");
    }
    const sameFile = target === entry.path;
    const wasPersisted = entry.persisted;
    if (isCopy && sameFile) throw new VectorError("INVALID_OPERATION", "save copy target must differ from open document");
    // Checked before anything changes (fonts are embedded below): a refused save leaves the
    // session as it was, dirty, with its autosave holding the edits.
    if (sameFile && op.force !== true) await this.assertUnchanged(entry);
    if (!sameFile && op.overwrite !== true) await this.assertFree(target);
    return this.tracked(entry, async () => {
      await entry.session.embedFontsUnlocked();
      const { bytes } = await this.encode(entry.session.file);
      if (!sameFile) await this.lockDoc(target);
      let disk: DiskStamp | undefined;
      try {
        disk =
          sameFile || op.overwrite === true
            ? await writeAtomic(this.fs, target, bytes, uniqueTmp(target))
            : await writeExclusive(this.fs, target, bytes);
      } catch (e) {
        if (!sameFile) await this.unlockDoc(target);
        if (e instanceof VectorError) throw e;
        if (!sameFile && op.overwrite !== true && isEexist(e)) throw new VectorError("FILE_EXISTS", target);
        throw writeFailed(target, e);
      }
      // Only after `target` is safely written: move another file's recovery data (an orphan, or the
      // overwritten file's) to .discarded so a failed saveAs never disturbs it.
      if (!sameFile) await this.discardAutosave(target);
      if (isCopy) {
        await this.unlockDoc(target);
        return { path: target, bytes: bytes.byteLength };
      }
      entry.disk = disk;
      entry.persisted = true;
      // The file is saved: a leftover autosave is older than it, so open will not offer it.
      if (wasPersisted) {
        await removeIfExists(this.fs, autosavePath(entry.path)).catch(() => undefined);
      }
      entry.session.markSaved();
      this.unschedule(entry);
      if (entry.autosaveJob !== undefined) entry.autosaveJob.stale = true;
      entry.autosaveWarning = undefined;
      if (target !== entry.path) {
        const oldPath = entry.path;
        this.sessions.delete(oldPath);
        this.warned.delete(oldPath);
        entry.path = target;
        this.sessions.set(target, entry);
        if (wasPersisted) await this.unlockDoc(oldPath);
      }
      return { path: target, bytes: bytes.byteLength };
    });
  }

  /**
   * FILE_CHANGED if the file on disk is not the one this session loaded or last saved (another
   * process saved it). A missing file is fine: the save recreates it.
   */
  private async assertUnchanged(entry: Entry): Promise<void> {
    if (entry.disk === undefined) return;
    const now = await this.stamp(entry.path);
    if (now === undefined) return;
    if (now.mtimeMs !== entry.disk.mtimeMs || now.size !== entry.disk.size) {
      throw new VectorError("FILE_CHANGED", FILE_CHANGED_DETAIL);
    }
  }

  /**
   * Has the autosave written `autosaveDelayMs` from now, or after the one being written. Edits made
   * meanwhile go in the same write and do not postpone it. The timer keeps the process alive, so
   * that one ending on its own still writes it.
   */
  private scheduleAutosave(entry: Entry): void {
    entry.autosaveDue = true;
    if (entry.autosaveJob !== undefined) return;
    entry.autosaveTimer ??= setTimeout(() => void this.runAutosave(entry), this.deps.autosaveDelayMs ?? AUTOSAVE_DELAY_MS);
  }

  private unschedule(entry: Entry): void {
    clearTimeout(entry.autosaveTimer);
    entry.autosaveTimer = undefined;
    entry.autosaveDue = false;
  }

  private async runAutosave(entry: Entry): Promise<void> {
    const job = await this.withEntry(entry, async () => {
      // Closed or saved while this waited its turn.
      if (entry.autosaveDue !== true || entry.autosaveJob !== undefined) return undefined;
      return this.startAutosave(entry);
    });
    if (job === undefined) return;
    await job.written;
    await this.withEntry(entry, async () => {
      if (entry.autosaveJob !== job) return; // closing took care of it
      await this.finishAutosave(entry, job);
      if (entry.autosaveDue === true) this.scheduleAutosave(entry);
    });
  }

  /** Runs `fn` in its turn among the entry's operations, wherever a saveAs moves it meanwhile. */
  private async withEntry<T>(entry: Entry, fn: () => Promise<T>): Promise<T> {
    for (;;) {
      const { path } = entry;
      const done = await this.withLock([path], async () => (entry.path === path ? { value: await fn() } : undefined));
      if (done !== undefined) return done.value;
    }
  }

  /**
   * Starts writing the current document to a tmp, off this thread. Call it inside the path's lock;
   * the writing itself does not need it. Undefined if there is nothing to autosave.
   */
  private startAutosave(entry: Entry): AutosaveJob | undefined {
    this.unschedule(entry);
    if (!entry.persisted || !entry.session.dirty || this.sessions.get(entry.path) !== entry) return undefined;
    const tmp = uniqueTmp(autosavePath(entry.path));
    const written = vctEncoder()
      .encode(entry.session.file)
      .then((bytes) => writeTmp(this.fs, tmp, bytes))
      .then(
        () => ({}),
        (error: unknown) => ({ error }),
      );
    return (entry.autosaveJob = { tmp, version: entry.session.version, stale: false, written });
  }

  /** Puts a written autosave in place, inside the path's lock. Returns the warning if it failed. */
  private async finishAutosave(entry: Entry, job: AutosaveJob): Promise<string | undefined> {
    const result = await job.written;
    entry.autosaveJob = undefined;
    if (job.stale) {
      await removeIfExists(this.fs, job.tmp).catch(() => undefined);
      return undefined;
    }
    let warning: string | undefined;
    try {
      if ("error" in result) throw result.error;
      await commitTmp(this.fs, job.tmp, autosavePath(entry.path));
    } catch (e) {
      warning = this.autosaveFailed(entry, e);
    }
    entry.autosaveWarning = warning;
    this.emit({
      type: "autosaved",
      path: entry.path,
      version: job.version,
      ...(warning !== undefined ? { warning } : {}),
    });
    return warning;
  }

  /** Leaves every edit in the autosave, now. Call it inside the path's lock. Returns the warning if it failed. */
  private async flushAutosave(entry: Entry): Promise<string | undefined> {
    let warning: string | undefined;
    if (entry.autosaveJob !== undefined) warning = await this.finishAutosave(entry, entry.autosaveJob);
    if (entry.autosaveDue !== true) return warning;
    const job = this.startAutosave(entry);
    return job === undefined ? warning : this.finishAutosave(entry, job);
  }

  /** Logs the failure (once per path) and returns the warning for the user. */
  private autosaveFailed(entry: Entry, e: unknown): string {
    const detail = `${autosavePath(entry.path)}: ${e instanceof Error ? e.message : String(e)}`;
    if (!this.warned.has(entry.path)) {
      this.warned.add(entry.path);
      const message = `vector: autosave of ${entry.path} failed: ${detail}`;
      if (this.deps.log) this.deps.log(message);
      else process.stderr.write(`${message}\n`);
    }
    return `No se pudo escribir el autosave: ${detail}`;
  }

  // ---------- close ----------

  private async close(op: Of<"close">): Promise<CloseResult> {
    const entry = this.sessions.get(op.path);
    if (entry === undefined) throw new VectorError("NOT_OPEN", op.path);
    // Also when discarding: `.discarded` must have the last edits.
    const warning = await this.flushAutosave(entry);
    // Nobody was told yet that these edits are not on disk: closing again does close.
    if (warning !== undefined && op.discard !== true) throw new VectorError("WRITE_FAILED", warning);
    this.sessions.delete(op.path);
    this.warned.delete(op.path);
    this.openers.delete(op.path);
    this.mcpDocs.delete(op.path);
    this.selections.delete(op.path);
    if (this.activeDocPath === op.path) this.activeDocPath = null;
    if (entry.persisted) {
      if (op.discard === true) await this.discardAutosave(op.path);
      await this.unlockDoc(op.path);
    }
    return { path: op.path };
  }
}
