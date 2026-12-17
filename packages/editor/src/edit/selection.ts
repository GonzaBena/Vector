import { findNode, isEditable, type VectorDocument } from "@vector/core";

/**
 * The ids of the selected nodes, in selection order. Only editable nodes belong here (locked ones,
 * or inside a locked group or layer, never do; hidden ones may): the editor prunes it after every
 * document change. Also tracks one or more picked layers in the Layers panel so users can delete
 * or group multiple layers at once.
 */
export type SelectionSnapshot = {
  ids: readonly string[];
  scope: string | null;
  layers: readonly string[];
};

export class Selection {
  private current: readonly string[] = [];
  private chosenLayers: readonly string[] = [];
  private entered: string | null = null;
  /** The document of the latest `prune` (the editor prunes after every change): what `set` checks the scope against. */
  private known: VectorDocument | null = null;
  private readonly listeners = new Set<() => void>();

  get ids(): readonly string[] {
    return this.current;
  }

  set(ids: readonly string[]): void {
    const next = [...new Set(ids)];
    // Ids that are not children of the scope group are top level ones: the scope is left.
    const left = this.entered !== null && this.outsideScope(next);
    if (left) this.entered = null;
    if (!left && next.length === this.current.length && next.every((id, i) => id === this.current[i])) return;
    this.current = next;
    this.changed();
  }

  /** Whether any of `ids` is not a direct child of the scope group in the latest known document. */
  private outsideScope(ids: readonly string[]): boolean {
    const doc = this.known;
    if (doc === null || this.entered === null) return false;
    return ids.some((id) => findNode(doc, id)?.parent.id !== this.entered);
  }

  /** The group being edited from inside (its children are what clicks pick), or null. */
  get scope(): string | null {
    return this.entered;
  }

  /** Goes inside `groupId`: its children become pickable and the selection starts empty. */
  enter(groupId: string): void {
    if (this.entered === groupId && this.current.length === 0) return;
    this.entered = groupId;
    this.current = [];
    this.changed();
  }

  /** Leaves the scope; the group stays selected. */
  exit(): void {
    const group = this.entered;
    if (group === null) return;
    this.entered = null;
    this.current = [group];
    this.changed();
  }

  /** Adds `id`, or removes it if it is selected. */
  toggle(id: string): void {
    this.set(this.current.includes(id) ? this.current.filter((x) => x !== id) : [...this.current, id]);
  }

  clear(): void {
    this.set([]);
  }

  /**
   * Drops the ids that no longer exist in `doc` or got locked there (hidden ones stay); the scope
   * is left (nothing selected) when its group is gone or can no longer be edited.
   */
  prune(doc: VectorDocument): void {
    this.known = doc;
    let dirty = false;
    const validLayers = this.chosenLayers.filter((id) => doc.layers.some((l) => l.id === id));
    if (validLayers.length !== this.chosenLayers.length) {
      this.chosenLayers = validLayers;
      dirty = true;
    }
    if (this.entered !== null && (findNode(doc, this.entered)?.node.type !== "group" || !isEditable(doc, this.entered))) {
      this.entered = null;
      this.current = [];
      this.changed();
      return;
    }
    const next = this.current.filter((id) => isEditable(doc, id));
    if (next.length !== this.current.length || !next.every((id, i) => id === this.current[i])) {
      this.current = next;
      dirty = true;
    }
    if (dirty) this.changed();
  }

  /** The last layer picked in the layers panel, if any (it may no longer exist). */
  get pickedLayer(): string | null {
    return this.chosenLayers.at(-1) ?? null;
  }

  /** All layers currently selected in the layers panel (only active when no objects are selected). */
  get pickedLayers(): readonly string[] {
    return this.chosenLayers;
  }

  /** Picks a single layer in the layers panel (used when nothing is selected). */
  chooseLayer(id: string | null): void {
    const next = id === null ? [] : [id];
    if (next.length === this.chosenLayers.length && next.every((x, i) => x === this.chosenLayers[i])) return;
    this.chosenLayers = next;
    this.changed();
  }

  /** Selects multiple layers in the layers panel (and clears object selection). */
  setLayers(ids: readonly string[]): void {
    const next = [...new Set(ids)];
    const sameLayers = next.length === this.chosenLayers.length && next.every((x, i) => x === this.chosenLayers[i]);
    if (sameLayers && this.current.length === 0) return;
    this.chosenLayers = next;
    this.current = [];
    this.changed();
  }

  /** Toggles a layer in the multi-layer selection (and clears object selection). */
  toggleLayer(id: string): void {
    const base = this.current.length > 0 ? [] : this.chosenLayers;
    const next = base.includes(id) ? base.filter((x) => x !== id) : [...base, id];
    this.setLayers(next);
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
    for (let i = this.chosenLayers.length - 1; i >= 0; i--) {
      const id = this.chosenLayers[i]!;
      if (doc.layers.some((l) => l.id === id)) return id;
    }
    return doc.layers.at(-1)?.id ?? null;
  }

  /** Captures the current selection + group scope + picked layers (for switching document tabs). */
  snapshot(): SelectionSnapshot {
    return { ids: [...this.current], scope: this.entered, layers: [...this.chosenLayers] };
  }

  /** Restores a previously captured selection for another tab and prunes it against `doc`. */
  restore(snap: SelectionSnapshot | undefined, doc: VectorDocument | null): void {
    this.entered = snap?.scope ?? null;
    this.current = snap ? [...snap.ids] : [];
    this.chosenLayers = snap ? [...snap.layers] : [];
    if (doc !== null) this.prune(doc);
    else this.known = null;
    this.changed();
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
