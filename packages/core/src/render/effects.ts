import { cmykToRgb, convertColor, rgb, type Color, type ColorMode } from "../color";
import type {
  BlurEffect,
  ColorAdjustEffect,
  DropShadowEffect,
  EffectPreset,
  EffectPresetLibrary,
  NodeEffects,
  OuterGlowEffect,
  OutlineEffect,
  SceneNode,
} from "../model/types";

const INF = 1e20;

/** Default sticker-style contour border effect in the document's color mode. */
export function defaultOutlineEffect(mode: ColorMode = "rgb"): OutlineEffect {
  return {
    enabled: true,
    width: 1.5,
    color: convertColor(rgb(0, 0, 0), mode),
    distance: 1.5,
    fill: convertColor(rgb(255, 255, 255), mode),
  };
}

export function defaultBlurEffect(): BlurEffect {
  return { enabled: true, radius: 2 };
}

export function defaultDropShadowEffect(mode: ColorMode = "rgb"): DropShadowEffect {
  return {
    enabled: true,
    offsetX: 2,
    offsetY: 2,
    blur: 3,
    color: convertColor({ space: "rgb", r: 0, g: 0, b: 0, a: 0.45 }, mode),
  };
}

export function defaultOuterGlowEffect(mode: ColorMode = "rgb"): OuterGlowEffect {
  return {
    enabled: true,
    blur: 4,
    spread: 0.5,
    color: convertColor({ space: "rgb", r: 255, g: 255, b: 255, a: 0.85 }, mode),
  };
}

export function defaultColorAdjustEffect(): ColorAdjustEffect {
  return { enabled: true, brightness: 0, contrast: 0, saturation: 0, grayscale: 0 };
}

/** Strips undefined keys from `effects`, returning null when no effect entries remain. */
export function cleanEffects(effects: NodeEffects | null | undefined): NodeEffects | null {
  if (!effects) return null;
  const out: NodeEffects = {};
  if (effects.outline !== undefined) out.outline = effects.outline;
  if (effects.blur !== undefined) out.blur = effects.blur;
  if (effects.dropShadow !== undefined) out.dropShadow = effects.dropShadow;
  if (effects.outerGlow !== undefined) out.outerGlow = effects.outerGlow;
  if (effects.colorAdjust !== undefined) out.colorAdjust = effects.colorAdjust;
  return Object.keys(out).length > 0 ? out : null;
}

/** Converts all colors inside `effects` to `mode` (preserving alpha and structure). */
export function convertEffectsColorMode(effects: NodeEffects, mode: ColorMode): NodeEffects {
  const out: NodeEffects = {};
  if (effects.outline !== undefined) {
    out.outline = {
      ...effects.outline,
      color: convertColor(effects.outline.color, mode),
      fill: effects.outline.fill ? convertColor(effects.outline.fill, mode) : null,
    };
  }
  if (effects.blur !== undefined) {
    out.blur = { ...effects.blur };
  }
  if (effects.dropShadow !== undefined) {
    out.dropShadow = {
      ...effects.dropShadow,
      color: convertColor(effects.dropShadow.color, mode),
    };
  }
  if (effects.outerGlow !== undefined) {
    out.outerGlow = {
      ...effects.outerGlow,
      color: convertColor(effects.outerGlow.color, mode),
    };
  }
  if (effects.colorAdjust !== undefined) {
    out.colorAdjust = { ...effects.colorAdjust };
  }
  return out;
}

/** Concise human-readable summary of the active effects inside a preset. */
export function effectPresetSummary(effects: NodeEffects): string {
  const parts: string[] = [];
  if (isOutlineActive(effects.outline)) {
    const o = effects.outline;
    parts.push(o.distance > 0 ? `Borde ${o.width.toFixed(1)}+${o.distance.toFixed(1)} mm` : `Borde ${o.width.toFixed(1)} mm`);
  }
  if (isBlurActive(effects.blur)) {
    parts.push(`Desenfoque ${effects.blur.radius.toFixed(1)} mm`);
  }
  if (isDropShadowActive(effects.dropShadow)) {
    parts.push("Sombra");
  }
  if (isOuterGlowActive(effects.outerGlow)) {
    parts.push("Resplandor");
  }
  if (isColorAdjustActive(effects.colorAdjust)) {
    parts.push("Color");
  }
  return parts.length > 0 ? parts.join(" · ") : "Sin efectos activos";
}

function stableLibraryJson(lib: EffectPresetLibrary): string {
  const sortedPresets = [...lib.presets].sort((a, b) => a.id.localeCompare(b.id));
  const delEntries = Object.entries(lib.deleted ?? {}).sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify({
    version: 1,
    presets: sortedPresets,
    deleted: Object.fromEntries(delEntries),
  });
}

