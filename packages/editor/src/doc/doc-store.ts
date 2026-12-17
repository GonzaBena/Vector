import { applyCommand, type ColorMode, type Command, type VectorDocument } from "@vector/core";
import { ApiError } from "../net/api";
import { HubError, type HubClient, type HubStatus, type WorkspaceEvent } from "../net/hub-client";

/**
 * The editor's view of the open document. The server's Workspace owns it (document, history,
 * autosave): the store sends operations through the hub, listens to the events of its path and
 * then asks for `state`. Follows the `subscribe`/`getSnapshot` pattern of `useSyncExternalStore`:
 * every change makes a new snapshot object.
 *
 * Ordering: the hub may deliver the event of an edit before the edit's response, so refreshes are
 * coalesced (one `state` in flight, re-run if asked again meanwhile) and a `state` older than the
 * version already shown is ignored. Only `changed` events with `source: "mcp"` are AI edits.
 */

export type DocSnapshot = {
  path: string | null;
  document: VectorDocument | null;
  version: number;
  dirty: boolean;
  canUndo: boolean;
  canRedo: boolean;
  preview: Command[] | null;
  connection: HubStatus;
  pendingRecovery: string | null;
  /** When the last change reached the autosave (ms since the epoch), if any did. */
  autosavedAt: number | null;
};

export type Notice =
  | { kind: "ai-edit"; label: string; op: string; clientName?: string }
  | { kind: "saved"; path: string; bytes: number }
  | { kind: "exported"; path: string; bytes: number }
  /** `message`: the editor's own wording (shown instead of the code). */
  | { kind: "error"; code: string; detail?: string; message?: string }
  | { kind: "autosave-failed"; detail: string }
  | { kind: "closed"; path: string };

export type CreateArgs = { path: string; name: string; width: number; height: number; colorMode: ColorMode };
export type SaveOptions = { saveAs?: string; force?: boolean; overwrite?: boolean; copy?: boolean };

type StateResult = {
  path: string;
  document: VectorDocument;
  version: number;
  dirty: boolean;
  canUndo: boolean;
  canRedo: boolean;
};
type Warned = { warning?: string };

const EMPTY_DOC = {
  path: null,
  document: null,
  version: 0,
  dirty: false,
  canUndo: false,
  canRedo: false,
  preview: null,
} as const;

const isCode = (e: unknown, code: string) => e instanceof HubError && e.code === code;

export class DocStore {
  private snap: DocSnapshot;
  private display: VectorDocument | null = null;
  /**
   * The version the shown document is known to be at; -1 = unknown (just opened, or the
   * connection came back and the server may have a new session): the next `state` is taken as is.
   */
  private known = -1;
  private refreshing: Promise<void> | null = null;
  private refreshAgain = false;
  /** execs awaiting their response: a preview that fails meanwhile is our own edit landing. */
  private execs = 0;
  /** The path this editor is closing: its `closed` event is no news. */
  private closingPath: string | null = null;
  private readonly listeners = new Set<() => void>();
  private readonly noticeListeners = new Set<(n: Notice) => void>();
  private readonly previewListeners = new Set<() => void>();
  private readonly detach: (() => void)[];

  constructor(private readonly hub: HubClient) {
    this.snap = { ...EMPTY_DOC, connection: hub.status, pendingRecovery: null, autosavedAt: null };
    this.detach = [hub.onEvent((e) => this.onEvent(e)), hub.onStatus((s) => this.onStatus(s))];
  }

