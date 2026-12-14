import { findNode, isEditable, type VectorDocument } from "@vector/core";

/**
 * The ids of the selected nodes, in selection order. Only editable nodes belong here (locked ones,
 * or inside a locked group or layer, never do; hidden ones may): the editor prunes it after every
 * document change.
 */
export class Selection {
  private current: readonly string[] = [];
  private chosenLayer: string | null = null;
  private readonly listeners = new Set<() => void>();

  get ids(): readonly string[] {
    return this.current;
  }

  set(ids: readonly string[]): void {
    const next = [...new Set(ids)];
    if (next.length === this.current.length && next.every((id, i) => id === this.current[i])) return;
    this.current = next;
    this.changed();
  }

  /** Adds `id`, or removes it if it is selected. */
  toggle(id: string): void {
    this.set(this.current.includes(id) ? this.current.filter((x) => x !== id) : [...this.current, id]);
  }

  clear(): void {
    this.set([]);
  }

  /** Drops the ids that no longer exist in `doc` or got locked there (hidden ones stay). */
  prune(doc: VectorDocument): void {
    this.set(this.current.filter((id) => isEditable(doc, id)));
  }

  /** The layer picked in the layers panel, if any (it may no longer exist). */
  get pickedLayer(): string | null {
    return this.chosenLayer;
  }

  /** The layer picked in the layers panel (used when nothing is selected). */
  chooseLayer(id: string | null): void {
    if (id === this.chosenLayer) return;
    this.chosenLayer = id;
    this.changed();
  }

  /**
   * The layer new objects go to: the last selected object's; without a selection, the one picked
   * in the layers panel; else the top layer. Null for a document without layers.
   */
  activeLayer(doc: VectorDocument): string | null {
    const last = this.current.at(-1);
    let f = last === undefined ? null : findNode(doc, last);
    while (f) {
      const parentId = f.parent.id;
      if (doc.layers.some((l) => l.id === parentId)) return parentId;
      f = findNode(doc, parentId);
    }
    if (this.chosenLayer !== null && doc.layers.some((l) => l.id === this.chosenLayer)) return this.chosenLayer;
    return doc.layers.at(-1)?.id ?? null;
  }

  /** Bound: usable as `useSyncExternalStore`'s subscribe. */
  onChange = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };

  private changed(): void {
    for (const fn of [...this.listeners]) fn();
  }
}
