import type { ColorMode, Point } from "@vector/core";
import type { DocStore } from "../doc/doc-store";
import { ApiError, type FileApi, type PdfInfo } from "../net/api";
import { HubError } from "../net/hub-client";
import type { Action, ActionRegistry, EditorState } from "./registry";

/**
 * The Archivo menu's flows: which dialog is up, the recent documents, and what each answer does.
 * An external store (`subscribe`/`getSnapshot`) the dialogs render from. Everything goes through
 * the DocStore (hub) or the `/api` (folder listings): the editor never touches the disk.
 */

export type DialogState =
  | { kind: "open" }
  | { kind: "new" }
  /** `pickImage`: only add the image to the document (no node) and hand its asset id over (an image variable's value). */
  | { kind: "import"; pickImage?: (assetId: string) => void }
  | { kind: "dropPdf"; fileName: string; pdfData: string; info: PdfInfo; center?: Point }
  | { kind: "export" }
  | { kind: "saveAs"; dir?: string; name?: string }
  | { kind: "fileChanged"; path: string }
  | { kind: "fileExists"; target: string }
  | { kind: "recovery"; path: string }
  /**
   * `then`: what the user asked for once the document is dealt with. `close` (Ctrl+W): Guardar
   * saves and closes. `switch` (opening another one): Guardar saves and the old document stays open
   * on the server; No guardar always closes it dropping the changes (the only way to discard them).
   */
  | { kind: "unsaved"; path: string; mode: "close" | "switch"; then: () => Promise<void> }
  | { kind: "colorMode"; mode: ColorMode }
  | { kind: "preferences" }
  | { kind: "canvasSize" }
  | { kind: "imageSize" }
  | { kind: "server" }
  | { kind: "claude" }
  | { kind: "shortcuts" }
  | { kind: "about" };

export type FlowsSnapshot = {
  dialog: DialogState | null;
  /** The server's home folder (canonical), for the `~` abbreviation; null until known. */
  home: string | null;
  /** Most recent first, at most `MAX_RECENT`. */
  recent: readonly string[];
};

export type NewDocument = {
  dir: string;
  name: string;
  width: number;
  height: number;
  colorMode: ColorMode;
  /** Set: the document is a copy of this `.vct` (`newFromTemplate`); size and mode come from it. */
  template?: string;
};

export const RECENT_KEY = "vector.recent";
export const LAST_DIR_KEY = "vector.lastDir";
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

/** A file name typed by the user, with `.vct` (added when missing). */
export const vctName = (name: string): string => (/\.vct$/i.test(name) ? name : `${name}.vct`);

/** The document name a file name stands for: without `.vct`. */
export const stem = (name: string): string => name.replace(/\.vct$/i, "");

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
    return Array.isArray(v) ? v.filter((p): p is string => typeof p === "string").slice(0, MAX_RECENT) : [];
  } catch {
    return [];
  }
}

export class FileFlows {
  private snap: FlowsSnapshot;
  private readonly listeners = new Set<() => void>();
  private lastRecovery: string | null;
  private lastPath: string | null;
  /** A save in flight: another one is not sent meanwhile. */
  private saving = false;

