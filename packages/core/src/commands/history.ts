import type { VectorDocument } from "../model/types";
import { applyCommand } from "./apply";
import type { Command } from "./types";

type Listener = (doc: VectorDocument) => void;

/** Linear undo/redo over `applyCommand`. Stacks hold the commands that move one step back/forward. */
export class History {
  private current: VectorDocument;
  private readonly limit: number;
  private undoStack: Command[] = [];
  private redoStack: Command[] = [];
  private readonly listeners = new Set<Listener>();

  constructor(doc: VectorDocument, opts: { limit?: number } = {}) {
    this.current = doc;
    this.limit = Math.max(0, opts.limit ?? 200);
  }

  get doc(): VectorDocument {
    return this.current;
  }

  /** Applies `cmd`, records its inverse and clears redo. On failure throws and changes nothing. */
  execute(cmd: Command): VectorDocument {
    const { doc, inverse } = applyCommand(this.current, cmd);
    this.undoStack.push(inverse);
    if (this.undoStack.length > this.limit) this.undoStack.splice(0, this.undoStack.length - this.limit);
    this.redoStack = [];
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
    return this.step(this.undoStack, this.redoStack);
  }

  redo(): VectorDocument | null {
    return this.step(this.redoStack, this.undoStack);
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

  private step(from: Command[], to: Command[]): VectorDocument | null {
    const cmd = from.at(-1);
    if (!cmd) return null;
    const { doc, inverse } = applyCommand(this.current, cmd);
    from.pop();
    to.push(inverse);
    return this.commit(doc);
  }

  private commit(doc: VectorDocument): VectorDocument {
    this.current = doc;
    for (const fn of [...this.listeners]) fn(doc);
    return doc;
  }
}
