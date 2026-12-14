/** The ids of the selected nodes, in selection order. Task 8 adds `prune`. */
export class Selection {
  private current: readonly string[] = [];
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

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  }

  private changed(): void {
    for (const fn of [...this.listeners]) fn();
  }
}
