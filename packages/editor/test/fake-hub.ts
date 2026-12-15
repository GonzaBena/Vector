import { createDocument } from "@vector/core";
import type { FileApi } from "../src/net/api";
import { DocStore } from "../src/doc/doc-store";
import type { HubClient, HubStatus, WorkspaceEvent } from "../src/net/hub-client";

/** Just the surface DocStore uses, driven by the test. */
export class FakeHub {
  status: HubStatus = "connecting";
  readonly requests: Record<string, unknown>[] = [];
  private readonly events = new Set<(e: WorkspaceEvent) => void>();
  private readonly statuses = new Set<(s: HubStatus) => void>();
  private version = 0;
  readonly path = "/tmp/caja.vct";
  /** What `state` returns; replace it (then `emit` a change) to change the document. */
  document = createDocument({ name: "Caja" });

  request<T>(op: Record<string, unknown>): Promise<T> {
    this.requests.push(op);
    if (op.op === "state") {
      return Promise.resolve({
        path: this.path,
        document: this.document,
        version: this.version,
        dirty: this.version > 0,
        canUndo: this.version > 0,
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
    if (e.type === "changed") this.version = e.version;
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
