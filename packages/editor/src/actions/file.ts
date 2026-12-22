import type { ArtboardLayoutSpec as ArtboardsSpec, Bleed, ColorMode, EffectKind, Point } from "@vector/core";
import { docDisplayName, type DocStore } from "../doc/doc-store";
import {
  ApiError,
  type CloudConfigPatch,
  type CloudIndexEntry,
  type CloudItemKind,
  type CloudSyncStatus,
  type ConflictStrategy,
  type FileApi,
  type PdfInfo,
  type ServerInfo,
} from "../net/api";
import { HubError, isUntitledPath } from "../net/hub-client";
import { pendingGuards, type Action, type ActionRegistry, type EditorState } from "./registry";

export { docDisplayName, isUntitledPath };

/**
 * The Archivo menu's flows: which dialog is up, the recent documents, open tab management, and
 * what each answer does. An external store (`subscribe`/`getSnapshot`) the dialogs render from.
 * Everything goes through the DocStore (hub) or `/api` (folder listings): the editor never touches
 * the disk.
 */

export type DialogState =
  | { kind: "open" }
  | { kind: "new"; template?: string; preset?: string }
  /** `pickImage`: only add the image to the document (no node) and hand its asset id over (an image variable's value or image replacement). */
  | { kind: "import"; pickImage?: (assetId: string) => void; title?: string; confirmLabel?: string }
  | { kind: "dropPdf"; fileName: string; pdfData: string; info: PdfInfo; center?: Point }
  | { kind: "export" }
  | { kind: "saveAs"; dir?: string; name?: string; asTemplate?: boolean; afterSave?: "close" }
  | { kind: "fileChanged"; path: string }
  | { kind: "fileExists"; target: string; copy?: boolean; afterSave?: "close" }
  | { kind: "recovery"; path: string }
  /** Asking before closing a tab that has unsaved changes or was never saved to disk (`!persisted`). */
  | { kind: "unsaved"; tabId: string; path: string; name: string; persisted: boolean }
  | { kind: "colorMode"; mode: ColorMode }
  | { kind: "document" }
  | { kind: "preferences"; tab?: "editor" | "agent" }
  | { kind: "canvasSize" }
  | { kind: "imageSize" }
  | { kind: "removeBackground" }
  | { kind: "imageTrace" }
  | { kind: "effects"; tab: EffectKind }
  | { kind: "server" }
  | { kind: "cloud" }
  | { kind: "cloudConflict"; item: CloudIndexEntry }
  | { kind: "cloudDelete"; item: CloudIndexEntry; reopen?: "open" }
  | { kind: "claude" }
  | { kind: "shortcuts" }
  | { kind: "about" };

export type FlowsSnapshot = {
  dialog: DialogState | null;
  /** The server's home folder (canonical), for the `~` abbreviation; null until known. */
  home: string | null;
  /** Most recent first, at most `MAX_RECENT`. */
  recent: readonly string[];
  /** Latest Vector Cloud sync status (null if unavailable). */
  cloud: CloudSyncStatus | null;
  /** Latest live server info: open documents, active MCP usage and connected clients. */
  server: ServerInfo | null;
  /** Bumped each time a cloud item is deleted, so lists showing cloud items reload. */
  cloudRev: number;
};

export type NewDocument = {
  name: string;
  width: number;
  height: number;
  colorMode: ColorMode;
  /** Bleed in mm per side (omitted: none). Ignored with a template. */
  bleed?: Bleed;
  /** Several equal artboards (omitted: one). Ignored with a template. */
  artboards?: ArtboardsSpec;
  /** Set: the document is a copy of this `.vct`/`.vctt` (`newFromTemplate`); size and mode come from it. */
  template?: string;
};

export const RECENT_KEY = "vector.recent";
export const LAST_DIR_KEY = "vector.lastDir";
export const OPEN_TABS_KEY = "vector.openTabs";
export const MAX_RECENT = 8;

// ---------- paths (POSIX: the server runs on Linux) ----------

