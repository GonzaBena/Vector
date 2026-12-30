import { applyCommand, syncIsoViewsCommands, syncLiveBlendsCommands, type ArtboardLayoutSpec as ArtboardsSpec, type Bleed, type ColorMode, type Command, type HistorySnapshot, type VectorDocument } from "@vector/core";
import { syncPreviewDimensions } from "../edit/dimension";
import { ApiError } from "../net/api";
import {
  HubError,
  isUntitledPath,
  type EditorStatePayload,
  type HubClient,
  type HubStatus,
  type WorkspaceEvent,
} from "../net/hub-client";

const EMPTY_HISTORY: HistorySnapshot = { entries: [], cursor: 0, lastAiTurnCount: 0 };

export type SelectionSyncEvent = Extract<WorkspaceEvent, { type: "selection" }>;

/**
 * The editor's view of all open documents (tabs). The server's Workspace owns each session
 * (document, history, autosave): the store keeps subscribed to every open tab's path, sends
 * operations on the active tab through the hub, and projects the active tab onto top-level
 * snapshot fields for seamless consumption by canvas/panels/actions.
 *
 * Ordering: the hub may deliver the event of an edit before the edit's response, so refreshes are
 * coalesced per tab (one `state` in flight, re-run if asked again meanwhile) and a `state` older
 * than the version already shown is ignored. Only `changed` events with `source: "mcp"` are AI edits.
 */

export type TabSnapshot = {
  /** Stable local tab id (survives `untitled:xxx` → `/real/path.vct` re-keying on first save). */
  id: string;
  /** Canonical filesystem path or virtual in-RAM key (`untitled:<id>`). */
  path: string;
  /** Human-readable label shown in the tab bar and menus. */
  name: string;
  /** False while the document exists only in RAM (never saved to disk yet). */
  persisted: boolean;
  /** True when there are unsaved changes (always true while `!persisted`). */
  dirty: boolean;
  document: VectorDocument | null;
  version: number;
  canUndo: boolean;
  canRedo: boolean;
  history: HistorySnapshot;
  /** When the last change reached the autosave (ms since the epoch), if persisted & autosaved. */
  autosavedAt: number | null;
};

export type DocSnapshot = {
  /** Active tab id, or null when no documents are open. */
  activeTabId: string | null;
  path: string | null;
  /** True when the active document is backed by a file on disk (or when no document is open). */
  persisted: boolean;
  document: VectorDocument | null;
  version: number;
  dirty: boolean;
  canUndo: boolean;
  canRedo: boolean;
  history: HistorySnapshot;
  preview: Command[] | null;
  connection: HubStatus;
  pendingRecovery: string | null;
  /** When the last change reached the autosave (ms since the epoch), if any did. */
  autosavedAt: number | null;
  /** All open tabs in display order. */
  tabs: readonly TabSnapshot[];
};

export type Notice =
  | { kind: "ai-edit"; label: string; op: string; clientName?: string }
  | { kind: "saved"; path: string; bytes: number }
  | { kind: "exported"; path: string; bytes: number }
  /** `message`: the editor's own wording (shown instead of the code). */
  | { kind: "error"; code: string; detail?: string; message?: string }
  | { kind: "autosave-failed"; detail: string }
  | { kind: "closed"; path: string };

export type CreateArgs = { path?: string; name: string; width: number; height: number; colorMode: ColorMode; bleed?: Bleed; artboards?: ArtboardsSpec };
export type SaveOptions = { saveAs?: string; force?: boolean; overwrite?: boolean; copy?: boolean };

type StateResult = {
  path: string;
  document: VectorDocument;
  version: number;
  dirty: boolean;
  persisted?: boolean;
  canUndo: boolean;
  canRedo: boolean;
  history?: HistorySnapshot;
};

type TabRecord = {
  id: string;
  path: string;
  name: string;
  persisted: boolean;
  document: VectorDocument | null;
  version: number;
  dirty: boolean;
  canUndo: boolean;
  canRedo: boolean;
  history: HistorySnapshot;
  autosavedAt: number | null;
  /** Last known version for this tab; -1 = unknown (just opened or reconnected). */
  known: number;
  refreshing: Promise<void> | null;
  refreshAgain: boolean;
  stale: boolean;
};

const isCode = (e: unknown, code: string) => e instanceof HubError && e.code === code;

const fileBaseName = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