/**
 * Last-write-wins merge of two effect preset libraries (`local` and `remote`), honoring
 * deletion tombstones so edits and deletes reconcile cleanly across offline/multi-PC devices.
 */
export function mergeEffectPresetLibraries(
  local: EffectPresetLibrary,
  remote: EffectPresetLibrary,
): { merged: EffectPresetLibrary; changedLocal: boolean; changedRemote: boolean } {
  const localById = new Map<string, EffectPreset>(local.presets.map((p) => [p.id, p]));
  const remoteById = new Map<string, EffectPreset>(remote.presets.map((p) => [p.id, p]));
  const localDel = local.deleted ?? {};
  const remoteDel = remote.deleted ?? {};

  const ids = new Set<string>([
    ...localById.keys(),
    ...remoteById.keys(),
    ...Object.keys(localDel),
    ...Object.keys(remoteDel),
  ]);

  const mergedPresets: EffectPreset[] = [];
  const mergedDeleted: Record<string, number> = {};

  for (const id of ids) {
    const lp = localById.get(id);
    const rp = remoteById.get(id);
    const ld = localDel[id];
    const rd = remoteDel[id];
    const maxDel = Math.max(ld ?? -1, rd ?? -1);

    let winner: EffectPreset | undefined;
    if (lp && rp) {
      winner = rp.updatedAt > lp.updatedAt ? rp : lp;
    } else {
      winner = lp ?? rp;
    }

    if (winner && winner.updatedAt >= maxDel) {
      mergedPresets.push(winner);
    } else if (maxDel >= 0) {
      mergedDeleted[id] = maxDel;
    }
  }

  mergedPresets.sort((a, b) => b.updatedAt - a.updatedAt || a.name.localeCompare(b.name, "es"));
  const merged: EffectPresetLibrary =
    Object.keys(mergedDeleted).length > 0
      ? { version: 1, presets: mergedPresets, deleted: mergedDeleted }
      : { version: 1, presets: mergedPresets };

  const mergedKey = stableLibraryJson(merged);
  return {
    merged,
    changedLocal: stableLibraryJson(local) !== mergedKey,
    changedRemote: stableLibraryJson(remote) !== mergedKey,
  };
}

export function isOutlineActive(e: OutlineEffect | undefined): e is OutlineEffect {
  if (!e || !e.enabled) return false;
  const hasBorder = e.width > 0 && e.color.a > 0;
  const hasFill = e.fill !== null && e.fill.a > 0;
  return hasBorder || hasFill;
}

export function isBlurActive(e: BlurEffect | undefined): e is BlurEffect {
  return !!e && e.enabled && e.radius > 0;
}

export function isDropShadowActive(e: DropShadowEffect | undefined): e is DropShadowEffect {
  return !!e && e.enabled && e.color.a > 0;
}

export function isOuterGlowActive(e: OuterGlowEffect | undefined): e is OuterGlowEffect {
  return !!e && e.enabled && e.color.a > 0 && (e.blur > 0 || e.spread > 0);
}

export function isColorAdjustActive(e: ColorAdjustEffect | undefined): e is ColorAdjustEffect {
  return (
    !!e &&
    e.enabled &&
    (e.brightness !== 0 || e.contrast !== 0 || e.saturation !== 0 || e.grayscale > 0)
  );
}

/** Whether `node` itself has any active visual effect that changes how it renders. */
export function hasActiveEffects(node: Pick<SceneNode, "effects">): boolean {
  const fx = node.effects;
  if (!fx) return false;
  return (
    isOutlineActive(fx.outline) ||
    isBlurActive(fx.blur) ||
    isDropShadowActive(fx.dropShadow) ||
    isOuterGlowActive(fx.outerGlow) ||
    isColorAdjustActive(fx.colorAdjust)
  );
}

/** Extra margin in mm needed around `node`'s own bounds so none of its active effects clip. */
export function nodeEffectMarginMm(node: Pick<SceneNode, "effects">): number {
  const fx = node.effects;
  if (!fx) return 0;
  let margin = 0;
  if (isOutlineActive(fx.outline)) {
    margin += fx.outline.distance + fx.outline.width + 0.5;
  }
  if (isBlurActive(fx.blur)) {
    margin += fx.blur.radius * 3;
  }
  let halo = 0;
  if (isOuterGlowActive(fx.outerGlow)) {
    halo = Math.max(halo, fx.outerGlow.spread + fx.outerGlow.blur * 3);
  }
  if (isDropShadowActive(fx.dropShadow)) {
    const shift = Math.max(Math.abs(fx.dropShadow.offsetX), Math.abs(fx.dropShadow.offsetY));
    halo = Math.max(halo, shift + fx.dropShadow.blur * 3);
  }
  return margin + halo;
}

