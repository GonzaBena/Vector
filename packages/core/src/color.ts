export type RgbColor = { space: "rgb"; r: number; g: number; b: number; a: number };
export type CmykColor = { space: "cmyk"; c: number; m: number; y: number; k: number; a: number };
export type Color = RgbColor | CmykColor;
export type ColorMode = "rgb" | "cmyk";

export function rgb(r: number, g: number, b: number, a = 1): RgbColor {
  return { space: "rgb", r, g, b, a };
}

export function cmyk(c: number, m: number, y: number, k: number, a = 1): CmykColor {
  return { space: "cmyk", c, m, y, k, a };
}

// Round to 1 decimal; `+ 0` normalizes -0 to 0.
const round1 = (n: number): number => Math.round(n * 10) / 10 + 0;

export function rgbToCmyk(color: RgbColor): CmykColor {
  const r = color.r / 255;
  const g = color.g / 255;
  const b = color.b / 255;
  const k = 1 - Math.max(r, g, b);
  if (k >= 1) return cmyk(0, 0, 0, 100, color.a);
  const d = 1 - k;
  return cmyk(
    round1(((1 - r - k) / d) * 100),
    round1(((1 - g - k) / d) * 100),
    round1(((1 - b - k) / d) * 100),
    round1(k * 100),
    color.a,
  );
}

export function cmykToRgb(color: CmykColor): RgbColor {
  const f = 1 - color.k / 100;
  const ch = (v: number): number => Math.round(255 * (1 - v / 100) * f) + 0;
  return rgb(ch(color.c), ch(color.m), ch(color.y), color.a);
}

export function convertColor(color: Color, mode: ColorMode): Color {
  if (color.space === mode) return color;
  return color.space === "rgb" ? rgbToCmyk(color) : cmykToRgb(color);
}

export function toCssColor(color: Color): string {
  const c = color.space === "rgb" ? color : cmykToRgb(color);
  return `rgba(${c.r},${c.g},${c.b},${c.a})`;
}
