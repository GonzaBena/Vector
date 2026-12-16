export const LAYOUT_KEY = "vector.layout.v1";

export const DEFAULT_PANEL_WIDTH = 300;
export const MIN_PANEL_WIDTH = 200;
export const MAX_PANEL_WIDTH = 480;

/** The sections of the side panel, in their default order. */
export const SECTION_IDS = ["propiedades", "variables", "capas", "alinear"] as const;
export type SectionId = (typeof SECTION_IDS)[number];

export const SECTION_LABELS: Record<SectionId, string> = {
  propiedades: "Propiedades",
  variables: "Variables",
  capas: "Capas",
  alinear: "Alinear",
};

export type LayoutData = {
  /** The side panel's width in px. */
  width: number;
  /** The sections from top to bottom (hidden ones keep their place). */
  order: readonly SectionId[];
  /** Sections the Ventana menu has turned off. */
  hidden: readonly SectionId[];
  /** Sections folded to their header. */
  collapsed: readonly SectionId[];
};

const DEFAULTS: LayoutData = {
  width: DEFAULT_PANEL_WIDTH,
  order: SECTION_IDS,
  hidden: [],
  // Variables used to be behind a tab: it starts folded so the panel looks as it did.
  collapsed: ["variables"],
};

/**
 * The side panel's width for a requested `px` and a window `windowWidth` wide: between 200 and 480,
 * and never more than half of the window (the canvas keeps the rest).
 */
export function clampWidth(px: number, windowWidth: number): number {
  if (!Number.isFinite(px)) return DEFAULT_PANEL_WIDTH;
  const max = Math.max(MIN_PANEL_WIDTH, Math.min(MAX_PANEL_WIDTH, Math.floor(windowWidth / 2)));
  return Math.round(Math.min(max, Math.max(MIN_PANEL_WIDTH, px)));
}

const isSection = (v: unknown): v is SectionId => (SECTION_IDS as readonly unknown[]).includes(v);

/** The known section ids of `raw`, each once, in its order; `fallback` when `raw` is not a list. */
function sections(raw: unknown, fallback: readonly SectionId[]): SectionId[] {
  if (!Array.isArray(raw)) return [...fallback];
  return [...new Set(raw.filter(isSection))];
}

function sanitize(raw: Record<string, unknown>): LayoutData {
  const order = sections(raw.order, SECTION_IDS);
  for (const id of SECTION_IDS) if (!order.includes(id)) order.push(id);
  return {
    // The window may be smaller than when it was saved: `App` clamps again to the current one.
    width: typeof raw.width === "number" ? clampWidth(raw.width, Infinity) : DEFAULT_PANEL_WIDTH,
    order,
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

/**
 * How the editor lays out its panels, kept in `localStorage` (`vector.layout.v1`) like the
 * preferences. Same subscribe/getSnapshot pattern as the other stores.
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

  setWidth(px: number, windowWidth: number): void {
    this.update({ width: clampWidth(px, windowWidth) });
  }

  resetWidth(): void {
    this.update({ width: DEFAULT_PANEL_WIDTH });
  }

  toggleHidden(id: SectionId): void {
    this.update({ hidden: toggled(this.snap.hidden, id) });
  }

  toggleCollapsed(id: SectionId): void {
    this.update({ collapsed: toggled(this.snap.collapsed, id) });
  }

  /** Puts `id` at `index` of the order (clamped; the others keep their relative order). */
  moveSection(id: SectionId, index: number): void {
    const rest = this.snap.order.filter((x) => x !== id);
    const at = Math.min(rest.length, Math.max(0, Math.round(index)));
    const order = [...rest.slice(0, at), id, ...rest.slice(at)];
    if (order.every((x, i) => x === this.snap.order[i])) return;
    this.update({ order });
  }

  /** Shows every section again, unfolded in the default order; the width stays. */
  resetSections(): void {
    this.update({ order: DEFAULTS.order, hidden: DEFAULTS.hidden, collapsed: DEFAULTS.collapsed });
  }

  private update(patch: Partial<LayoutData>): void {
    const next = { ...this.snap, ...patch };
    const same =
      next.width === this.snap.width &&
      next.order === this.snap.order &&
      next.hidden === this.snap.hidden &&
      next.collapsed === this.snap.collapsed;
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
