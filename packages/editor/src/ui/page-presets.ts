export type PagePreset = { id: string; label: string; width: number; height: number };

export const PAGE_PRESETS: readonly PagePreset[] = [
  { id: "a4-l", label: "A4 horizontal (297 × 210)", width: 297, height: 210 },
  { id: "a4-p", label: "A4 vertical (210 × 297)", width: 210, height: 297 },
  { id: "a3-l", label: "A3 horizontal (420 × 297)", width: 420, height: 297 },
  { id: "a3-p", label: "A3 vertical (297 × 420)", width: 297, height: 420 },
  { id: "a5-p", label: "A5 (148 × 210)", width: 148, height: 210 },
  { id: "letter-p", label: "Carta (215,9 × 279,4)", width: 215.9, height: 279.4 },
  { id: "sq-200", label: "Cuadrado (200 × 200)", width: 200, height: 200 },
];

const TOL = 0.1;

/** Returns the preset id matching `page` (within 0.1 mm), or `"custom"`. */
export function matchingPresetId(page: { width: number; height: number }): string {
  const hit = PAGE_PRESETS.find((p) => Math.abs(p.width - page.width) <= TOL && Math.abs(p.height - page.height) <= TOL);
  return hit ? hit.id : "custom";
}

// ---------- New-document dialog catalog ----------

export type NewDocCategory = "print" | "pack" | "screen";
/** `px`: the size in pixels for screen formats (stored in mm at 96 ppi). */
export type NewDocPreset = PagePreset & { category: NewDocCategory; px?: readonly [number, number] };

const PX_MM = 25.4 / 96;
const screen = (id: string, label: string, w: number, h: number): NewDocPreset => ({
  id,
  label: `${label} (${w} × ${h} px)`,
  width: Math.round(w * PX_MM * 1000) / 1000,
  height: Math.round(h * PX_MM * 1000) / 1000,
  category: "screen",
  px: [w, h],
});

/** Short name of a preset (the label without its trailing "(w × h)"). */
export const presetName = (p: PagePreset): string => p.label.split(" (")[0]!;

/** Formats offered by the New document dialog, grouped by category tab. */
export const NEW_DOC_PRESETS: readonly NewDocPreset[] = [
  ...PAGE_PRESETS.filter((p) => p.id !== "sq-200").map((p) => ({ ...p, category: "print" as const })),
  { id: "a6-p", label: "A6 (105 × 148)", width: 105, height: 148, category: "print" },
  { id: "legal-p", label: "Oficio (215,9 × 355,6)", width: 215.9, height: 355.6, category: "print" },
  { id: "tabloid-p", label: "Tabloide (279,4 × 431,8)", width: 279.4, height: 431.8, category: "print" },
  { id: "card-l", label: "Tarjeta personal (90 × 50)", width: 90, height: 50, category: "print" },
  { id: "postcard-l", label: "Postal (148 × 100)", width: 148, height: 100, category: "print" },
  { id: "sq-200", label: "Cuadrado (200 × 200)", width: 200, height: 200, category: "print" },
  { id: "round-50", label: "Etiqueta cuadrada (50 × 50)", width: 50, height: 50, category: "pack" },
  { id: "label-l", label: "Etiqueta (100 × 50)", width: 100, height: 50, category: "pack" },
  { id: "sticker-l", label: "Sticker (80 × 60)", width: 80, height: 60, category: "pack" },
  { id: "hang-p", label: "Cartón colgante (100 × 150)", width: 100, height: 150, category: "pack" },
  screen("hd-1080", "Full HD", 1920, 1080),
  screen("hd-720", "HD", 1280, 720),
  screen("sq-1080", "Post cuadrado", 1080, 1080),
  screen("story-1080", "Story vertical", 1080, 1920),
  screen("og-1200", "Imagen para compartir", 1200, 630),
];

/** Formats shown in "Recientes" until the user has created a document with one. */
export const DEFAULT_RECENT_PRESETS: readonly string[] = ["a4-l", "a4-p", "a3-l", "a5-p", "letter-p", "sq-200"];

const RECENT_PRESETS_KEY = "vector.recentPresets";
const MAX_RECENT_PRESETS = 8;

export function readRecentPresets(storage: Pick<Storage, "getItem"> | null = safeStorage()): string[] {
  try {
    const v: unknown = JSON.parse(storage?.getItem(RECENT_PRESETS_KEY) ?? "[]");
    if (!Array.isArray(v)) return [];
    return v.filter((id): id is string => typeof id === "string" && NEW_DOC_PRESETS.some((p) => p.id === id)).slice(0, MAX_RECENT_PRESETS);
  } catch {
    return [];
  }
}

/** Remembers `id` as the most recently used format. Never throws (storage may be missing or full). */
export function rememberPreset(id: string, storage: Pick<Storage, "getItem" | "setItem"> | null = safeStorage()): void {
  try {
    const next = [id, ...readRecentPresets(storage).filter((x) => x !== id)].slice(0, MAX_RECENT_PRESETS);
    storage?.setItem(RECENT_PRESETS_KEY, JSON.stringify(next));
  } catch {
    // not remembered
  }
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** The catalog preset whose size is `page` (within 0.1 mm),; `undefined` if custom. */
export function findNewDocPreset(page: { width: number; height: number }): NewDocPreset | undefined {
  return NEW_DOC_PRESETS.find((p) => Math.abs(p.width - page.width) <= TOL && Math.abs(p.height - page.height) <= TOL);
}