export const baseName = (path: string): string => path.slice(path.lastIndexOf("/") + 1);
export const dirName = (path: string): string => {
  const i = path.lastIndexOf("/");
  return i <= 0 ? "/" : path.slice(0, i);
};
export const joinPath = (dir: string, name: string): string => (dir.endsWith("/") ? dir + name : `${dir}/${name}`);

/** `path` with the home folder written `~`. */
export function tildePath(path: string, home: string | null): string {
  if (home === null || home === "/") return path;
  if (path === home) return "~";
  return path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

/** Whether `path` is a template file (`.vctt`). */
export const isTemplatePath = (path: string): boolean => /\.vctt$/i.test(path);

/** A file name typed by the user, with `.vct` (added when missing; `.vctt` is kept as typed). */
export const vctName = (name: string): string => (/\.vctt?$/i.test(name) ? name : `${name}.vct`);

/** A template file name typed by the user, always ending in `.vctt`. */
export const vcttName = (name: string): string => (/\.vctt$/i.test(name) ? name : `${name.replace(/\.vct$/i, "")}.vctt`);

/** The document name a file name stands for: without `.vct` or `.vctt`. */
export const stem = (name: string): string => name.replace(/\.vctt?$/i, "");

/** Encodes a document path into a readable URL hash (`#/home/u/caja.vct`). */
export function encodeDocHash(path: string): string {
  return "#" + path.split("/").map(encodeURIComponent).join("/");
}

/** Decodes a `.vct`/`.vctt` path from a URL hash (`#/home/u/caja.vct`), or null if empty/invalid. */
export function parseDocHash(hash: string): string | null {
  if (!hash || hash === "#") return null;
  const raw = hash.startsWith("#") ? hash.slice(1) : hash;
  if (!raw) return null;
  try {
    const decoded = raw.split("/").map(decodeURIComponent).join("/");
    return /^([A-Za-z]:)?[\\/]/.test(decoded) && /\.vctt?$/i.test(decoded) ? decoded : null;
  } catch {
    return null;
  }
}

/** Updates the browser URL hash to reflect the open disk document without adding history entries. */
function writeDocHash(path: string | null): void {
  if (typeof window === "undefined" || !window.history?.replaceState) return;
  const nextHash = path === null || isUntitledPath(path) ? "" : encodeDocHash(path);
  if (window.location.hash === nextHash) return;
  const base = `${window.location.pathname}${window.location.search}`;
  try {
    window.history.replaceState(null, "", nextHash === "" ? base : `${base}${nextHash}`);
  } catch {
    // Restricted origin or sandboxed environment
  }
}

const codeOf = (e: unknown): string | undefined => (e instanceof HubError || e instanceof ApiError ? e.code : undefined);

// ---------- storage ----------

/** `localStorage`, or null where it is disabled (reading it may throw). */
function browserStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function browserSessionStorage(): Storage | null {
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
}

function readItem(storage: Storage | null, key: string): string | null {
  try {
    return storage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

/** Storage failures (quota, disabled) never fail a flow: the value just isn't remembered. */
function writeItem(storage: Storage | null, key: string, value: string): void {
  try {
    storage?.setItem(key, value);
  } catch {
    // not remembered
  }
}

function readRecent(storage: Storage | null): string[] {
  try {
    const v: unknown = JSON.parse(readItem(storage, RECENT_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((p): p is string => typeof p === "string" && !isUntitledPath(p)).slice(0, MAX_RECENT) : [];
  } catch {
    return [];
  }
}

type SavedTabSession = { paths: string[]; active: string | null };

function readSavedTabs(storage: Storage | null): SavedTabSession | null {
  try {
    const raw = readItem(storage, OPEN_TABS_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as { paths?: unknown; active?: unknown };
    if (!Array.isArray(v.paths)) return null;
    const paths = v.paths.filter((p): p is string => typeof p === "string" && p.length > 0);
    if (paths.length === 0) return null;
    return { paths, active: typeof v.active === "string" ? v.active : null };
  } catch {
    return null;
  }
}

export class FileFlows {
  private snap: FlowsSnapshot;
  private readonly listeners = new Set<() => void>();
  private lastRecovery: string | null;
  private lastPath: string | null;
  private lastTabId: string | null;
  /** A save in flight: another one is not sent meanwhile. */
  private saving = false;

  constructor(
    readonly store: DocStore,
    readonly api: FileApi,
    private readonly storage: Storage | null = browserStorage(),
    private readonly session: Storage | null = browserSessionStorage(),
  ) {
    this.snap = { dialog: null, home: null, recent: readRecent(storage), cloud: null, server: null, cloudRev: 0 };
    const s = store.getSnapshot();
    this.lastRecovery = s.pendingRecovery;
    this.lastPath = s.path;
    this.lastTabId = s.activeTabId;
  }

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };

  getSnapshot = (): FlowsSnapshot => this.snap;

  /**
   * Starts following the store and asks the server for the home folder. Returns the stop function.
   * Restores tabs from URL hash / sessionStorage on page reload. A document that needs recovering
   * shows its dialog. When the active tab changes under a document-scoped dialog, the dialog closes.
   */
  start(): () => void {
    let live = true;
    let restoring = false;

    const persistTabs = () => {
      if (restoring) return;
      const s = this.store.getSnapshot();
      writeItem(
        this.session,
        OPEN_TABS_KEY,
        JSON.stringify({ paths: s.tabs.map((t) => t.path), active: s.path }),
      );
    };

    const off = this.store.subscribe(() => {
      const s = this.store.getSnapshot();
      const p = s.pendingRecovery;
      if (p !== this.lastRecovery && p !== null) this.show({ kind: "recovery", path: p });
      this.lastRecovery = p;
      const tabChanged = s.activeTabId !== this.lastTabId;
      const pathChanged = s.path !== this.lastPath;
      if (tabChanged || pathChanged) {
        this.lastTabId = s.activeTabId;
        this.lastPath = s.path;
        writeDocHash(s.path);
        if (tabChanged) this.documentChanged();
      }
      persistTabs();
    });

    const currentSnap = this.store.getSnapshot();
    if (currentSnap.path !== null) {
      writeDocHash(currentSnap.path);
    } else if (typeof window !== "undefined") {
      const hashPath = parseDocHash(window.location.hash);
      const saved = readSavedTabs(this.session);
      if (saved !== null) {
        restoring = true;
        void this.restoreTabs(saved, hashPath).finally(() => {
          restoring = false;
          if (!live) return;
          persistTabs();
          const s = this.store.getSnapshot();
          if (s.path === null && s.pendingRecovery === null) writeDocHash(null);
        });
      } else if (hashPath !== null) {
        void this.load(hashPath).then(() => {
          if (!live) return;
          const s = this.store.getSnapshot();
          if (s.path === null && s.pendingRecovery === null) writeDocHash(null);
        });
      }
    }

    const onHashChange = () => {
      if (typeof window === "undefined") return;
      const target = parseDocHash(window.location.hash);
      const current = this.store.getSnapshot().path;
      if (target !== null && target !== current) void this.openPath(target);
    };
    if (typeof window !== "undefined") window.addEventListener("hashchange", onHashChange);

    this.api.listDir().then(
      (l) => {
        if (live) this.update({ home: l.dir });
      },
      () => {},
    );
    let retryTimer: number | undefined;
    const pollCloud = () => {
      if (!live || !this.api.cloud) return;
      void this.api.cloud.status().then(
        (cloud) => {
          if (!live) return;
          this.update({ cloud });
          if (cloud.syncing && retryTimer === undefined) {
            retryTimer = window.setTimeout(() => {
              retryTimer = undefined;
              pollCloud();
            }, 800);
          }
        },
        () => {},
      );
    };
    pollCloud();
    const pollServer = () => {
      if (!live || !this.api.serverInfo) return;
      void this.api.serverInfo().then(
        (server) => {
          if (live) this.update({ server });
        },
        () => {},
      );
    };
    pollServer();
    const serverTimer = this.api.serverInfo ? window.setInterval(pollServer, 4_000) : undefined;
    const timer = this.api.cloud ? window.setInterval(pollCloud, 30_000) : undefined;
    return () => {
      live = false;
      if (typeof window !== "undefined") window.removeEventListener("hashchange", onHashChange);
      if (retryTimer !== undefined) window.clearTimeout(retryTimer);
      if (serverTimer !== undefined) window.clearInterval(serverTimer);
      if (timer !== undefined) window.clearInterval(timer);
      off();
    };
  }

  private async restoreTabs(saved: SavedTabSession, hashPath: string | null): Promise<void> {
    let liveUntitled: Set<string> | null = null;
    if (saved.paths.some((p) => isUntitledPath(p)) && this.api.serverInfo) {
      try {
        const info = await this.api.serverInfo();
        liveUntitled = new Set(info.openDocuments.map((d) => d.path).filter(isUntitledPath));
      } catch {
        liveUntitled = new Set();
      }
    }
    for (const p of saved.paths) {
      if (isUntitledPath(p)) {
        if (liveUntitled?.has(p)) await this.store.attach(p);
      } else {
        await this.store.open(p).catch(() => undefined);
      }
    }
    if (hashPath !== null) {
      await this.load(hashPath);
      return;
    }
    if (saved.active !== null) {
      const match = this.store.getSnapshot().tabs.find((t) => t.path === saved.active);
      if (match !== undefined) this.store.activateTab(match.id);
    }
  }

  private documentChanged(): void {
    const d = this.snap.dialog;
    if (d === null) return;
    if (
      d.kind === "fileChanged" ||
      d.kind === "saveAs" ||
      d.kind === "colorMode" ||
      d.kind === "import" ||
      d.kind === "dropPdf" ||
      d.kind === "export" ||
      d.kind === "unsaved"
    ) {
      this.dismiss();
    }
  }

  show(dialog: DialogState): void {
    this.update({ dialog });
  }

  dismiss(): void {
    if (this.snap.dialog === null) return;
    const wasUnsaved = this.snap.dialog.kind === "unsaved";
    this.update({ dialog: null });
    if (wasUnsaved) writeDocHash(this.store.getSnapshot().path);
  }

  /** Where the folder browsers start: the last folder listed, else the home folder. */
  get lastDir(): string | undefined {
    return readItem(this.storage, LAST_DIR_KEY) ?? undefined;
  }

  rememberDir(dir: string): void {
    writeItem(this.storage, LAST_DIR_KEY, dir);
  }

  /** A value the dialogs remember between sessions (null when none, or storage is off). */
  getItem(key: string): string | null {
    return readItem(this.storage, key);
  }

  setItem(key: string, value: string): void {
    writeItem(this.storage, key, value);
  }

  // ---------- recent ----------

  addRecent(path: string | null): void {
    if (path === null || isUntitledPath(path)) return;
    this.setRecent([path, ...this.snap.recent.filter((p) => p !== path)].slice(0, MAX_RECENT));
  }

  removeRecent(path: string): void {
    this.setRecent(this.snap.recent.filter((p) => p !== path));
  }

  private setRecent(recent: string[]): void {
    writeItem(this.storage, RECENT_KEY, JSON.stringify(recent));
    this.update({ recent });
  }

  // ---------- tabs ----------

  /** Commits any pending on-canvas text edit and switches to `tabId`. */
  async selectTab(tabId: string): Promise<void> {
    const pending = pendingGuards();
    if (pending !== null) await pending;
    this.store.activateTab(tabId);
  }

  // ---------- opening & creating ----------

  /** Opens `path` in a new tab (or focuses its existing tab if already open). */
  async openPath(path: string): Promise<void> {
    this.dismiss();
    const pending = pendingGuards();
    if (pending !== null) await pending;
    const existing = this.store.getSnapshot().tabs.find((t) => t.path === path);
    if (existing !== undefined) {
      this.store.activateTab(existing.id);
      return;
    }
    await this.load(path);
  }

  /** Opens a recent document; one that no longer exists is reported and taken off the list. */
  async openRecent(path: string): Promise<void> {
    let exists: boolean;
    try {
      const l = await this.api.listDir(dirName(path));
      exists = l.entries.some((e) => (e.kind === "vct" || e.kind === "vctt") && e.name === baseName(path));
    } catch (e) {
      if (codeOf(e) !== "FILE_NOT_FOUND") {
        this.store.reportError(e);
        return;
      }
      exists = false;
    }
    if (!exists) {
      this.removeRecent(path);
      this.store.report({
        kind: "error",
        code: "FILE_NOT_FOUND",
        message: `«${baseName(path)}» ya no existe: se sacó de la lista de recientes`,
      });
      return;
    }
    await this.openPath(path);
  }

  /** Creates a new document in RAM (no file written to disk until the user saves) in a new tab. */
  async create(d: NewDocument): Promise<void> {
    this.dismiss();
    const pending = pendingGuards();
    if (pending !== null) await pending;
    try {
      if (d.template !== undefined) {
        await this.store.fromTemplate(d.template, undefined, d.name);
      } else {
        await this.store.create({
          name: d.name,
          width: d.width,
          height: d.height,
          colorMode: d.colorMode,
          ...(d.bleed ? { bleed: d.bleed } : {}),
          ...(d.artboards ? { artboards: d.artboards } : {}),
        });
      }
    } catch (e) {
      this.store.reportError(e);
    }
  }

  // ---------- cloud ----------

  async refreshCloud(): Promise<CloudSyncStatus | null> {
    if (!this.api.cloud) return null;
    try {
      const cloud = await this.api.cloud.status();
      this.update({ cloud });
      return cloud;
    } catch {
      return null;
    }
  }

  /** Deletes a cloud project/template (queued as pending-delete when offline). Rethrows on failure, dialog stays up. */
  async deleteCloudItem(item: CloudIndexEntry): Promise<void> {
    if (!this.api.cloud) return;
    await this.api.cloud.deleteItem(item.kind, item.id);
    await this.refreshCloud();
    this.update({ cloudRev: this.snap.cloudRev + 1 });
    this.dismiss();
  }

  async updateCloudConfig(patch: CloudConfigPatch): Promise<CloudSyncStatus | null> {
    if (!this.api.cloud) return null;
    const cloud = await this.api.cloud.updateConfig(patch);
    this.update({ cloud });
    return cloud;
  }

  async pairCloud(url: string, code?: string): Promise<CloudSyncStatus | null> {
    if (!this.api.cloud?.pairConnect) return null;
    const cloud = await this.api.cloud.pairConnect(url, code);
    this.update({ cloud });
    return cloud;
  }

  async syncCloud(): Promise<CloudSyncStatus | null> {
    if (!this.api.cloud) return null;
    try {
      const cloud = await this.api.cloud.syncNow();
      this.update({ cloud });
      return cloud;
    } catch (e) {
      this.store.reportError(e);
      return null;
    }
  }

  /** Downloads (if online/needed) and opens a cloud project or template in the local Workspace. */
  async openCloudItem(kind: CloudItemKind, id: string): Promise<void> {
    if (!this.api.cloud) return;
    this.dismiss();
    let localPath: string;
    try {
      const prep = await this.api.cloud.prepareOpen(kind, id);
      localPath = prep.path;
    } catch (e) {
      this.store.reportError(e);
      return;
    }
    void this.refreshCloud();
    await this.openPath(localPath);
  }

  /** Opens Nuevo documento prefilled with a global cloud template (works offline from cache). */
  async useCloudTemplate(id: string): Promise<void> {
    if (!this.api.cloud) return;
    try {
      const prep = await this.api.cloud.prepareOpen("template", id);
      this.show({ kind: "new", template: prep.path });
    } catch (e) {
      this.store.reportError(e);
    }
  }

  /** Saves the current document to Mi Nube (`project`) or Plantillas globales (`template`). */
  async saveToCloud(
    kind: CloudItemKind,
    id: string,
    overwrite = false,
    copy = false,
    afterSave?: "close",
  ): Promise<void> {
    if (!this.api.cloud) return;
    this.dismiss();
    let targetPath: string;
    try {
      const prep = await this.api.cloud.prepareTarget(kind, id);
      targetPath = prep.path;
    } catch (e) {
      this.store.reportError(e);
      return;
    }
    await this.saveAs(targetPath, overwrite, copy, afterSave);
  }

  async resolveCloudConflict(kind: CloudItemKind, id: string, strategy: ConflictStrategy): Promise<void> {
    if (!this.api.cloud) return;
    const currentPath = this.store.getSnapshot().path;
    try {
      const res = await this.api.cloud.resolveConflict(kind, id, strategy);
      this.dismiss();
      await this.refreshCloud();
      if ((strategy === "useCloud" || strategy === "saveAsCopy") && currentPath === res.localPath) {
        await this.load(res.localPath);
      }
    } catch (e) {
      this.store.reportError(e);
    }
  }

  /** The answer to the recovery dialog. */
  async recover(recover: boolean): Promise<void> {
    const d = this.snap.dialog;
    if (d?.kind !== "recovery") return;
    this.dismiss();
    await this.load(d.path, recover);
  }

  private async load(path: string, recover?: boolean): Promise<void> {
    try {
      await (recover === undefined ? this.store.open(path) : this.store.open(path, recover));
    } catch (e) {
      if (codeOf(e) === "FILE_NOT_FOUND") this.removeRecent(path);
      this.store.reportError(e);
      return;
    }
    const s = this.store.getSnapshot();
    if (s.pendingRecovery !== null) this.show({ kind: "recovery", path: s.pendingRecovery });
    else this.addRecent(s.path);
  }

  // ---------- saving ----------

  async save(): Promise<void> {
    const s = this.store.getSnapshot();
    if (s.path === null) return;
    if (!s.persisted) {
      const name = s.document?.name;
      this.show({ kind: "saveAs", ...(name ? { name } : {}) });
      return;
    }
    await this.trySave({});
  }

  /** Overwrites a file that changed on disk (the FILE_CHANGED dialog's Sobrescribir). */
  async overwriteChanged(): Promise<void> {
    this.dismiss();
    await this.trySave({ force: true });
  }

  async saveAs(target: string, overwrite = false, copy = false, afterSave?: "close"): Promise<void> {
    this.dismiss();
    const ok = await this.trySave(
      {
        saveAs: target,
        ...(overwrite ? { overwrite: true } : {}),
        ...(copy ? { copy: true } : {}),
      },
      afterSave,
    );
    if (ok && afterSave === "close" && !copy) {
      await this.closeQuietly(false);
    }
  }

  /** Resolves true when saved; a conflict opens its dialog, other errors become a notice. */
  private async trySave(
    opts: { saveAs?: string; force?: boolean; overwrite?: boolean; copy?: boolean },
    afterSave?: "close",
  ): Promise<boolean> {
    if (this.saving) return false;
    const path = this.store.getSnapshot().path;
    this.saving = true;
    try {
      await this.store.save(opts);
    } catch (e) {
      const code = codeOf(e);
      if (code === "FILE_CHANGED" && path !== null) this.show({ kind: "fileChanged", path });
      else if (code === "FILE_EXISTS" && opts.saveAs !== undefined) {
        this.show({
          kind: "fileExists",
          target: opts.saveAs,
          ...(opts.copy ? { copy: true } : {}),
          ...(afterSave ? { afterSave } : {}),
        });
      } else this.store.reportError(e);
      return false;
    } finally {
      this.saving = false;
    }
    if (!opts.copy) this.addRecent(this.store.getSnapshot().path);
    const savedPath = opts.saveAs ?? this.store.getSnapshot().path;
    const cloud = await this.refreshCloud();
    if (cloud !== null && savedPath !== null) {
      const conflict = cloud.conflicts.find((c) => c.localPath === savedPath);
      if (conflict !== undefined) this.show({ kind: "cloudConflict", item: conflict });
    }
    return true;
  }

  // ---------- closing ----------

  /** Ctrl+W: closes the active document (or `tabId` if specified); asks if dirty or not saved to disk. */
  async close(tabId?: string): Promise<void> {
    const pending = pendingGuards();
    if (pending !== null) await pending;
    const s = this.store.getSnapshot();
    const tab = tabId !== undefined ? s.tabs.find((t) => t.id === tabId) : s.tabs.find((t) => t.id === s.activeTabId);
    if (tab === undefined) return;
    if (tab.dirty || !tab.persisted) {
      if (tab.id !== s.activeTabId) this.store.activateTab(tab.id);
      this.show({ kind: "unsaved", tabId: tab.id, path: tab.path, name: tab.name, persisted: tab.persisted });
      return;
    }
    await this.closeQuietly(false, tab.path);
  }

  /** Alias for closing a specific tab from the tab bar. */
  closeTab(tabId: string): Promise<void> {
    return this.close(tabId);
  }

  /**
   * The unsaved-changes dialog's answers:
   * - For a persisted document: saves in place and closes.
   * - For an in-RAM document (`!persisted`): opens `SaveAsDialog` with `afterSave: "close"`.
   */
  async closeSaving(): Promise<void> {
    const d = this.snap.dialog;
    if (d?.kind !== "unsaved") return;
    this.dismiss();
    if (!d.persisted) {
      this.store.activateTab(d.tabId);
      this.show({ kind: "saveAs", name: d.name, afterSave: "close" });
      return;
    }
    if (!(await this.trySave({}))) return;
    await this.closeQuietly(false, d.path);
  }

  async closeDiscarding(): Promise<void> {
    const d = this.snap.dialog;
    if (d?.kind !== "unsaved") return;
    this.dismiss();
    await this.closeQuietly(true, d.path);
  }

  /** Resolves true once the document is closed (NOT_OPEN: someone else already closed it). */
  private async closeQuietly(discard: boolean, targetPath?: string): Promise<boolean> {
    try {
      const isCurrent = targetPath === undefined || targetPath === this.store.getSnapshot().path;
      if (isCurrent) await this.store.close(discard || undefined);
      else await this.store.close(discard || undefined, targetPath);
      return true;
    } catch (e) {
      if (codeOf(e) === "NOT_OPEN") return true;
      this.store.reportError(e);
      return false;
    }
  }

  private update(patch: Partial<FlowsSnapshot>): void {
    this.snap = { ...this.snap, ...patch };
    for (const fn of [...this.listeners]) fn();
  }
}

const hasDoc = (s: EditorState) => s.doc.document !== null;

/** The Archivo menu. Replaces the placeholders. */
export function registerFileActions(r: ActionRegistry, flows: FileFlows): void {
  const actions: Action[] = [
    { id: "file.new", label: "Nuevo…", menu: "archivo", shortcut: "Ctrl+N", enabled: () => true, run: () => flows.show({ kind: "new" }) },
    { id: "file.open", label: "Abrir…", menu: "archivo", shortcut: "Ctrl+O", enabled: () => true, run: () => flows.show({ kind: "open" }) },
    {
      id: "file.recent",
      label: "Abrir reciente",
      menu: "archivo",
      enabled: () => true,
      submenu: () => {
        const { recent, home } = flows.getSnapshot();
        if (recent.length === 0) return [{ id: "none", label: "No hay documentos recientes", disabled: true, run: () => {} }];
        return recent.map((p) => ({ id: p, label: tildePath(p, home), run: () => void flows.openRecent(p) }));
      },
      run: () => {},
    },
    { id: "file.save", label: "Guardar", menu: "archivo", shortcut: "Ctrl+S", enabled: hasDoc, run: () => flows.save() },
    {
      id: "file.saveAs",
      label: "Guardar como…",
      menu: "archivo",
      shortcut: "Ctrl+Shift+S",
      enabled: hasDoc,
      run: () => flows.show({ kind: "saveAs" }),
    },
    {
      id: "file.saveTemplate",
      label: "Guardar como plantilla…",
      menu: "archivo",
      enabled: hasDoc,
      run: () => flows.show({ kind: "saveAs", asTemplate: true }),
    },
    { id: "file.close", label: "Cerrar documento", menu: "archivo", shortcut: "Ctrl+W", enabled: hasDoc, run: () => flows.close() },
  ];
  for (const a of actions) r.register(a);
}