  constructor(
    readonly store: DocStore,
    readonly api: FileApi,
    private readonly storage: Storage | null = browserStorage(),
  ) {
    this.snap = { dialog: null, home: null, recent: readRecent(storage) };
    this.lastRecovery = store.getSnapshot().pendingRecovery;
    this.lastPath = store.getSnapshot().path;
  }

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };

  getSnapshot = (): FlowsSnapshot => this.snap;

  /**
   * Starts following the store and asks the server for the home folder. Returns the stop function.
   * A document that needs recovering shows its dialog. When the document goes away or changes
   * under a dialog about it (Claude closed it, another client saved it elsewhere) the dialog goes
   * too; an unsaved-changes dialog that was switching documents goes on with the switch.
   */
  start(): () => void {
    const off = this.store.subscribe(() => {
      const s = this.store.getSnapshot();
      const p = s.pendingRecovery;
      if (p !== this.lastRecovery && p !== null) this.show({ kind: "recovery", path: p });
      this.lastRecovery = p;
      if (s.path !== this.lastPath) {
        this.lastPath = s.path;
        this.documentChanged();
      }
    });
    let live = true;
    this.api.listDir().then(
      (l) => {
        if (live) this.update({ home: l.dir });
      },
      () => {},
    );
    return () => {
      live = false;
      off();
    };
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
      d.kind === "export"
    )
      this.dismiss();
    else if (d.kind === "unsaved") {
      this.dismiss();
      if (d.mode === "switch") void d.then();
    }
  }

  show(dialog: DialogState): void {
    this.update({ dialog });
  }

  dismiss(): void {
    if (this.snap.dialog !== null) this.update({ dialog: null });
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
    if (path === null) return;
    this.setRecent([path, ...this.snap.recent.filter((p) => p !== path)].slice(0, MAX_RECENT));
  }

  removeRecent(path: string): void {
    this.setRecent(this.snap.recent.filter((p) => p !== path));
  }

  private setRecent(recent: string[]): void {
    writeItem(this.storage, RECENT_KEY, JSON.stringify(recent));
    this.update({ recent });
  }

  // ---------- opening ----------

  /** Opens `path` (after asking about unsaved changes in the current document). */
  async openPath(path: string): Promise<void> {
    this.dismiss();
    if (path === this.store.getSnapshot().path) return;
    await this.replaceCurrent(() => this.load(path));
  }

  /** Opens a recent document; one that no longer exists is reported and taken off the list. */
  async openRecent(path: string): Promise<void> {
    let exists: boolean;
    try {
      const l = await this.api.listDir(dirName(path));
      exists = l.entries.some((e) => e.kind === "vct" && e.name === baseName(path));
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

  async create(d: NewDocument): Promise<void> {
    this.dismiss();
    const path = joinPath(d.dir, vctName(d.name));
    await this.replaceCurrent(async () => {
      try {
        if (d.template !== undefined) await this.store.fromTemplate(d.template, path, d.name);
        else await this.store.create({ path, name: d.name, width: d.width, height: d.height, colorMode: d.colorMode });
      } catch (e) {
        this.store.reportError(e);
        return;
      }
      this.addRecent(this.store.getSnapshot().path);
    });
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

  /**
   * Runs `next` (opening or creating another document) right away, unless the current document
   * has unsaved changes: then after the unsaved-changes dialog. The current document is not
   * closed on the server (Claude may have it open too); the store just stops following it.
   */
  private async replaceCurrent(next: () => Promise<void>): Promise<void> {
    const s = this.store.getSnapshot();
    if (s.path !== null && s.dirty) return this.show({ kind: "unsaved", path: s.path, mode: "switch", then: next });
    await next();
  }

  // ---------- saving ----------

  async save(): Promise<void> {
    if (this.store.getSnapshot().path === null) return;
    await this.trySave({});
  }

  /** Overwrites a file that changed on disk (the FILE_CHANGED dialog's Sobrescribir). */
  async overwriteChanged(): Promise<void> {
    this.dismiss();
    await this.trySave({ force: true });
  }

  async saveAs(target: string, overwrite = false): Promise<void> {
    this.dismiss();
    await this.trySave(overwrite ? { saveAs: target, overwrite: true } : { saveAs: target });
  }

  /** Resolves true when saved; a conflict opens its dialog, other errors become a notice. */
  private async trySave(opts: { saveAs?: string; force?: boolean; overwrite?: boolean }): Promise<boolean> {
    if (this.saving) return false;
    const path = this.store.getSnapshot().path;
    this.saving = true;
    try {
      await this.store.save(opts);
    } catch (e) {
      const code = codeOf(e);
      if (code === "FILE_CHANGED" && path !== null) this.show({ kind: "fileChanged", path });
      else if (code === "FILE_EXISTS" && opts.saveAs !== undefined) this.show({ kind: "fileExists", target: opts.saveAs });
      else this.store.reportError(e);
      return false;
    } finally {
      this.saving = false;
    }
    this.addRecent(this.store.getSnapshot().path);
    return true;
  }

  // ---------- closing ----------

  /** Ctrl+W: closes the document on the server; with unsaved changes, asks first. */
  async close(): Promise<void> {
    const s = this.store.getSnapshot();
    if (s.path === null) return;
    if (s.dirty) return this.show({ kind: "unsaved", path: s.path, mode: "close", then: () => Promise.resolve() });
    await this.closeQuietly(false);
  }

  /**
   * The unsaved-changes dialog's answers: Guardar saves (then closes, for Ctrl+W, or goes on with
   * the switch); No guardar closes dropping the changes, then goes on.
   */
  async closeSaving(): Promise<void> {
    const d = this.snap.dialog;
    if (d?.kind !== "unsaved") return;
    this.dismiss();
    if (!(await this.trySave({}))) return;
    if (d.mode === "close" && !(await this.closeQuietly(false))) return;
    await d.then();
  }

  async closeDiscarding(): Promise<void> {
    const d = this.snap.dialog;
    if (d?.kind !== "unsaved") return;
    this.dismiss();
    if (await this.closeQuietly(true)) await d.then();
  }

  /** Resolves true once the document is closed (NOT_OPEN: someone else already closed it). */
  private async closeQuietly(discard: boolean): Promise<boolean> {
    try {
      await this.store.close(discard || undefined);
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
    { id: "file.close", label: "Cerrar documento", menu: "archivo", shortcut: "Ctrl+W", enabled: hasDoc, run: () => flows.close() },
  ];
  for (const a of actions) r.register(a);
}
