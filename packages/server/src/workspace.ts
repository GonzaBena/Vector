import { createDocument, newFromTemplate, readVct, writeVct, type VctFile } from "@vector/core";
import type { SystemFonts } from "./fonts/system";
import { isEexist, isEnoent, nodeFsFacade, removeIfExists, uniqueTmp, writeAtomic, writeExclusive, type FsFacade } from "./fs";
import {
  parseOperation,
  toVectorError,
  VectorError,
  type CloseResult,
  type FileOperation,
  type OpenResult,
  type Operation,
  type OperationResult,
  type ResultOf,
  type SaveResult,
  type SessionOperation,
} from "./protocol";
import { renderPng } from "./render/png";
import { DocumentSession } from "./session";

export type WorkspaceDeps = {
  /** Loaded once per process by the caller and shared: the font scan is slow. */
  systemFonts: SystemFonts;
  /** Reads imported images/PDFs. Defaults to `fs.readFile`. */
  readFile?: (path: string) => Promise<Uint8Array>;
  /** Defaults to node:fs/promises. */
  fs?: FsFacade;
  /** Where autosave failures are reported. Defaults to stderr. */
  log?: (message: string) => void;
};

type Of<K extends FileOperation["op"]> = Extract<FileOperation, { op: K }>;

/** What the file on disk looked like when this process last read or wrote it. */
type DiskStamp = { mtimeMs: number; size: number };

/**
 * An open document. `path` changes when a `saveAs` re-keys the session. `disk` is the file's
 * stamp at load or at the last successful save/create (undefined if it could not be read).
 */
type Entry = { path: string; session: DocumentSession; disk: DiskStamp | undefined };

const FILE_CHANGED_DETAIL = "el archivo cambió en disco desde que se abrió (otro proceso lo guardó)";

const MM_PER_INCH = 25.4;
const PREVIEW_PX = 256;

const autosavePath = (path: string) => `${path}.autosave`;

function writeFailed(path: string, e: unknown): VectorError {
  return new VectorError("WRITE_FAILED", `${path}: ${e instanceof Error ? e.message : String(e)}`);
}

/**
 * Connects in-memory DocumentSessions to `.vct` files: one session per path, one operation in
 * flight per path, atomic saves (`.tmp` + rename) and an autosave after every change.
 */
export class Workspace {
  private readonly fs: FsFacade;
  private readonly sessions = new Map<string, Entry>();
  /** Tail of the operation chain for each path. */
  private readonly locks = new Map<string, Promise<void>>();
  /** Paths whose autosave failure was already logged. */
  private readonly warned = new Set<string>();

  constructor(private readonly deps: WorkspaceDeps) {
    this.fs = deps.fs ?? nodeFsFacade;
  }

  handle<O extends Operation>(op: O): Promise<ResultOf<O["op"]>>;
  handle(input: unknown): Promise<OperationResult>;
  async handle(input: unknown): Promise<OperationResult> {
    try {
      const op = parseOperation(input);
      const keys = op.op === "save" && op.saveAs !== undefined ? [op.path, op.saveAs] : [op.path];
      return await this.withLock(keys, () => this.run(op));
    } catch (e) {
      throw toVectorError(e);
    }
  }

  isOpen(path: string): boolean {
    return this.sessions.has(path);
  }

  isDirty(path: string): boolean {
    return this.sessions.get(path)?.session.dirty ?? false;
  }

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