  // ---------- useSyncExternalStore ----------

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };

  getSnapshot = (): DocSnapshot => this.snap;

  /** The document with the preview applied (the document itself without a preview). */
  get displayDocument(): VectorDocument | null {
    return this.display;
  }

  onNotice(fn: (n: Notice) => void): () => void {
    this.noticeListeners.add(fn);
    return () => void this.noticeListeners.delete(fn);
  }

  /** Shows `n` to the notice listeners (the editor's own warnings). */
  report(n: Notice): void {
    this.notify(n);
  }

  /** Shows a failed operation (hub or `/api`) as an error notice. */
  reportError(e: unknown): void {
    if (e instanceof HubError || e instanceof ApiError) {
      this.notify({ kind: "error", code: e.code, ...(e.detail === undefined ? {} : { detail: e.detail }) });
    } else {
      this.notify({ kind: "error", code: "HUB_UNKNOWN", detail: e instanceof Error ? e.message : String(e) });
    }
  }

  /** Called when the preview stopped applying to the document and was dropped. */
  onPreviewInvalid(fn: () => void): () => void {
    this.previewListeners.add(fn);
    return () => void this.previewListeners.delete(fn);
  }

  /** Stops listening to the hub (the hub itself stays open). */
  dispose(): void {
    for (const off of this.detach) off();
  }

  // ---------- files ----------

  /**
   * Opens `path`. Without `recover`, a file with unsaved autosaved changes is not opened: the store
   * sets `pendingRecovery` (the canonical path) and resolves; open again with `recover` true/false.
   */
  async open(path: string, recover?: boolean): Promise<void> {
    await this.switchTo(path, (p) => ({ op: "open", path: p, ...(recover === undefined ? {} : { recover }) }));
  }

  async create(args: CreateArgs): Promise<void> {
    await this.switchTo(args.path, (p) => ({ op: "create", ...args, path: p }));
  }

  async fromTemplate(templatePath: string, path: string, name?: string): Promise<void> {
    await this.switchTo(path, (p) => ({
      op: "newFromTemplate",
      path: p,
      templatePath,
      ...(name === undefined ? {} : { name }),
    }));
  }

  async save(opts: SaveOptions = {}): Promise<void> {
    const path = this.requirePath();
    const r = await this.hub.request<{ path: string; bytes: number }>({ op: "save", path, ...opts });
    // The `moved` event also re-keys us; the result says it too, whichever comes first.
    if (!opts.copy && this.snap.path === path && r.path !== path) this.update({ path: r.path });
    this.notify({ kind: "saved", path: r.path, bytes: r.bytes });
  }

  /** Closes the document on the server (`discard` drops its unsaved changes) and empties the store. */
  async close(discard?: boolean): Promise<void> {
    const path = this.requirePath();
    this.closingPath = path;
    try {
      await this.hub.request({ op: "close", path, ...(discard === undefined ? {} : { discard }) });
    } finally {
      this.closingPath = null;
    }
    if (this.snap.path === path) this.reset();
    this.hub.unsubscribe(path);
  }

  // ---------- editing ----------

  /** Runs `commands` as one undo step labelled `label`. On failure the preview is dropped and the error thrown. */
  async exec(commands: Command[], label: string): Promise<void> {
    const path = this.requirePath();
    this.execs++;
    try {
      let r: Warned & { version: number };
      try {
        r = await this.hub.request<Warned & { version: number }>({ op: "commands", path, commands, label });
      } catch (e) {
        if (this.snap.preview !== null) this.update({ preview: null });
        throw e;
      }
      if (r.warning !== undefined) this.notify({ kind: "autosave-failed", detail: r.warning });
      if (this.snap.path !== path) {
        // Moved (a Save As elsewhere) or replaced meanwhile: the preview this exec sent is done either way.
        if (this.snap.preview !== null) this.update({ preview: null });
        return;
      }
      // Our own event may have refreshed already.
      if (r.version > this.known) await this.refreshQuietly();
      this.update({ preview: null });
    } finally {
      this.execs--;
    }
  }

  /**
   * Sends any operation on the open document (`path` is filled in) and resolves with its result.
   * The document is refreshed afterwards, as `exec` does; a failure is thrown (code and detail of
   * the server's error) for the caller to show.
   */
  async op<T>(operation: Record<string, unknown> & { op: string }): Promise<T> {
    const path = this.requirePath();
    const r = await this.hub.request<T & Warned>({ ...operation, path });
    if (r !== null && typeof r === "object" && r.warning !== undefined) this.notify({ kind: "autosave-failed", detail: r.warning });
    if (this.snap.path === path) await this.refreshQuietly();
    return r;
  }

  /** Shows `commands` applied on top of the document without sending them (a drag in progress). */
  setPreview(commands: Command[] | null): void {
    this.update({ preview: commands === null || commands.length === 0 ? null : commands });
  }

  async undo(): Promise<void> {
    await this.historyStep("undo");
  }

  async redo(): Promise<void> {
    await this.historyStep("redo");
  }

  /** Asks the server for the document's state. Concurrent calls share one run. */
  refresh(): Promise<void> {
    this.refreshAgain = true;
    this.refreshing ??= this.refreshLoop().finally(() => (this.refreshing = null));
    return this.refreshing;
  }

  // ---------- internals ----------

  private async historyStep(op: "undo" | "redo"): Promise<void> {
    const path = this.requirePath();
    const r = await this.hub.request<Warned>({ op, path });
    if (r.warning !== undefined) this.notify({ kind: "autosave-failed", detail: r.warning });
    if (this.snap.path === path) await this.refreshQuietly();
  }

  private async refreshLoop(): Promise<void> {
    while (this.refreshAgain) {
      this.refreshAgain = false;
      const path = this.snap.path;
      if (path === null) return;
      let st: StateResult;
      try {
        st = await this.hub.request<StateResult>({ op: "state", path });
      } catch (e) {
        if (this.snap.path !== path) continue;
        if (isCode(e, "RECOVERY_AVAILABLE")) {
          this.update({ pendingRecovery: path });
          continue;
        }
        throw e;
      }
      if (this.snap.path !== path || st.version < this.known) continue;
      const fresh = st.version > this.known;
      this.known = st.version;
      this.update({
        document: st.document,
        version: st.version,
        canUndo: st.canUndo,
        canRedo: st.canRedo,
        // At the same version only a save changes `dirty`, and its event already said so.
        ...(fresh ? { dirty: st.dirty } : {}),
      });
    }
  }

  /** A refresh whose failure becomes an error notice (background refreshes have no caller to throw to). */
  private async refreshQuietly(): Promise<void> {
    try {
      await this.refresh();
    } catch (e) {
      this.reportError(e);
    }
  }

  /**
   * Subscribes to `rawPath` (events must not be missed between the operation and the subscription),
   * runs the operation on the canonical path and makes it the store's document.
   */
  private async switchTo(rawPath: string, op: (path: string) => object): Promise<void> {
    const path = await this.hub.subscribe(rawPath);
    const keep = () => {
      if (path !== this.snap.path) this.hub.unsubscribe(path);
    };
    try {
      await this.hub.request(op(path));
    } catch (e) {
      keep();
      if (isCode(e, "RECOVERY_AVAILABLE")) {
        this.update({ pendingRecovery: path });
        return;
      }
      throw e;
    }
    const previous = this.snap.path;
    if (previous !== null && previous !== path) this.hub.unsubscribe(previous);
    this.known = -1;
    // Reopening the same path (a recovery) keeps showing the document until the new state arrives.
    this.update({ ...(previous === path ? {} : EMPTY_DOC), path, pendingRecovery: null });
    await this.refresh();
  }

  private onEvent(e: WorkspaceEvent): void {
    const path = this.snap.path;
    switch (e.type) {
      case "changed":
        if (e.path !== path) return;
        // Every change reaches the hub after its autosave was written (or failed: then the
        // editor's own edit carries a warning; an MCP one cannot be told apart here).
        this.update({ dirty: e.dirty, ...(e.dirty && e.version > this.known ? { autosavedAt: Date.now() } : {}) });
        if (e.source === "mcp") {
          this.notify({
            kind: "ai-edit",
            label: e.label ?? e.op,
            op: e.op,
            ...(e.clientName !== undefined ? { clientName: e.clientName } : {}),
          });
        }
        if (e.version > this.known) void this.refreshQuietly();
        return;
      case "moved":
        if (e.from === path) this.update({ path: e.to });
        return;
      case "closed":
        if (e.path !== path || this.closingPath === path) return;
        this.hub.unsubscribe(path);
        this.reset();
        this.notify({ kind: "closed", path });
        return;
    }
  }

  private onStatus(s: HubStatus): void {
    const wasDown = this.snap.connection === "closed";
    this.update({ connection: s });
    if (s === "open" && wasDown && this.snap.path !== null) {
      // The server may have restarted: whatever version it reports now is the truth.
      this.known = -1;
      void this.refreshQuietly();
    }
  }

  private reset(): void {
    this.known = -1;
    this.update({ ...EMPTY_DOC });
  }

  private requirePath(): string {
    const path = this.snap.path;
    if (path === null) throw new HubError("NOT_OPEN", "no hay un documento abierto");
    return path;
  }

  private update(patch: Partial<DocSnapshot>): void {
    const next = { ...this.snap, ...patch };
    let invalid = false;
    if (next.document !== this.snap.document || next.preview !== this.snap.preview || this.display === null) {
      if (next.document === null || next.preview === null) {
        this.display = next.document;
      } else {
        try {
          this.display = applyCommand(next.document, { type: "batch", commands: next.preview }).doc;
        } catch {
          // The document moved under the preview (an edit from elsewhere, or our own exec landing).
          this.display = next.document;
          next.preview = null;
          invalid = this.execs === 0;
        }
      }
    }
    this.snap = next;
    for (const fn of [...this.listeners]) fn();
    if (invalid) for (const fn of [...this.previewListeners]) fn();
  }

  private notify(n: Notice): void {
    for (const fn of [...this.noticeListeners]) fn(n);
  }
}
