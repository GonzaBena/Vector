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
