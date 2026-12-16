export const LAYOUT_KEY = "vector.layout.v1";

export const DEFAULT_PANEL_WIDTH = 300;
export const MIN_PANEL_WIDTH = 200;
export const MAX_PANEL_WIDTH = 480;

export type LayoutData = {
  /** The side panel's width in px. */
  width: number;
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
    if (!raw) return { width: DEFAULT_PANEL_WIDTH };
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return { width: DEFAULT_PANEL_WIDTH };
    const { width } = parsed as { width?: unknown };
    // The window may be smaller than when it was saved: `App` clamps again to the current one.
    return { width: typeof width === "number" ? clampWidth(width, Infinity) : DEFAULT_PANEL_WIDTH };
  } catch {
    return { width: DEFAULT_PANEL_WIDTH };
  }
}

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

  private update(next: LayoutData): void {
    if (next.width === this.snap.width) return;
    this.snap = next;
    try {
      this.store?.setItem(LAYOUT_KEY, JSON.stringify(next));
    } catch {
      // storage full or disabled
    }
    for (const fn of [...this.listeners]) fn();
  }
}
