import { applyCommand, type Command, type HistorySnapshot, type VectorDocument } from "@vector/core";
import type { DocSnapshot, Notice, SelectionSyncEvent } from "../src/doc/doc-store";
import type { EditorStatePayload } from "../src/net/hub-client";

const EMPTY_HISTORY: HistorySnapshot = { entries: [], cursor: 0, lastAiTurnCount: 0 };

/** A DocStore stand-in: applies execs to its document and records previews, execs and notices. */
export class FakeDocStore {
  doc: VectorDocument;
  preview: Command[] | null = null;
  readonly previews: (Command[] | null)[] = [];
  readonly execs: { commands: Command[]; label: string }[] = [];
  readonly notices: Notice[] = [];
  /** Operations sent with `op`, and the ids the next one answers with. */
  readonly ops: Record<string, unknown>[] = [];
  opIds: string[] = ["new-1"];
  private snap!: DocSnapshot;
  private readonly listeners = new Set<() => void>();

  constructor(doc: VectorDocument) {
    this.doc = doc;
    this.changed();
  }
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  getSnapshot = () => this.snap;
  get displayDocument(): VectorDocument {
    return this.preview ? applyCommand(this.doc, { type: "batch", commands: this.preview }).doc : this.doc;
  }
  setPreview(c: Command[] | null) {
    this.previews.push(c);
    this.preview = c && c.length > 0 ? c : null;
    this.changed();
  }
  /** Set: the next exec waits for this promise before applying. */
  hold: Promise<void> | null = null;
  async exec(commands: Command[], label: string): Promise<void> {
    this.execs.push({ commands, label });
    const wait = this.hold;
    this.hold = null;
    if (wait) await wait;
    this.doc = applyCommand(this.doc, { type: "batch", commands }).doc;
    this.preview = null;
    this.changed();
  }
  async op<T>(operation: Record<string, unknown>): Promise<T> {
    this.ops.push(operation);
    return { ids: this.opIds } as T;
  }
  undo = () => Promise.resolve();
  redo = () => Promise.resolve();
  jumpHistory = async (_index: number) => {};
  undoAiTurn = async () => 0;
  sendEditorState = (_payload: EditorStatePayload) => {};
  onSelectionEvent = (_fn: (e: SelectionSyncEvent) => void) => () => {};
  hasUnsavedChanges = () => this.snap.dirty || !this.snap.persisted;
  nextUntitledName = () => "Sin título 1";
  activateTab = () => {};
  onNotice = (_fn: (n: Notice) => void) => () => {};
  report(n: Notice) {
    this.notices.push(n);
  }
  reportError(e: unknown) {
    this.notices.push({ kind: "error", code: "TEST", detail: String(e) });
  }
  setDocument(doc: VectorDocument) {
    this.doc = doc;
    this.changed();
  }
  private changed() {
    this.snap = {
      activeTabId: "tab-1",
      path: "/tmp/caja.vct",
      persisted: true,
      document: this.doc,
      version: 1,
      dirty: false,
      canUndo: true,
      canRedo: false,
      history: EMPTY_HISTORY,
      preview: this.preview,
      connection: "open",
      pendingRecovery: null,
      autosavedAt: null,
      tabs: [
        {
          id: "tab-1",
          path: "/tmp/caja.vct",
          name: "caja.vct",
          persisted: true,
          dirty: false,
          document: this.doc,
          version: 1,
          canUndo: true,
          canRedo: false,
          history: EMPTY_HISTORY,
          autosavedAt: null,
        },
      ],
    };
    for (const fn of [...this.listeners]) fn();
  }
}
