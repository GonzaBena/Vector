export const LAYOUT_KEY = "vector.layout.v2";

/** Fixed panel widths so sidebar controls and buttons never crush or wrap awkwardly. */
export const MAIN_PANEL_WIDTH = 320;
export const SECONDARY_EXPANDED_WIDTH = 264;
export const SECONDARY_COMPACT_WIDTH = 42;

/** The sections of the side dock, in their default order (Capas on top, Propiedades below). */
export const SECTION_IDS = ["capas", "propiedades", "alinear", "variables"] as const;
export type SectionId = (typeof SECTION_IDS)[number];

export type PanelColumn = "main" | "secondary";

export const SECTION_LABELS: Record<SectionId, string> = {
  capas: "Capas",
  propiedades: "Propiedades",
  alinear: "Alinear",
  variables: "Variables",
};

export type LayoutData = {
  /** Sections in the main right column, top to bottom (hidden ones keep their place). */
  main: readonly SectionId[];
  /** Sections in the secondary Illustrator-style column, top to bottom (hidden ones keep their place). */
  secondary: readonly SectionId[];
  /** Whether the secondary column is expanded to full panels or compacted into an icon strip. */
  secondaryExpanded: boolean;
  /** Sections the Ventana menu has turned off. */
  hidden: readonly SectionId[];
  /** Sections folded to their header. */
  collapsed: readonly SectionId[];
};

const DEFAULTS: LayoutData = {
  main: ["capas", "propiedades"],
  secondary: ["alinear", "variables"],
  secondaryExpanded: false,
  hidden: [],
  collapsed: [],
};

const isSection = (v: unknown): v is SectionId => (SECTION_IDS as readonly unknown[]).includes(v);

/** The known section ids of `raw`, each once, in its order; `fallback` when `raw` is not a list. */
function sections(raw: unknown, fallback: readonly SectionId[]): SectionId[] {
  if (!Array.isArray(raw)) return [...fallback];
  return [...new Set(raw.filter(isSection))];
}

function sanitize(raw: Record<string, unknown>): LayoutData {
  const hasColumns = Array.isArray(raw.main) || Array.isArray(raw.secondary);
  let main: SectionId[];
  let secondary: SectionId[];

  if (hasColumns) {
    main = sections(raw.main, []);
    const seen = new Set<SectionId>(main);
    secondary = sections(raw.secondary, []).filter((id) => !seen.has(id));
    for (const id of secondary) seen.add(id);
    for (const id of SECTION_IDS) {
      if (!seen.has(id)) {
        if (DEFAULTS.secondary.includes(id)) secondary.push(id);
        else main.push(id);
      }
    }
  } else {
    main = [...DEFAULTS.main];
    secondary = [...DEFAULTS.secondary];
  }

  return {
    main,
    secondary,
    secondaryExpanded: typeof raw.secondaryExpanded === "boolean" ? raw.secondaryExpanded : DEFAULTS.secondaryExpanded,
    hidden: sections(raw.hidden, DEFAULTS.hidden),
    collapsed: sections(raw.collapsed, DEFAULTS.collapsed),
  };
}

function storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function load(store: Storage | null): LayoutData {
  try {
    const raw = store?.getItem(LAYOUT_KEY);
    if (!raw) return DEFAULTS;
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return DEFAULTS;
    return sanitize(parsed as Record<string, unknown>);
  } catch {
    return DEFAULTS;
  }
}

const toggled = (list: readonly SectionId[], id: SectionId): SectionId[] =>
  list.includes(id) ? list.filter((x) => x !== id) : [...list, id];

const sameList = (a: readonly SectionId[], b: readonly SectionId[]): boolean =>
  a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * How the editor lays out its Illustrator-style two-column right dock, persisted in `localStorage`
 * (`vector.layout.v2`). Same subscribe/getSnapshot pattern as the other stores.
 */
export class LayoutState {
  private snap: LayoutData;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly store: Storage | null = storage()) {
    this.snap = load(this.store);
  }

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };

  getSnapshot = (): LayoutData => this.snap;

  /** Which column `id` currently belongs to. */
  columnOf(id: SectionId): PanelColumn {
    return this.snap.secondary.includes(id) ? "secondary" : "main";
  }

  toggleHidden(id: SectionId): void {
    this.update({ hidden: toggled(this.snap.hidden, id) });
  }

  toggleCollapsed(id: SectionId): void {
    this.update({ collapsed: toggled(this.snap.collapsed, id) });
  }

  setCollapsed(id: SectionId, collapsed: boolean): void {
    const has = this.snap.collapsed.includes(id);
    if (has === collapsed) return;
    this.update({ collapsed: toggled(this.snap.collapsed, id) });
  }

  toggleSecondaryExpanded(): void {
    this.update({ secondaryExpanded: !this.snap.secondaryExpanded });
  }

  setSecondaryExpanded(expanded: boolean): void {
    this.update({ secondaryExpanded: expanded });
  }

  /**
   * Moves `id` to `column` at `index` (clamped; other sections keep their relative order).
   * Supports both reordering within a column and docking into the other column.
   */
  moveSection(id: SectionId, column: PanelColumn, index: number): void {
    const main = this.snap.main.filter((x) => x !== id);
    const secondary = this.snap.secondary.filter((x) => x !== id);
    const target = column === "main" ? main : secondary;
    const at = Math.min(target.length, Math.max(0, Math.round(index)));
    target.splice(at, 0, id);
    if (sameList(main, this.snap.main) && sameList(secondary, this.snap.secondary)) return;
    this.update({ main, secondary });
  }

  /** Sends `id` to the end of the other column (main ↔ secondary). */
  moveToOtherColumn(id: SectionId): void {
    const nextCol: PanelColumn = this.columnOf(id) === "main" ? "secondary" : "main";
    const list = nextCol === "main" ? this.snap.main : this.snap.secondary;
    this.moveSection(id, nextCol, list.length);
  }

  /** Restores the default two-column Illustrator layout (Capas + Propiedades in main, Alinear + Variables in compact secondary). */
  resetSections(): void {
    this.update({
      main: DEFAULTS.main,
      secondary: DEFAULTS.secondary,
      secondaryExpanded: DEFAULTS.secondaryExpanded,
      hidden: DEFAULTS.hidden,
      collapsed: DEFAULTS.collapsed,
    });
  }

  private update(patch: Partial<LayoutData>): void {
    const next = { ...this.snap, ...patch };
    const same =
      sameList(next.main, this.snap.main) &&
      sameList(next.secondary, this.snap.secondary) &&
      next.secondaryExpanded === this.snap.secondaryExpanded &&
      sameList(next.hidden, this.snap.hidden) &&
      sameList(next.collapsed, this.snap.collapsed);
    if (same) return;
    this.snap = next;
    try {
      this.store?.setItem(LAYOUT_KEY, JSON.stringify(next));
    } catch {
      // storage full or disabled
    }
    for (const fn of [...this.listeners]) fn();
  }
}