export function docDisplayName(path: string, docName?: string | null): string {
  if (isUntitledPath(path)) {
    const trimmed = docName?.trim();
    return trimmed && trimmed.length > 0 ? trimmed : "Sin título";
  }
  return fileBaseName(path);
}

let untitledSeq = 0;
function makeUntitledPath(): string {
  const rand =
    typeof globalThis.crypto?.randomUUID === "function"
      ? globalThis.crypto.randomUUID().replace(/-/g, "").slice(0, 10)
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  return `untitled:${++untitledSeq}_${rand}`;
}

export class DocStore {
  private snap!: DocSnapshot;
  private tabsSnap: readonly TabSnapshot[] = [];
  private display: VectorDocument | null = null;
  private tabs: TabRecord[] = [];
  private activeTabId: string | null = null;
  private preview: Command[] | null = null;
  private connection: HubStatus;
  private pendingRecovery: string | null = null;
  private tabSeq = 0;
  /** execs awaiting their response: a preview that fails meanwhile is our own edit landing. */
  private execs = 0;
  /** Paths this editor is closing: their `closed` events are no news. */
  private readonly closingPaths = new Set<string>();
  private readonly listeners = new Set<() => void>();
  private readonly noticeListeners = new Set<(n: Notice) => void>();
  private readonly previewListeners = new Set<() => void>();
  private readonly selectionListeners = new Set<(e: SelectionSyncEvent) => void>();
  private readonly detach: (() => void)[];

  constructor(private readonly hub: HubClient) {
    this.connection = hub.status;
    this.rebuildSnapshot(false);
    this.detach = [hub.onEvent((e) => this.onEvent(e)), hub.onStatus((s) => this.onStatus(s))];
  }

