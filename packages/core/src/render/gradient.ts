import { convertColor, rgb, toCssColor, type Color, type ColorMode } from "../color";
import type { Box } from "../geometry/bounds";
import type { Gradient, GradientStop, LinearGradient, RadialGradient } from "../model/types";

/** Returns stops sorted by offset ascending (non-mutating). */
export function sortedStops(stops: readonly GradientStop[]): GradientStop[] {
  return [...stops].sort((a, b) => a.offset - b.offset);
}

/** Default 2-stop linear gradient (left → right) in `mode`, optionally seeded from `baseColor`. */
export function defaultLinearGradient(mode: ColorMode = "rgb", baseColor?: Color | null): LinearGradient {
  const c0 = baseColor ? convertColor(baseColor, mode) : convertColor(rgb(59, 130, 246), mode);
  const c1 = convertColor(rgb(15, 23, 42), mode);
  return {
    type: "linear",
    angle: 0,
    stops: [
      { offset: 0, color: c0 },
      { offset: 1, color: c1 },
    ],
  };
}

/** Default 2-stop radial gradient (centered) in `mode`, optionally seeded from `baseColor`. */
export function defaultRadialGradient(mode: ColorMode = "rgb", baseColor?: Color | null): RadialGradient {
  const c0 = baseColor ? convertColor(baseColor, mode) : convertColor(rgb(255, 255, 255), mode);
  const c1 = convertColor(rgb(59, 130, 246), mode);
  return {
    type: "radial",
    cx: 0.5,
    cy: 0.5,
    r: 0.5,
    stops: [
      { offset: 0, color: c0 },
      { offset: 1, color: c1 },
    ],
  };
}

/** Converts all stop colors inside `gradient` to `mode`. */
export function convertGradientColorMode(gradient: Gradient, mode: ColorMode): Gradient {
  const stops = gradient.stops.map((s) => ({
    offset: s.offset,
    color: convertColor(s.color, mode),
  }));
  return gradient.type === "linear"
    ? { type: "linear", angle: gradient.angle, stops }
    : { type: "radial", cx: gradient.cx, cy: gradient.cy, r: gradient.r, stops };
}

/**
 * Computes start `(x0, y0)` and end `(x1, y1)` points in local coordinates of `box` for a linear
 * gradient with `angleDeg` (0° = left→right, 90° = top→bottom, 180° = right→left, 270° = bottom→top).
 */
export function linearGradientCoords(
  angleDeg: number,
  box: Box,
): { x0: number; y0: number; x1: number; y1: number } {
  const w = Math.max(box.width, 1e-6);
  const h = Math.max(box.height, 1e-6);
  const cx = box.x + w * 0.5;
  const cy = box.y + h * 0.5;
  const rad = (angleDeg * Math.PI) / 180;
  const dx = Math.cos(rad);
  const dy = Math.sin(rad);
  // Half-extent along the gradient direction inside the bounding box
  const halfLen = 0.5 * (Math.abs(dx) * w + Math.abs(dy) * h);
  return {
    x0: cx - dx * halfLen,
    y0: cy - dy * halfLen,
    x1: cx + dx * halfLen,
    y1: cy + dy * halfLen,
  };
}

/** Computes `(x, y, radius)` in local coordinates of `box` for a radial gradient. */
export function radialGradientCoords(
  grad: RadialGradient,
  box: Box,
): { cx: number; cy: number; r: number } {
  const w = Math.max(box.width, 1e-6);
  const h = Math.max(box.height, 1e-6);
  return {
    cx: box.x + grad.cx * w,
    cy: box.y + grad.cy * h,
    r: grad.r * Math.max(w, h),
  };
}

/** Normalized 0..1 objectBoundingBox coordinates for SVG `<linearGradient>`. */
export function linearGradientSvgCoords(angleDeg: number): { x1: number; y1: number; x2: number; y2: number } {
  const rad = (angleDeg * Math.PI) / 180;
  const dx = Math.cos(rad);
  const dy = Math.sin(rad);
  const half = 0.5 / Math.max(Math.abs(dx), Math.abs(dy), 1e-6);
  // Clamp onto unit square boundary for clean SVG representation
  return {
    x1: 0.5 - dx * half,
    y1: 0.5 - dy * half,
    x2: 0.5 + dx * half,
    y2: 0.5 + dy * half,
  };
}

/** Renders `gradient` as a CSS `linear-gradient(...)` or `radial-gradient(...)` string for UI swatches. */
export function gradientToCss(gradient: Gradient): string {
  const stops = sortedStops(gradient.stops)
    .map((s) => `${toCssColor(s.color)} ${Math.round(s.offset * 1000) / 10}%`)
    .join(", ");
  if (gradient.type === "linear") {
    // CSS linear-gradient 0deg is bottom→top; our 0deg is left→right (= CSS 90deg).
    const cssDeg = Math.round((gradient.angle + 90) * 10) / 10;
    return `linear-gradient(${cssDeg}deg, ${stops})`;
  }
  const cx = Math.round(gradient.cx * 1000) / 10;
  const cy = Math.round(gradient.cy * 1000) / 10;
  return `radial-gradient(circle at ${cx}% ${cy}%, ${stops})`;
}