/** Maximum effect margin (mm) of `node` and any visible descendants (for crop regions). */
export function maxEffectMarginMm(node: SceneNode): number {
  let max = nodeEffectMarginMm(node);
  if (node.type === "group") {
    const kids = node.clip ? node.children.slice(1) : node.children;
    for (const c of kids) {
      if (c.visible) max = Math.max(max, maxEffectMarginMm(c));
    }
  }
  return max;
}

/** Builds a CSS/Canvas2D `filter` string for color adjustments and/or Gaussian blur (px). */
export function buildCssFilterString(colorAdjust?: ColorAdjustEffect, blurPx = 0): string {
  const parts: string[] = [];
  if (isColorAdjustActive(colorAdjust)) {
    if (colorAdjust.brightness !== 0) {
      parts.push(`brightness(${Math.max(0, 1 + colorAdjust.brightness / 100).toFixed(3)})`);
    }
    if (colorAdjust.contrast !== 0) {
      parts.push(`contrast(${Math.max(0, 1 + colorAdjust.contrast / 100).toFixed(3)})`);
    }
    if (colorAdjust.saturation !== 0) {
      parts.push(`saturate(${Math.max(0, 1 + colorAdjust.saturation / 100).toFixed(3)})`);
    }
    if (colorAdjust.grayscale > 0) {
      parts.push(`grayscale(${Math.min(1, colorAdjust.grayscale / 100).toFixed(3)})`);
    }
  }
  if (blurPx > 0) {
    parts.push(`blur(${blurPx.toFixed(2)}px)`);
  }
  return parts.length > 0 ? parts.join(" ") : "none";
}

// ---------- Exact 2D Euclidean Distance Transform (Felzenszwalb & Huttenlocher) ----------

/** 1D squared Euclidean distance transform in O(n). Writes result into `out`. */
function edt1d(
  f: Float32Array,
  n: number,
  v: Int32Array,
  z: Float32Array,
  out: Float32Array,
): void {
  let k = 0;
  v[0] = 0;
  z[0] = -INF;
  z[1] = INF;
  for (let q = 1; q < n; q++) {
    const fq = f[q]!;
    if (fq >= INF) continue;
    let s = ((fq + q * q) - (f[v[k]!]! + v[k]! * v[k]!)) / (2 * q - 2 * v[k]!);
    while (k > 0 && s <= z[k]!) {
      k--;
      s = ((fq + q * q) - (f[v[k]!]! + v[k]! * v[k]!)) / (2 * q - 2 * v[k]!);
    }
    // If v[0] itself was INF, replace it directly rather than advancing.
    if (k === 0 && f[v[0]!]! >= INF) {
      v[0] = q;
      z[0] = -INF;
      z[1] = INF;
    } else {
      k++;
      v[k] = q;
      z[k] = s;
      z[k + 1] = INF;
    }
  }
  if (f[v[0]!]! >= INF) {
    out.fill(INF, 0, n);
    return;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1]! < q) k++;
    const d = q - v[k]!;
    out[q] = d * d + f[v[k]!]!;
  }
}

/**
 * Exact 2D squared Euclidean distance transform from pixels where `isForeground(i)` is true.
 * Returns a `Float32Array` of length `width * height` containing squared pixel distances (0 on foreground).
 */
export function computeSquaredDistanceField(
  mask: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  opts: { stride?: number; offset?: number; threshold?: number; invert?: boolean } = {},
): Float32Array {
  const stride = opts.stride ?? 1;
  const offset = opts.offset ?? 0;
  const threshold = opts.threshold ?? 128;
  const invert = opts.invert ?? false;
  const size = width * height;
  const grid = new Float32Array(size);

  let anyFg = false;
  for (let i = 0; i < size; i++) {
    const val = mask[i * stride + offset]!;
    const fg = invert ? val < threshold : val >= threshold;
    if (fg) {
      grid[i] = 0;
      anyFg = true;
    } else {
      grid[i] = INF;
    }
  }
  if (!anyFg) return grid;

  const maxDim = Math.max(width, height);
  const f = new Float32Array(maxDim);
  const out = new Float32Array(maxDim);
  const v = new Int32Array(maxDim);
  const z = new Float32Array(maxDim + 1);

  // Horizontal pass (rows)
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) f[x] = grid[row + x]!;
    edt1d(f, width, v, z, out);
    for (let x = 0; x < width; x++) grid[row + x] = out[x]!;
  }

  // Vertical pass (columns)
  for (let x = 0; x < width; x++) {
    for (let y = 0; y < height; y++) f[y] = grid[y * width + x]!;
    edt1d(f, height, v, z, out);
    for (let y = 0; y < height; y++) grid[y * width + x] = out[y]!;
  }

  return grid;
}

/**
 * Exact signed Euclidean distance field (in pixels):
 * positive outside the foreground silhouette, negative inside, 0 at the boundary.
 */
