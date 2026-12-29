import { convertColor, type Color, type RgbColor, type SceneNode, type VectorDocument } from "@vector/core";
import { formatHex } from "./fields";

export const SWATCHES_KEY = "vector.swatches.v1";

export type SavedSwatch = {
  id: string;
  hex: string;
  name?: string;
};

export type BuiltinPalette = {
  id: string;
  label: string;
  colors: readonly string[];
};

export const BUILTIN_PALETTES: readonly BuiltinPalette[] = [
  {
    id: "basicos",
    label: "Básicos",
    colors: [
      "#000000", "#333333", "#666666", "#999999", "#cccccc", "#ffffff",
      "#e53935", "#fb8c00", "#fdd835", "#43a047", "#1e88e5", "#8e24aa",
      "#b71c1c", "#e65100", "#f9a825", "#1b5e20", "#0d47a1", "#4a148c",
      "#ff8a80", "#ffd180", "#ffff8d", "#b9f6ca", "#80d8ff", "#ea80fc",
    ],
  },
  {
    id: "vibrantes",
    label: "Vibrantes",
    colors: [
      "#ff1744", "#ff4081", "#d500f9", "#651fff", "#3d5afe", "#2979ff",
      "#00b0ff", "#00e5ff", "#1de9b6", "#00e676", "#76ff03", "#c6ff00",
      "#ffea00", "#ffc400", "#ff9100", "#ff3d00", "#ff6d00", "#f50057",
    ],
  },
  {
    id: "pasteles",
    label: "Pasteles",
    colors: [
      "#ffd6e0", "#ffef9f", "#c1fba4", "#7bf1a8", "#90f1ef", "#a0c4ff",
      "#bdb2ff", "#ffc6ff", "#fde2e4", "#fad2e1", "#e2ece9", "#bee1e6",
      "#f0efeb", "#dfe7fd", "#cddafd", "#ffe5d9", "#ffcad4", "#f4acb7",
    ],
  },
  {
    id: "tierra",
    label: "Tierra y Packaging",
    colors: [
      "#2b2118", "#4a3728", "#6f4e37", "#a67b5b", "#c8a97e", "#e6ccb2",
      "#f5ebe0", "#d5bdaf", "#3d405b", "#81b29a", "#e07a5f", "#f2cc8f",
      "#582f0e", "#7f4f24", "#936639", "#a68a64", "#b6ad90", "#656d4a",
    ],
  },
  {
    id: "grises",
    label: "Escala de grises",
    colors: [
      "#000000", "#141414", "#262626", "#383838", "#4d4d4d", "#636363",
      "#787878", "#8c8c8c", "#a3a3a3", "#b8b8b8", "#cccccc", "#e0e0e0",
      "#ededed", "#f5f5f5", "#fafafa", "#ffffff",
    ],
  },
];

export type Hsl = { h: number; s: number; l: number };
export type Rgb255 = { r: number; g: number; b: number };

export function rgbToHsl({ r, g, b }: Rgb255): Hsl {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (d > 0) {
    s = d / (1 - Math.abs(2 * l - 1));
    if (max === rn) h = ((gn - bn) / d) % 6;
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h = (h * 60 + 360) % 360;
  }
  return { h: Math.round(h), s: Math.round(s * 100), l: Math.round(l * 100) };
}

export function hslToRgb({ h, s, l }: Hsl): Rgb255 {
  const hn = ((h % 360) + 360) % 360;
  const sn = Math.max(0, Math.min(100, s)) / 100;
  const ln = Math.max(0, Math.min(100, l)) / 100;
  const c = (1 - Math.abs(2 * ln - 1)) * sn;
  const x = c * (1 - Math.abs(((hn / 60) % 2) - 1));
  const m = ln - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;
  if (hn < 60) [r, g, b] = [c, x, 0];
  else if (hn < 120) [r, g, b] = [x, c, 0];
  else if (hn < 180) [r, g, b] = [0, c, x];
  else if (hn < 240) [r, g, b] = [0, x, c];
  else if (hn < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return {
    r: Math.round((r + m) * 255),
    g: Math.round((g + m) * 255),
    b: Math.round((b + m) * 255),
  };
}

/** Extracts unique hex colors currently used in fills, strokes, and gradient stops across the document. */
export function extractDocumentColors(doc: VectorDocument | null): string[] {
  if (!doc) return [];
  const seen = new Set<string>();
  const add = (c: Color | null | undefined) => {
    if (!c) return;
    const rgb = convertColor(c, "rgb") as RgbColor;
    seen.add(formatHex(rgb).toLowerCase());
  };
  const walk = (nodes: readonly SceneNode[]) => {
    for (const n of nodes) {
      if ("style" in n) {
        add(n.style.fill);
        if (n.style.fillGradient) {
          for (const stop of n.style.fillGradient.stops) add(stop.color);
        }
        add(n.style.stroke?.color);
      }
      if (n.type === "group") walk(n.children);
    }
  };
  for (const layer of doc.layers) walk(layer.children);
  return [...seen];
}

function getStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function loadSwatches(store: Storage | null): SavedSwatch[] {
  try {
    const raw = store?.getItem(SWATCHES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is SavedSwatch =>
        typeof item === "object" &&
        item !== null &&
        typeof (item as SavedSwatch).id === "string" &&
        typeof (item as SavedSwatch).hex === "string" &&
        /^#[0-9a-f]{6}$/i.test((item as SavedSwatch).hex),
    );
  } catch {
    return [];
  }
}

/** Persistent user swatch library (`localStorage`). */
export class SwatchesStore {
  private snap: readonly SavedSwatch[];
  private readonly listeners = new Set<() => void>();

  constructor(private readonly store: Storage | null = getStorage()) {
    this.snap = loadSwatches(this.store);
  }

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };

  getSnapshot = (): readonly SavedSwatch[] => this.snap;

  add(hex: string, name?: string): SavedSwatch {
    const clean = hex.toLowerCase();
    const existing = this.snap.find((s) => s.hex.toLowerCase() === clean);
    if (existing) return existing;
    const swatch: SavedSwatch = {
      id: `sw_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      hex: clean,
      ...(name ? { name } : {}),
    };
    this.commit([...this.snap, swatch]);
    return swatch;
  }

  remove(id: string): void {
    const next = this.snap.filter((s) => s.id !== id);
    if (next.length !== this.snap.length) this.commit(next);
  }

  private commit(next: readonly SavedSwatch[]): void {
    this.snap = next;
    try {
      this.store?.setItem(SWATCHES_KEY, JSON.stringify(next));
    } catch {
      // ignore quota/private mode errors
    }
    for (const fn of [...this.listeners]) fn();
  }
}

export const sharedSwatches = new SwatchesStore();
