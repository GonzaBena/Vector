export const LAYOUT_KEY = "vector.layout.v2";

/** Default and min/max panel widths (px) so sidebar controls never crush or wrap awkwardly. */
export const MAIN_PANEL_WIDTH = 320;
export const MIN_MAIN_PANEL_WIDTH = 240;
export const MAX_MAIN_PANEL_WIDTH = 560;
export const SECONDARY_EXPANDED_WIDTH = 264;
export const MIN_SECONDARY_PANEL_WIDTH = 220;
export const MAX_SECONDARY_PANEL_WIDTH = 440;
export const SECONDARY_COMPACT_WIDTH = 42;
const MIN_WORKSPACE_RESERVE = 360;

/** Vertical bounds (in px) when the user resizes a section inside a dock column. */
export const MIN_SECTION_HEIGHT = 110;
export const MAX_SECTION_HEIGHT = 1200;

/** The sections of the side dock, in their default order (Capas on top, Propiedades below). */
export const SECTION_IDS = [
  "capas",
  "propiedades",
  "transparencia",
  "efectos",
  "color",
  "paletas",
  "alinear",
  "volumen",
  "variables",
  "historial",
] as const;
export type SectionId = (typeof SECTION_IDS)[number];

export type PanelColumn = "main" | "secondary";

export const SECTION_LABELS: Record<SectionId, string> = {
  capas: "Capas",
  propiedades: "Propiedades",
  transparencia: "Transparencia",
  efectos: "Efectos",
  color: "Color",
  paletas: "Paletas",
  alinear: "Alinear",
  volumen: "Volumen",
  variables: "Variables",
  historial: "Historial",
};

export type LayoutData = {
  /** Sections in the main right column, top to bottom (hidden ones keep their place). */
  main: readonly SectionId[];
  /** Sections in the secondary Illustrator-style column, top to bottom (hidden ones keep their place). */
  secondary: readonly SectionId[];
  /** User-chosen width (px) of the main right column. */
  mainWidth: number;
  /** User-chosen width (px) of the secondary column when expanded. */
  secondaryWidth: number;
  /** Whether the secondary column is expanded to full panels or compacted into an icon strip. */
  secondaryExpanded: boolean;
  /** Whether the left tools bar is expanded to 2 columns (showing all paint & draw-mode buttons) or collapsed to 1 column. */
  toolbarExpanded: boolean;
  /** Sections the Ventana menu has turned off. */
  hidden: readonly SectionId[];
  /** Sections folded to their header. */
  collapsed: readonly SectionId[];
  /** Optional user-resized vertical heights (px, including header) for non-last open sections. */
  sectionHeights: Readonly<Partial<Record<SectionId, number>>>;
  /** The floating toolbar: shown or not, and where the user pinned it (px of the canvas stage; null: it follows the selection). */
  floatingBar: FloatingBarLayout;
};

export type FloatingBarLayout = { readonly visible: boolean; readonly pin: { readonly x: number; readonly y: number } | null };

const DEFAULTS: LayoutData = {
  main: ["capas", "propiedades"],
  secondary: ["color", "paletas", "transparencia", "efectos", "alinear", "volumen", "variables", "historial"],
  mainWidth: MAIN_PANEL_WIDTH,
  secondaryWidth: SECONDARY_EXPANDED_WIDTH,
  secondaryExpanded: false,
  toolbarExpanded: true,
  hidden: [],
  collapsed: [],
  sectionHeights: {},
  floatingBar: { visible: true, pin: null },
};

/**
 * Clamps a dock column width to its safe min/max bounds while keeping workspace room for the canvas
 * and any sibling column when `windowWidth` is finite.
 */
export function clampColumnWidth(
  column: PanelColumn,
  px: number,
  windowWidth = Infinity,
  otherColumnWidth = 0,
): number {
  const min = column === "main" ? MIN_MAIN_PANEL_WIDTH : MIN_SECONDARY_PANEL_WIDTH;
  const maxCap = column === "main" ? MAX_MAIN_PANEL_WIDTH : MAX_SECONDARY_PANEL_WIDTH;
  const fallback = column === "main" ? MAIN_PANEL_WIDTH : SECONDARY_EXPANDED_WIDTH;
  if (!Number.isFinite(px)) return fallback;
  const budget = Number.isFinite(windowWidth)
    ? Math.min(Math.floor(windowWidth - otherColumnWidth - MIN_WORKSPACE_RESERVE), Math.floor(windowWidth * 0.55))
    : maxCap;
  const max = Math.max(min, Math.min(maxCap, budget));
  return Math.round(Math.min(max, Math.max(min, px)));
}

const isSection = (v: unknown): v is SectionId => (SECTION_IDS as readonly unknown[]).includes(v);

/** The known section ids of `raw`, each once, in its order; `fallback` when `raw` is not a list. */
function sections(raw: unknown, fallback: readonly SectionId[]): SectionId[] {
  if (!Array.isArray(raw)) return [...fallback];
  return [...new Set(raw.filter(isSection))];
}

const clampHeight = (n: number): number => Math.min(MAX_SECTION_HEIGHT, Math.max(MIN_SECTION_HEIGHT, Math.round(n)));

function sanitizeHeights(raw: unknown): Partial<Record<SectionId, number>> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const out: Partial<Record<SectionId, number>> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (isSection(k) && typeof v === "number" && Number.isFinite(v) && v > 0) {
      out[k] = clampHeight(v);
    }
  }
  return out;
}