  private async run(op: Operation): Promise<OperationResult> {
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
        return this.sessionOp(op);
    }
  }

  private async sessionOp(op: SessionOperation): Promise<OperationResult> {
    const entry = this.sessions.get(op.path) ?? (await this.load(op.path, "implicit")).entry;
    return this.tracked(entry, () => entry.session.apply(op));
  }

  /**
   * Runs `fn` and, if it changed the document (even when it then failed, e.g. an export that
   * embedded fonts before failing), writes the autosave. Change = a new `history.doc` object while
   * the session is dirty; a successful save clears `dirty`, so it does not rewrite the autosave.
   */
  private async tracked<T>(entry: Entry, fn: () => Promise<T>): Promise<T> {
    const before = entry.session.document;
    const changed = () =>
      entry.session.document !== before && entry.session.dirty && this.sessions.get(entry.path) === entry;
    let result: T;
    try {
      result = await fn();
    } catch (e) {
      if (changed()) await this.autosave(entry);
      throw e;
    }
    const warning = changed() ? await this.autosave(entry) : undefined;
    // A failed autosave does not fail the edit, but the caller must know the edit is not on disk.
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
  }

  /** Moves `<path>.autosave` (if any) to `<path>.autosave.discarded`, replacing an older one. */
  private async discardAutosave(path: string): Promise<void> {
    const auto = autosavePath(path);
    try {
      await this.fs.rename(auto, `${auto}.discarded`);
    } catch (e) {
      if (isEnoent(e)) return;
      throw writeFailed(`${auto} (moving it to .discarded)`, e);
    }
  }

  private register(path: string, file: VctFile, disk: DiskStamp | undefined): Entry {
    const session = new DocumentSession(file, {
      systemFonts: this.deps.systemFonts,
      readFile: this.deps.readFile ?? ((p) => this.fs.readFile(p)),
      fs: this.fs,
    });
    const entry: Entry = { path, session, disk };
    this.sessions.set(path, entry);
    return entry;
  }

  /** The file's current stamp, or undefined if it cannot be stat'ed (missing, unreadable). */
  private async stamp(path: string): Promise<DiskStamp | undefined> {
    try {
      const st = await this.fs.stat(path);
      return { mtimeMs: st.mtimeMs, size: st.size };
    } catch {
      return undefined;
    }
  }

  private async summary(entry: Entry) {
    return (await entry.session.apply({ op: "summary", path: entry.path })).summary;
  }

  // ---------- create ----------

  private async create(op: Of<"create">): Promise<OpenResult> {
    await this.assertFree(op.path);
    const document = createDocument({ name: op.name, width: op.width, height: op.height, colorMode: op.colorMode });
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
    await this.assertFree(op.path);
    return this.writeAndOpen(op.path, file);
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
    // An orphaned autosave would otherwise be offered as this new document's unsaved changes.
    await this.discardAutosave(path);
    try {
      await writeExclusive(this.fs, path, bytes);
    } catch (e) {
      if (isEexist(e)) throw new VectorError("FILE_EXISTS", path);
      throw writeFailed(path, e);
    }
    const entry = this.register(path, { ...file, preview }, await this.stamp(path));
    return { summary: await this.summary(entry), recoveredAvailable: false };
  }

  // ---------- save ----------

  /** Renders the 256 px preview (white background) and zips the file with it. */
  private async encode(file: VctFile): Promise<{ bytes: Uint8Array; preview: Uint8Array }> {
    const { width, height } = file.document.page;
    const dpi = (PREVIEW_PX * MM_PER_INCH) / Math.max(width, height);
    const { png } = await renderPng(file, { dpi, maxPx: PREVIEW_PX, includeReferences: false });
    return { bytes: writeVct({ document: file.document, assets: file.assets, preview: png }), preview: png };
  }

  private async save(op: Of<"save">): Promise<SaveResult> {
    const target = op.saveAs ?? op.path;
    if (target !== op.path && this.sessions.has(target)) throw new VectorError("FILE_EXISTS", `${target} is open`);
    const entry = this.sessions.get(op.path) ?? (await this.load(op.path, "implicit")).entry;
    const sameFile = target === entry.path;
    // Checked before anything changes (fonts are embedded below): a refused save leaves the
    // session as it was, dirty, with its autosave holding the edits.
    if (sameFile && op.force !== true) await this.assertUnchanged(entry);
    if (!sameFile && op.overwrite !== true) await this.assertFree(target);
    return this.tracked(entry, async () => {
      await entry.session.embedFontsUnlocked();
      const { bytes } = await this.encode(entry.session.file);
      try {
        if (sameFile || op.overwrite === true) {
          // Overwriting another file is the caller's choice, but its recovery data is kept by hand.
          if (!sameFile) await this.discardAutosave(target);
          await writeAtomic(this.fs, target, bytes, uniqueTmp(target));
        } else {
          await writeExclusive(this.fs, target, bytes);
        }
      } catch (e) {
        if (e instanceof VectorError) throw e;
        if (!sameFile && op.overwrite !== true && isEexist(e)) throw new VectorError("FILE_EXISTS", target);
        throw writeFailed(target, e);
      }
      entry.disk = await this.stamp(target);
      // The file is saved: a leftover autosave is older than it, so open will not offer it.
      await removeIfExists(this.fs, autosavePath(entry.path)).catch(() => undefined);
      entry.session.markSaved();
      if (target !== entry.path) {
        this.sessions.delete(entry.path);
        this.warned.delete(entry.path);
        entry.path = target;
        this.sessions.set(target, entry);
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

  /** Writes `<path>.autosave`. Returns the warning for the operation's result if it failed. */
  private async autosave(entry: Entry): Promise<string | undefined> {
    const auto = autosavePath(entry.path);
    try {
      await writeAtomic(this.fs, auto, writeVct(entry.session.file), uniqueTmp(auto));
      return undefined;
    } catch (e) {
      const detail = `${auto}: ${e instanceof Error ? e.message : String(e)}`;
      if (!this.warned.has(entry.path)) {
        this.warned.add(entry.path);
        const message = `vector: autosave of ${entry.path} failed: ${detail}`;
        if (this.deps.log) this.deps.log(message);
        else process.stderr.write(`${message}\n`);
      }
      return `No se pudo escribir el autosave: ${detail}`;
    }
  }

  // ---------- close ----------

  private close(op: Of<"close">): CloseResult {
    if (!this.sessions.delete(op.path)) throw new VectorError("NOT_OPEN", op.path);
    this.warned.delete(op.path);
    return { path: op.path };
  }
}
