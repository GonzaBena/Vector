import { createDocument, type VectorDocument } from "@vector/core";
import type { FileApi } from "../src/net/api";
import { DocStore } from "../src/doc/doc-store";
import { isUntitledPath, type HubClient, type HubStatus, type WorkspaceEvent } from "../src/net/hub-client";

type SessionEntry = {
  document: VectorDocument;
  version: number;
  dirty: boolean;
  persisted: boolean;
};

/** Just the surface DocStore uses, driven by the test. Supports multiple open documents and untitled RAM sessions. */
export class FakeHub {
  status: HubStatus = "connecting";
  readonly requests: Record<string, unknown>[] = [];
  private readonly events = new Set<(e: WorkspaceEvent) => void>();
  private readonly statuses = new Set<(s: HubStatus) => void>();
  private readonly sessions = new Map<string, SessionEntry>();
  readonly path = "/tmp/caja.vct";
  /** Default document for `this.path`; replace it (then `emit` a change) to change the document. */
  document = createDocument({ name: "Caja" });

  private ensureSession(path: string, fallbackName?: string): SessionEntry {
    let s = this.sessions.get(path);
    if (s === undefined) {
      const persisted = !isUntitledPath(path);
      const doc = path === this.path ? this.document : createDocument({ name: fallbackName ?? (path.split("/").pop()?.replace(/\.vctt?$/i, "") || "Sin título") });
      s = { document: doc, version: 0, dirty: !persisted, persisted };
      this.sessions.set(path, s);
    } else if (path === this.path) {
      s.document = this.document;
    }
    return s;
  }

  request<T>(op: Record<string, unknown>): Promise<T> {
    this.requests.push(op);
    const p = typeof op.path === "string" ? op.path : this.path;
    if (op.op === "create") {
      const persisted = !isUntitledPath(p);
      const doc = createDocument({
        name: typeof op.name === "string" ? op.name : "Sin título",
        width: typeof op.width === "number" ? op.width : 297,
        height: typeof op.height === "number" ? op.height : 210,
        colorMode: op.colorMode === "rgb" ? "rgb" : "cmyk",
      });
      if (p === this.path) this.document = doc;
      this.sessions.set(p, { document: doc, version: 0, dirty: !persisted, persisted });
      return Promise.resolve({ summary: {}, recoveredAvailable: false } as T);
    }
    if (op.op === "newFromTemplate") {
      const persisted = !isUntitledPath(p);
      const doc = createDocument({ name: typeof op.name === "string" ? op.name : "Desde plantilla" });
      if (p === this.path) this.document = doc;
      this.sessions.set(p, { document: doc, version: 0, dirty: !persisted, persisted });
      return Promise.resolve({ summary: {}, recoveredAvailable: false } as T);
    }
    if (op.op === "open") {
      this.ensureSession(p);
      return Promise.resolve({ summary: {}, recoveredAvailable: false } as T);
    }
    if (op.op === "save") {
      const s = this.ensureSession(p);
      const target = typeof op.saveAs === "string" ? op.saveAs : p;
      const isCopy = op.copy === true;
      if (!isCopy) {
        s.dirty = false;
        s.persisted = true;
        if (target !== p) {
          this.sessions.delete(p);
          this.sessions.set(target, s);
          this.emit({ type: "moved", from: p, to: target });
        }
        this.emit({ type: "changed", path: target, version: s.version, dirty: false, op: "save", source: "editor" });
      }
      return Promise.resolve({ path: target, bytes: 1234 } as T);
    }
    if (op.op === "close") {
      this.sessions.delete(p);
      return Promise.resolve({ path: p } as T);
    }
    if (op.op === "state") {
      const s = this.ensureSession(p);
      return Promise.resolve({
        path: p,
        document: s.document,
        version: s.version,
        dirty: s.dirty,
        persisted: s.persisted,
        canUndo: s.version > 0,
        canRedo: false,
      } as T);
    }
    return Promise.resolve({ summary: {}, recoveredAvailable: false } as T);
  }
  subscribe(path: string): Promise<string> {
    return Promise.resolve(path);
  }
  unsubscribe(): void {}
  onEvent(fn: (e: WorkspaceEvent) => void) {
    this.events.add(fn);
    return () => void this.events.delete(fn);
  }
  onStatus(fn: (s: HubStatus) => void) {
    this.statuses.add(fn);
    return () => void this.statuses.delete(fn);
  }
  setStatus(s: HubStatus) {
    this.status = s;
    for (const fn of this.statuses) fn(s);
  }
  emit(e: WorkspaceEvent) {
    if (e.type === "changed") {
      const s = this.ensureSession(e.path);
      s.version = e.version;
      s.dirty = e.dirty;
    }
    for (const fn of this.events) fn(e);
  }
}

/** A DocStore over a FakeHub: no socket is ever opened. */
export function fakeStore(): { hub: FakeHub; store: DocStore } {
  const hub = new FakeHub();
  return { hub, store: new DocStore(hub as unknown as HubClient) };
}

/** An `/api` that never answers: App's folder and version requests stay pending (no network, no late renders). */
export const idleApi: FileApi = { listDir: () => new Promise(() => {}), health: () => new Promise(() => {}), pdfInfo: () => new Promise(() => {}) };