function sameHeights(
  a: Readonly<Partial<Record<SectionId, number>>>,
  b: Readonly<Partial<Record<SectionId, number>>>,
): boolean {
  for (const id of SECTION_IDS) {
    if (a[id] !== b[id]) return false;
  }
  return true;
}

function sanitizeFloatingBar(raw: unknown): FloatingBarLayout {
  if (typeof raw !== "object" || raw === null) return DEFAULTS.floatingBar;
  const { visible, pin } = raw as Record<string, unknown>;
  const p = typeof pin === "object" && pin !== null ? (pin as Record<string, unknown>) : {};
  return {
    visible: typeof visible === "boolean" ? visible : DEFAULTS.floatingBar.visible,
    pin: Number.isFinite(p.x) && Number.isFinite(p.y) ? { x: p.x as number, y: p.y as number } : null,
  };
}

const sameFloatingBar = (a: FloatingBarLayout, b: FloatingBarLayout): boolean =>
  a.visible === b.visible && a.pin?.x === b.pin?.x && a.pin?.y === b.pin?.y;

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
    mainWidth: typeof raw.mainWidth === "number" ? clampColumnWidth("main", raw.mainWidth) : DEFAULTS.mainWidth,
    secondaryWidth:
      typeof raw.secondaryWidth === "number" ? clampColumnWidth("secondary", raw.secondaryWidth) : DEFAULTS.secondaryWidth,
    secondaryExpanded: typeof raw.secondaryExpanded === "boolean" ? raw.secondaryExpanded : DEFAULTS.secondaryExpanded,
    toolbarExpanded: typeof raw.toolbarExpanded === "boolean" ? raw.toolbarExpanded : DEFAULTS.toolbarExpanded,
    hidden: sections(raw.hidden, DEFAULTS.hidden),
    collapsed: sections(raw.collapsed, DEFAULTS.collapsed),
    sectionHeights: sanitizeHeights(raw.sectionHeights),
    floatingBar: sanitizeFloatingBar(raw.floatingBar),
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

  toggleToolbarExpanded(): void {
    this.update({ toolbarExpanded: !this.snap.toolbarExpanded });
  }

  setToolbarExpanded(expanded: boolean): void {
    this.update({ toolbarExpanded: expanded });
  }

  /** Resizes a dock column within its safe bounds and window budget. */
  setColumnWidth(column: PanelColumn, px: number, windowWidth = Infinity, otherColumnWidth = 0): void {
    const next = clampColumnWidth(column, px, windowWidth, otherColumnWidth);
    if (column === "main") this.update({ mainWidth: next });
    else this.update({ secondaryWidth: next });
  }

  /** Restores a dock column to its default width. */
  resetColumnWidth(column: PanelColumn): void {
    if (column === "main") this.update({ mainWidth: DEFAULTS.mainWidth });
    else this.update({ secondaryWidth: DEFAULTS.secondaryWidth });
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

  /** Sets (or clears with `null`) the user-chosen vertical height of `id` in pixels. */
  setSectionHeight(id: SectionId, height: number | null): void {
    this.setSectionHeights({ [id]: height });
  }

  /** Batch-updates vertical heights for one or more sections (`null` clears back to auto sizing). */
  setSectionHeights(patch: Partial<Record<SectionId, number | null>>): void {
    const next: Partial<Record<SectionId, number>> = { ...this.snap.sectionHeights };
    for (const [k, v] of Object.entries(patch) as [SectionId, number | null | undefined][]) {
      if (v === undefined) continue;
      if (v === null) delete next[k];
      else if (Number.isFinite(v)) next[k] = clampHeight(v);
    }
    if (sameHeights(next, this.snap.sectionHeights)) return;
    this.update({ sectionHeights: next });
  }

  toggleFloatingBar(): void {
    this.update({ floatingBar: { ...this.snap.floatingBar, visible: !this.snap.floatingBar.visible } });
  }

  /** Pins the floating toolbar at `pin`, or lets it follow the selection again (null). */
  setFloatingBarPin(pin: { x: number; y: number } | null): void {
    this.update({ floatingBar: { ...this.snap.floatingBar, pin } });
  }

  /** Restores the default two-column Illustrator layout (Capas + Propiedades in main, Alinear + Variables in compact secondary). */
  resetSections(): void {
    this.update({
      main: DEFAULTS.main,
      secondary: DEFAULTS.secondary,
      mainWidth: DEFAULTS.mainWidth,
      secondaryWidth: DEFAULTS.secondaryWidth,
      secondaryExpanded: DEFAULTS.secondaryExpanded,
      toolbarExpanded: DEFAULTS.toolbarExpanded,
      hidden: DEFAULTS.hidden,
      collapsed: DEFAULTS.collapsed,
      sectionHeights: DEFAULTS.sectionHeights,
      floatingBar: DEFAULTS.floatingBar,
    });
  }

  private update(patch: Partial<LayoutData>): void {
    const next = { ...this.snap, ...patch };
    const same =
      sameList(next.main, this.snap.main) &&
      sameList(next.secondary, this.snap.secondary) &&
      next.mainWidth === this.snap.mainWidth &&
      next.secondaryWidth === this.snap.secondaryWidth &&
      next.secondaryExpanded === this.snap.secondaryExpanded &&
      next.toolbarExpanded === this.snap.toolbarExpanded &&
      sameList(next.hidden, this.snap.hidden) &&
      sameList(next.collapsed, this.snap.collapsed) &&
      sameHeights(next.sectionHeights, this.snap.sectionHeights) &&
      sameFloatingBar(next.floatingBar, this.snap.floatingBar);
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
