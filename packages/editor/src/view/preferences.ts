export const PREFS_KEY = "vector.prefs.v1";

export type PreferencesData = {
  /** Arrow-key nudge distance in mm (default 0.5). */
  nudgeMm: number;
  /** Shift+Arrow nudge distance in mm (default 5). */
  nudgeShiftMm: number;
  /** Grid spacing in mm (default 5). */
  gridMm: number;
  /** Draw a darker major grid line every N cells (default 2 -> every 10 mm at 5 mm grid). */
  gridMajorEvery: number;
};

export const DEFAULT_PREFS: PreferencesData = {
  nudgeMm: 0.5,
  nudgeShiftMm: 5,
  gridMm: 5,
  gridMajorEvery: 2,
};

function clampNum(v: unknown, fallback: number, min: number, max: number, integer = false): number {
  if (typeof v !== "number" || !Number.isFinite(v)) return fallback;
  const n = integer ? Math.round(v) : v;
  if (n < min || n > max) return fallback;
  return n;
}

function sanitize(raw: Partial<Record<keyof PreferencesData, unknown>>, base: PreferencesData): PreferencesData {
  return {
    nudgeMm: clampNum(raw.nudgeMm, base.nudgeMm, 0.01, 100),
    nudgeShiftMm: clampNum(raw.nudgeShiftMm, base.nudgeShiftMm, 0.01, 500),
    gridMm: clampNum(raw.gridMm, base.gridMm, 0.5, 100),
    gridMajorEvery: clampNum(raw.gridMajorEvery, base.gridMajorEvery, 2, 20, true),
  };
}

function storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function loadPrefs(store: Storage | null): PreferencesData {
  try {
    const raw = store?.getItem(PREFS_KEY);
    if (!raw) return DEFAULT_PREFS;
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return DEFAULT_PREFS;
    return sanitize(parsed as Partial<Record<keyof PreferencesData, unknown>>, DEFAULT_PREFS);
  } catch {
    return DEFAULT_PREFS;
  }
}

/**
 * User preferences persisted in `localStorage` (`vector.prefs.v1`). Follows the
 * `subscribe`/`getSnapshot` pattern so React and canvas helpers react immediately.
 */
export class Preferences {
  private snap: PreferencesData;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly store: Storage | null = storage()) {
    this.snap = loadPrefs(this.store);
  }

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };

  getSnapshot = (): PreferencesData => this.snap;

  set(patch: Partial<PreferencesData>): void {
    const next = sanitize(patch, this.snap);
    if (
      next.nudgeMm === this.snap.nudgeMm &&
      next.nudgeShiftMm === this.snap.nudgeShiftMm &&
      next.gridMm === this.snap.gridMm &&
      next.gridMajorEvery === this.snap.gridMajorEvery
    ) {
      return;
    }
    this.snap = next;
    try {
      this.store?.setItem(PREFS_KEY, JSON.stringify(next));
    } catch {
      // storage full or disabled
    }
    for (const fn of [...this.listeners]) fn();
  }

  reset(): void {
    this.set(DEFAULT_PREFS);
  }
}