  // ---------- useSyncExternalStore ----------

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };

  getSnapshot = (): DocSnapshot => this.snap;

  /** The active document with the preview applied (the document itself without a preview). */
  get displayDocument(): VectorDocument | null {
    return this.display;
  }

  /** True if any open tab has unsaved changes or has not been saved to disk yet. */
  hasUnsavedChanges(): boolean {
    return this.tabs.some((t) => t.dirty || !t.persisted);
  }

  /** Suggests the next free `"Sin título N"` name based on currently open tabs. */
  nextUntitledName(): string {
    const used = new Set(this.tabs.map((t) => t.name.toLowerCase()));
    let n = 1;
    while (used.has(`sin título ${n}`)) n++;
    return `Sin título ${n}`;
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

  /** Called when another client (e.g. MCP `set_selection`) updates a document's selection. */
  onSelectionEvent(fn: (e: SelectionSyncEvent) => void): () => void {
    this.selectionListeners.add(fn);
    return () => void this.selectionListeners.delete(fn);
  }

  /** Publishes the editor's active document and selection to the hub (no-op on fake hubs without it). */
  sendEditorState(payload: EditorStatePayload): void {
    (this.hub as Partial<HubClient>).sendEditorState?.(payload);
  }

  /** Stops listening to the hub (the hub itself stays open). */
  dispose(): void {
    for (const off of this.detach) off();
  }

  // ---------- tabs & files ----------

  /** Switches the active tab without closing or unsubscribing the others. */
  activateTab(tabId: string): void {
    const tab = this.tabs.find((t) => t.id === tabId);
    if (tab === undefined || this.activeTabId === tabId) return;
    this.activeTabId = tabId;
    this.preview = null;
    this.emitSnapshot();
    if (tab.stale || tab.document === null) void this.refreshQuietly(tab.id);
  }

  /**
   * Opens `path` in a new tab (or activates its existing tab if already open). Without `recover`,
   * a file with unsaved autosaved changes is not opened: the store sets `pendingRecovery` (the
   * canonical path) and resolves; open again with `recover` true/false.
   */
  async open(path: string, recover?: boolean): Promise<void> {
    const canonical = await this.hub.subscribe(path);
    const existing = this.tabs.find((t) => t.path === canonical);
    if (existing !== undefined && recover === undefined) {
      this.activateTab(existing.id);
      return;
    }
    try {
      await this.hub.request({ op: "open", path: canonical, ...(recover === undefined ? {} : { recover }) });
    } catch (e) {
      if (existing === undefined) this.hub.unsubscribe(canonical);
      if (isCode(e, "RECOVERY_AVAILABLE")) {
        this.pendingRecovery = canonical;
        this.emitSnapshot();
        return;
      }
      throw e;
    }
    this.pendingRecovery = null;
    if (existing !== undefined) {
      existing.known = -1;
      existing.stale = true;
      this.activeTabId = existing.id;
      this.preview = null;
      this.emitSnapshot();
      await this.refreshTab(existing.id);
      return;
    }
    const tab = this.addTab(canonical, docDisplayName(canonical), !isUntitledPath(canonical), false);
    this.activeTabId = tab.id;
    this.preview = null;
    this.emitSnapshot();
    await this.refreshTab(tab.id);
  }

  /**
   * Attaches an already-open server session (disk or `untitled:*`) as a tab without running `open`.
   * Returns true if attached (or already open), false if the server no longer has the session.
   */
  async attach(path: string, opts: { activate?: boolean } = {}): Promise<boolean> {
    let canonical: string;
    try {
      canonical = await this.hub.subscribe(path);
    } catch {
      return false;
    }
    const existing = this.tabs.find((t) => t.path === canonical);
    if (existing !== undefined) {
      if (opts.activate) this.activateTab(existing.id);
      return true;
    }
    const persisted = !isUntitledPath(canonical);
    const tab = this.addTab(canonical, docDisplayName(canonical), persisted, !persisted);
    if (opts.activate) {
      this.activeTabId = tab.id;
      this.preview = null;
    }
    this.emitSnapshot();
    try {
      await this.refreshTab(tab.id);
      return true;
    } catch {
      this.hub.unsubscribe(canonical);
      this.removeTab(tab.id);
      return false;
    }
  }

  /**
   * Creates a new document in a new tab. When `args.path` is omitted, creates an in-RAM
   * (`untitled:<id>`) session that is marked dirty/unsaved until saved with `save({ saveAs })`.
   */
  async create(args: CreateArgs): Promise<void> {
    const rawPath = args.path ?? makeUntitledPath();
    const canonical = await this.hub.subscribe(rawPath);
    try {
      await this.hub.request({
        op: "create",
        path: canonical,
        name: args.name,
        width: args.width,
        height: args.height,
        colorMode: args.colorMode,
        ...(args.bleed ? { bleed: args.bleed } : {}),
        ...(args.artboards ? { artboards: args.artboards } : {}),
      });
    } catch (e) {
      if (!this.tabs.some((t) => t.path === canonical)) this.hub.unsubscribe(canonical);
      throw e;
    }
    this.pendingRecovery = null;
    const persisted = !isUntitledPath(canonical);
    const tab = this.addTab(canonical, docDisplayName(canonical, args.name), persisted, !persisted);
    this.activeTabId = tab.id;
    this.preview = null;
    this.emitSnapshot();
    await this.refreshTab(tab.id);
  }

  /**
   * Creates a new document from `templatePath` in a new tab. When `path` is omitted, creates it in
   * RAM (`untitled:<id>`).
   */
  async fromTemplate(templatePath: string, path?: string, name?: string): Promise<void> {
    const rawPath = path ?? makeUntitledPath();
    const canonical = await this.hub.subscribe(rawPath);
    try {
      await this.hub.request({
        op: "newFromTemplate",
        path: canonical,
        templatePath,
        ...(name === undefined ? {} : { name }),
      });
    } catch (e) {
      if (!this.tabs.some((t) => t.path === canonical)) this.hub.unsubscribe(canonical);
      throw e;
    }
    this.pendingRecovery = null;
    const persisted = !isUntitledPath(canonical);
    const tab = this.addTab(canonical, docDisplayName(canonical, name), persisted, !persisted);
    this.activeTabId = tab.id;
    this.preview = null;
    this.emitSnapshot();
    await this.refreshTab(tab.id);
  }

  async save(opts: SaveOptions = {}): Promise<void> {
    const tab = this.requireActiveTab();
    const path = tab.path;
    const r = await this.hub.request<{ path: string; bytes: number }>({ op: "save", path, ...opts });
    if (!opts.copy) {
      const current = this.tabs.find((t) => t.id === tab.id);
      if (current !== undefined) {
        current.dirty = false;
        current.persisted = !isUntitledPath(r.path);
        if (r.path !== current.path) {
          current.path = r.path;
          current.name = docDisplayName(r.path, current.document?.name);
        }
        this.emitSnapshot();
      }
    }
    this.notify({ kind: "saved", path: r.path, bytes: r.bytes });
  }

  /**
   * Closes the active tab (or the tab at `targetPath`) on the server (`discard` drops its unsaved
   * changes) and removes it from the store, activating a neighboring tab if any remain.
   */
  async close(discard?: boolean, targetPath?: string): Promise<void> {
    const tab = targetPath === undefined ? this.requireActiveTab() : this.tabs.find((t) => t.path === targetPath);
    if (tab === undefined) throw new HubError("NOT_OPEN", targetPath ?? "no hay un documento abierto");
    const path = tab.path;
    this.closingPaths.add(path);
    try {
      await this.hub.request({ op: "close", path, ...(discard === undefined ? {} : { discard }) });
    } finally {
      this.closingPaths.delete(path);
    }
    this.removeTab(tab.id);
    this.hub.unsubscribe(path);
  }

  // ---------- editing ----------

  /** Runs `commands` as one undo step labelled `label`. On failure the preview is dropped and the error thrown. */
  async exec(commands: Command[], label: string): Promise<void> {
    const tab = this.requireActiveTab();
    const path = tab.path;
    this.execs++;
    try {
      let r: { version: number };
      try {
        r = await this.hub.request<{ version: number }>({ op: "commands", path, commands, label });
      } catch (e) {
        if (this.preview !== null) {
          this.preview = null;
          this.emitSnapshot();
        }
        throw e;
      }
      if (this.activeTab()?.id !== tab.id || tab.path !== path) {
        if (this.preview !== null) {
          this.preview = null;
          this.emitSnapshot();
        }
        return;
      }
      if (r.version > tab.known) await this.refreshQuietly(tab.id);
      if (this.preview !== null) {
        this.preview = null;
        this.emitSnapshot();
      }
    } finally {
      this.execs--;
    }
  }

  /**
   * Sends any operation on the active document (`path` is filled in) and resolves with its result.
   * The document is refreshed afterwards, as `exec` does; a failure is thrown (code and detail of
   * the server's error) for the caller to show.
   */
  async op<T>(operation: Record<string, unknown> & { op: string }): Promise<T> {
    const tab = this.requireActiveTab();
    const path = tab.path;
    const r = await this.hub.request<T>({ ...operation, path });
    if (this.tabs.includes(tab) && tab.path === path) await this.refreshQuietly(tab.id);
    return r;
  }

  /** Shows `commands` applied on top of the active document without sending them (a drag in progress). */
  setPreview(commands: Command[] | null): void {
    this.preview = commands === null || commands.length === 0 ? null : commands;
    this.rebuildSnapshot(true, false);
  }

  async undo(): Promise<void> {
    await this.historyStep("undo");
  }

  async redo(): Promise<void> {
    await this.historyStep("redo");
  }

  /** Jumps directly to timeline position `index` (`0` = initial state) on the active document. */
  async jumpHistory(index: number): Promise<void> {
    const tab = this.requireActiveTab();
    const path = tab.path;
    await this.hub.request<{ cursor: number; steps: number }>({ op: "historyJump", path, index });
    if (this.tabs.includes(tab) && tab.path === path) await this.refreshQuietly(tab.id);
  }

  /** Undoes all consecutive MCP changes belonging to the latest AI turn in a single operation. */
  async undoAiTurn(): Promise<number> {
    const tab = this.requireActiveTab();
    const path = tab.path;
    const r = await this.hub.request<{ undone: number; cursor: number }>({ op: "undoAiTurn", path });
    if (this.tabs.includes(tab) && tab.path === path) await this.refreshQuietly(tab.id);
    return r.undone ?? 0;
  }

  /** Asks the server for the active document's state. Concurrent calls share one run. */
  refresh(): Promise<void> {
    const active = this.activeTab();
    if (active === undefined) return Promise.resolve();
    return this.refreshTab(active.id);
  }

  // ---------- internals ----------

  private activeTab(): TabRecord | undefined {
    if (this.activeTabId === null) return undefined;
    return this.tabs.find((t) => t.id === this.activeTabId);
  }

  private requireActiveTab(): TabRecord {
    const tab = this.activeTab();
    if (tab === undefined) throw new HubError("NOT_OPEN", "no hay un documento abierto");
    return tab;
  }

  private addTab(path: string, name: string, persisted: boolean, dirty: boolean): TabRecord {
    const tab: TabRecord = {
      id: `tab-${++this.tabSeq}`,
      path,
      name,
      persisted,
      document: null,
      version: 0,
      dirty,
      canUndo: false,
      canRedo: false,
      history: EMPTY_HISTORY,
      autosavedAt: null,
      known: -1,
      refreshing: null,
      refreshAgain: false,
      stale: false,
    };
    this.tabs = [...this.tabs, tab];
    return tab;
  }

  private removeTab(tabId: string): void {
    const idx = this.tabs.findIndex((t) => t.id === tabId);
    if (idx < 0) return;
    this.tabs = [...this.tabs.slice(0, idx), ...this.tabs.slice(idx + 1)];
    if (this.activeTabId === tabId) {
      const next = this.tabs[idx] ?? this.tabs[idx - 1] ?? null;
      this.activeTabId = next?.id ?? null;
      this.preview = null;
      this.emitSnapshot();
      if (next !== null && (next.stale || next.document === null)) {
        void this.refreshQuietly(next.id);
      }
      return;
    }
    this.emitSnapshot();
  }

  private async historyStep(op: "undo" | "redo"): Promise<void> {
    const tab = this.requireActiveTab();
    const path = tab.path;
    await this.hub.request({ op, path });
    if (this.tabs.includes(tab) && tab.path === path) await this.refreshQuietly(tab.id);
  }

  private refreshTab(tabId: string): Promise<void> {
    const tab = this.tabs.find((t) => t.id === tabId);
    if (tab === undefined) return Promise.resolve();
    tab.refreshAgain = true;
    tab.refreshing ??= this.refreshLoop(tab).finally(() => (tab.refreshing = null));
    return tab.refreshing;
  }

  private async refreshLoop(tab: TabRecord): Promise<void> {
    while (tab.refreshAgain) {
      tab.refreshAgain = false;
      if (!this.tabs.includes(tab)) return;
      const path = tab.path;
      let st: StateResult;
      try {
        st = await this.hub.request<StateResult>({ op: "state", path });
      } catch (e) {
        if (!this.tabs.includes(tab) || tab.path !== path) continue;
        if (isCode(e, "RECOVERY_AVAILABLE")) {
          this.pendingRecovery = path;
          this.emitSnapshot();
          continue;
        }
        throw e;
      }
      if (!this.tabs.includes(tab) || tab.path !== path || st.version < tab.known) continue;
      const fresh = st.version > tab.known;
      tab.known = st.version;
      tab.stale = false;
      tab.document = st.document;
      tab.version = st.version;
      tab.canUndo = st.canUndo;
      tab.canRedo = st.canRedo;
      tab.history = st.history ?? EMPTY_HISTORY;
      tab.persisted = st.persisted ?? !isUntitledPath(tab.path);
      tab.name = docDisplayName(tab.path, st.document?.name);
      // At the same version only a save changes `dirty`, and its event/response already said so.
      if (fresh) tab.dirty = st.dirty;
      this.emitSnapshot();
    }
  }

  /** A refresh whose failure becomes an error notice (background refreshes have no caller to throw to). */
  private async refreshQuietly(tabId: string): Promise<void> {
    try {
      await this.refreshTab(tabId);
    } catch (e) {
      const tab = this.tabs.find((t) => t.id === tabId);
      if (tab !== undefined && !tab.persisted && isCode(e, "NOT_OPEN")) {
        // Server restarted while an in-RAM tab was open: drop the orphaned tab cleanly.
        const path = tab.path;
        this.hub.unsubscribe(path);
        this.removeTab(tab.id);
        this.notify({ kind: "closed", path });
        return;
      }
      this.reportError(e);
    }
  }

  private onEvent(e: WorkspaceEvent): void {
    switch (e.type) {
      case "changed": {
        const tab = this.tabs.find((t) => t.path === e.path);
        if (tab === undefined) return;
        tab.dirty = e.dirty;
        this.emitSnapshot();
        if (e.source === "mcp") {
          this.notify({
            kind: "ai-edit",
            label: e.label ?? e.op,
            op: e.op,
            ...(e.clientName !== undefined ? { clientName: e.clientName } : {}),
          });
        }
        if (e.version > tab.known) {
          tab.stale = true;
          void this.refreshQuietly(tab.id);
        }
        return;
      }
      case "autosaved": {
        const tab = this.tabs.find((t) => t.path === e.path);
        if (tab === undefined) return;
        if (e.warning !== undefined) {
          this.notify({ kind: "autosave-failed", detail: e.warning });
          return;
        }
        tab.autosavedAt = Date.now();
        this.emitSnapshot();
        return;
      }
      case "selection": {
        for (const fn of [...this.selectionListeners]) fn(e);
        return;
      }
      case "moved": {
        const tab = this.tabs.find((t) => t.path === e.from);
        if (tab === undefined) return;
        tab.path = e.to;
        tab.persisted = !isUntitledPath(e.to);
        tab.name = docDisplayName(e.to, tab.document?.name);
        this.emitSnapshot();
        return;
      }
      case "closed": {
        const tab = this.tabs.find((t) => t.path === e.path);
        if (tab === undefined || this.closingPaths.has(e.path)) return;
        this.hub.unsubscribe(e.path);
        this.removeTab(tab.id);
        this.notify({ kind: "closed", path: e.path });
        return;
      }
    }
  }

  private onStatus(s: HubStatus): void {
    const wasDown = this.connection === "closed";
    this.connection = s;
    this.emitSnapshot();
    if (s === "open" && wasDown && this.tabs.length > 0) {
      // The server may have restarted: whatever version it reports now is the truth.
      for (const t of this.tabs) {
        t.known = -1;
        t.stale = true;
      }
      const active = this.activeTab();
      if (active !== undefined) void this.refreshQuietly(active.id);
    }
  }

  private rebuildSnapshot(notifyListeners: boolean, rebuildTabs = true): void {
    const active = this.activeTab();
    const prevDoc = this.snap?.document ?? null;
    const prevPreview = this.snap?.preview ?? null;
    const nextDoc = active?.document ?? null;
    let nextPreview = active !== undefined ? this.preview : null;
    let invalid = false;

    if (nextDoc !== prevDoc || nextPreview !== prevPreview || this.display === null) {
      if (nextDoc === null || nextPreview === null) {
        this.display = nextDoc;
      } else {
        try {
          let displayDoc = applyCommand(nextDoc, { type: "batch", commands: nextPreview }).doc;
          const dimSync = syncPreviewDimensions(nextDoc, displayDoc, nextPreview);
          if (dimSync.length > 0) displayDoc = applyCommand(displayDoc, { type: "batch", commands: dimSync }).doc;
          const blendSync = syncLiveBlendsCommands(nextDoc, displayDoc, nextPreview);
          if (blendSync.length > 0) displayDoc = applyCommand(displayDoc, { type: "batch", commands: blendSync }).doc;
          const isoSync = syncIsoViewsCommands(nextDoc, displayDoc);
          if (isoSync.length > 0) displayDoc = applyCommand(displayDoc, { type: "batch", commands: isoSync }).doc;
          this.display = displayDoc;
        } catch {
          // The document moved under the preview (an edit from elsewhere, or our own exec landing).
          this.display = nextDoc;
          nextPreview = null;
          this.preview = null;
          invalid = this.execs === 0;
        }
      }
    }

    if (rebuildTabs) {
      this.tabsSnap = this.tabs.map((t) => ({
        id: t.id,
        path: t.path,
        name: t.name,
        persisted: t.persisted,
        dirty: t.dirty,
        document: t.document,
        version: t.version,
        canUndo: t.canUndo,
        canRedo: t.canRedo,
        history: t.history,
        autosavedAt: t.autosavedAt,
      }));
    }

    this.snap = {
      activeTabId: active?.id ?? null,
      path: active?.path ?? null,
      persisted: active?.persisted ?? true,
      document: nextDoc,
      version: active?.version ?? 0,
      dirty: active?.dirty ?? false,
      canUndo: active?.canUndo ?? false,
      canRedo: active?.canRedo ?? false,
      history: active?.history ?? EMPTY_HISTORY,
      preview: nextPreview,
      connection: this.connection,
      pendingRecovery: this.pendingRecovery,
      autosavedAt: active?.autosavedAt ?? null,
      tabs: this.tabsSnap,
    };

    if (notifyListeners) {
      for (const fn of [...this.listeners]) fn();
      if (invalid) for (const fn of [...this.previewListeners]) fn();
    }
  }

  private emitSnapshot(): void {
    this.rebuildSnapshot(true);
  }

  private notify(n: Notice): void {
    for (const fn of [...this.noticeListeners]) fn(n);
  }
}