export function computeSignedDistanceField(
  mask: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  opts: { stride?: number; offset?: number; threshold?: number } = {},
): Float32Array {
  const outsideSq = computeSquaredDistanceField(mask, width, height, { ...opts, invert: false });
  const insideSq = computeSquaredDistanceField(mask, width, height, { ...opts, invert: true });
  const out = new Float32Array(width * height);
  for (let i = 0; i < out.length; i++) {
    const dOut = outsideSq[i]! >= INF ? INF : Math.sqrt(outsideSq[i]!);
    const dIn = insideSq[i]! >= INF ? INF : Math.sqrt(insideSq[i]!);
    out[i] = dOut > 0 ? dOut - 0.5 : -(dIn - 0.5);
  }
  return out;
}

function colorToRgba(c: Color): [number, number, number, number] {
  const r = c.space === "cmyk" ? cmykToRgb(c) : c;
  return [r.r, r.g, r.b, r.a];
}

function clamp01(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

export type ContourPaintOptions = {
  /** Gap distance from silhouette edge to inner edge of the border, in pixels. */
  distancePx: number;
  /** Border stroke width, in pixels. */
  widthPx: number;
  /** Border color. */
  color: Color;
  /** Interior gap/backing fill color (null = transparent gap). */
  fill: Color | null;
};

/**
 * Renders a smooth anti-aliased contour border + optional interior fill into an RGBA buffer
 * from a precomputed squared distance field `distSq`.
 *
 * Uses partition-of-unity subpixel weighting so there is zero translucent seam where
 * the interior fill meets the outer border ring.
 */
export function paintContourBuffer(
  distSq: Float32Array,
  width: number,
  height: number,
  opts: ContourPaintOptions,
  target?: Uint8ClampedArray,
): Uint8ClampedArray {
  const size = width * height;
  const out = target ?? new Uint8ClampedArray(size * 4);
  if (target) out.fill(0);

  const distPx = Math.max(0, opts.distancePx);
  const widthPx = Math.max(0, opts.widthPx);
  const outerPx = distPx + widthPx;
  const maxCheckSq = (outerPx + 1.5) * (outerPx + 1.5);

  const [bR, bG, bB, bA] = colorToRgba(opts.color);
  const hasBorder = widthPx > 0 && bA > 0;
  const hasFill = opts.fill !== null && opts.fill.a > 0;
  if (!hasBorder && !hasFill) return out;
  const [fR, fG, fB, fA] = hasFill ? colorToRgba(opts.fill!) : [0, 0, 0, 0];

  for (let i = 0; i < size; i++) {
    const d2 = distSq[i]!;
    if (d2 > maxCheckSq) continue;
    const d = d2 <= 0 ? 0 : Math.sqrt(d2);

    const outerCov = clamp01(outerPx + 0.5 - d);
    if (outerCov <= 0) continue;

    const innerCov = clamp01(distPx + 0.5 - d);
    const ringCov = hasBorder ? Math.max(0, outerCov - innerCov) : 0;

    const wFill = hasFill ? innerCov * fA : 0;
    const wBorder = hasBorder ? ringCov * bA : 0;
    const outA = wFill + wBorder;
    if (outA <= 0) continue;

    const inv = 1 / outA;
    const p = i * 4;
    out[p] = Math.round((fR * wFill + bR * wBorder) * inv);
    out[p + 1] = Math.round((fG * wFill + bG * wBorder) * inv);
    out[p + 2] = Math.round((fB * wFill + bB * wBorder) * inv);
    out[p + 3] = Math.round(clamp01(outA) * 255);
  }
  return out;
}

/**
 * Renders a solid tinted silhouette expanded by `spreadPx` pixels (for outer glow spread).
 */
export function paintExpandedSilhouette(
  distSq: Float32Array,
  width: number,
  height: number,
  spreadPx: number,
  color: Color,
  target?: Uint8ClampedArray,
): Uint8ClampedArray {
  const size = width * height;
  const out = target ?? new Uint8ClampedArray(size * 4);
  if (target) out.fill(0);
  const [r, g, b, a] = colorToRgba(color);
  if (a <= 0) return out;

  const rad = Math.max(0, spreadPx);
  const maxCheckSq = (rad + 1.5) * (rad + 1.5);
  for (let i = 0; i < size; i++) {
    const d2 = distSq[i]!;
    if (d2 > maxCheckSq) continue;
    const d = d2 <= 0 ? 0 : Math.sqrt(d2);
    const cov = clamp01(rad + 0.5 - d);
    if (cov <= 0) continue;
    const p = i * 4;
    out[p] = r;
    out[p + 1] = g;
    out[p + 2] = b;
    out[p + 3] = Math.round(cov * a * 255);
  }
  return out;
}
