import type { VectorDocument } from "../model/types";
import { applyCommand } from "./apply";
import type { Command } from "./types";

type Listener = (doc: VectorDocument) => void;

export type HistorySource = "editor" | "mcp";

export type HistoryEntryMeta = {
  id: number;
  label: string;
  source?: HistorySource;
  clientName?: string;
  op?: string;
  timestamp: number;
};

export type HistoryEntryInput = {
  label?: string;
  source?: HistorySource;
  clientName?: string;
  op?: string;
  timestamp?: number;
};

export type HistorySnapshot = {
  /** Chronological timeline: `0..cursor-1` are applied (undoable); `cursor..length-1` are undone (redoable). */
  entries: HistoryEntryMeta[];
  /** Number of currently applied entries (`0` = initial document state). */
  cursor: number;
  /** Number of consecutive trailing MCP entries forming the latest AI turn at `cursor`. */
  lastAiTurnCount: number;
};

/** Max gap (ms) between consecutive MCP edits to still consider them part of the same AI turn. */
export const AI_TURN_GAP_MS = 90_000;

function defaultLabel(cmd: Command): string {
  if (cmd.type === "batch" && typeof cmd.label === "string" && cmd.label.trim() !== "") return cmd.label.trim();
  return cmd.type;
}

/** Linear undo/redo over `applyCommand`. Stacks hold the commands that move one step back/forward. */
export class History {
  private current: VectorDocument;
  private readonly limit: number;
  private undoStack: Command[] = [];
  private redoStack: Command[] = [];
  private undoMeta: HistoryEntryMeta[] = [];
  private redoMeta: HistoryEntryMeta[] = [];
  private seq = 0;
  private readonly listeners = new Set<Listener>();

  constructor(doc: VectorDocument, opts: { limit?: number } = {}) {
    this.current = doc;
    this.limit = Math.max(0, opts.limit ?? 200);
  }

  get doc(): VectorDocument {
    return this.current;
  }

  /** Applies `cmd`, records its inverse and clears redo. On failure throws and changes nothing. */
  execute(cmd: Command, metaInput: HistoryEntryInput = {}): VectorDocument {
    const { doc, inverse } = applyCommand(this.current, cmd);
    const meta: HistoryEntryMeta = {
      id: ++this.seq,
      label: metaInput.label && metaInput.label.trim() !== "" ? metaInput.label.trim() : defaultLabel(cmd),
      ...(metaInput.source !== undefined ? { source: metaInput.source } : {}),
      ...(metaInput.clientName !== undefined ? { clientName: metaInput.clientName } : {}),
      ...(metaInput.op !== undefined ? { op: metaInput.op } : {}),
      timestamp: metaInput.timestamp ?? Date.now(),
    };
    this.undoStack.push(inverse);
    this.undoMeta.push(meta);
    if (this.undoStack.length > this.limit) {
      const drop = this.undoStack.length - this.limit;
      this.undoStack.splice(0, drop);
      this.undoMeta.splice(0, drop);
    }
    this.redoStack = [];
    this.redoMeta = [];
    return this.commit(doc);
  }

  /**
   * Applies `cmd` without recording an undo entry or clearing redo. Intended for internal
   * housekeeping (such as embedding font assets on save/export) whose additions do not conflict
   * with earlier undo entries. On failure throws and changes nothing.
   */
  applySilent(cmd: Command): VectorDocument {
    const { doc } = applyCommand(this.current, cmd);
    return this.commit(doc);
  }

  undo(): VectorDocument | null {
    const doc = this.stepRaw(this.undoStack, this.redoStack, this.undoMeta, this.redoMeta);
    return doc === null ? null : this.commit(doc);
  }

  redo(): VectorDocument | null {
    const doc = this.stepRaw(this.redoStack, this.undoStack, this.redoMeta, this.undoMeta);
    return doc === null ? null : this.commit(doc);
  }

  /**
   * Moves directly to `targetCursor` in the timeline (`0` = initial state, `entries.length` = latest).
   * Returns the number of steps moved (`0` if already at `targetCursor`).
   */
  jumpTo(targetCursor: number): number {
    const total = this.undoStack.length + this.redoStack.length;
    const clamped = Math.max(0, Math.min(total, Math.trunc(targetCursor)));
    const delta = clamped - this.undoStack.length;
    if (delta === 0) return 0;
    const steps = Math.abs(delta);
    const from = delta < 0 ? this.undoStack : this.redoStack;
    const to = delta < 0 ? this.redoStack : this.undoStack;
    const fromMeta = delta < 0 ? this.undoMeta : this.redoMeta;
    const toMeta = delta < 0 ? this.redoMeta : this.undoMeta;
    let doc: VectorDocument | null = null;
    for (let i = 0; i < steps; i++) {
      doc = this.stepRaw(from, to, fromMeta, toMeta);
      if (doc === null) break;
    }
    if (doc !== null) this.commit(doc);
    return steps;
  }

  /** Counts how many consecutive entries at the top of `undoStack` belong to the latest AI turn. */
  aiTurnUndoCount(gapMs: number = AI_TURN_GAP_MS): number {
    if (this.undoMeta.length === 0) return 0;
    const top = this.undoMeta.at(-1)!;
    if (top.source !== "mcp") return 0;
    let count = 1;
    let prevTs = top.timestamp;
    const client = top.clientName;
    for (let i = this.undoMeta.length - 2; i >= 0; i--) {
      const m = this.undoMeta[i]!;
      if (m.source !== "mcp") break;
      if (client !== undefined && m.clientName !== undefined && m.clientName !== client) break;
      if (Math.abs(prevTs - m.timestamp) > gapMs) break;
      count++;
      prevTs = m.timestamp;
    }
    return count;
  }

  /** Timeline snapshot for UI history panels and server `state` responses. */
  snapshot(gapMs: number = AI_TURN_GAP_MS): HistorySnapshot {
    const entries: HistoryEntryMeta[] = [
      ...this.undoMeta.map((m) => ({ ...m })),
      ...[...this.redoMeta].reverse().map((m) => ({ ...m })),
    ];
    return {
      entries,
      cursor: this.undoStack.length,
      lastAiTurnCount: this.aiTurnUndoCount(gapMs),
    };
  }

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  private stepRaw(
    from: Command[],
    to: Command[],
    fromMeta: HistoryEntryMeta[],
    toMeta: HistoryEntryMeta[],
  ): VectorDocument | null {
    const cmd = from.at(-1);
    if (!cmd) return null;
    const { doc, inverse } = applyCommand(this.current, cmd);
    from.pop();
    to.push(inverse);
    const meta = fromMeta.pop();
    if (meta) toMeta.push(meta);
    this.current = doc;
    return doc;
  }

  private commit(doc: VectorDocument): VectorDocument {
    this.current = doc;
    for (const fn of [...this.listeners]) fn(doc);
    return doc;
  }
}
