import { cmykToRgb, toCssColor, type Color } from "../color";
import { subpathsBounds, type Box } from "../geometry/bounds";
import { applyToPoint, fromTransform, type Matrix } from "../geometry/matrix";
import { nodeToSubpaths, transformSubpaths, type Subpath } from "../geometry/shapes";
import type { BlendMode, GroupNode, Layer, SceneNode, Stroke, Style, VectorDocument } from "../model/types";
import type { FontLibrary } from "../text/fonts";
import type { TextLayout } from "../text/layout";
import { resolveDocument, resolveDocumentCached } from "../variables/resolve";
import { assertTextLaidOut, ExportError, isDashed, MITER_LIMIT } from "../export/svg";
import type { Render2DContext } from "./context";
import { hasActiveEffects, isBlurActive, isDropShadowActive, isOuterGlowActive, isOutlineActive, nodeEffectMarginMm, paintContourBuffer, paintExpandedSilhouette, buildCssFilterString, computeSquaredDistanceField } from "./effects";
import { linearGradientCoords, radialGradientCoords, sortedStops } from "./gradient";
import { isBlended, needsIsolation } from "./isolation";

const canvasBlendOp = (bm: BlendMode | undefined): string => (isBlended(bm) ? bm : "source-over");

/** An offscreen surface with the target's pixel size, for drawing a node as one piece. */
export type RenderLayer = {
  ctx: Render2DContext;
  /** What the target's drawImage takes to draw this surface. */
  image: unknown;
  /** Pixel size (the target's). */
  width: number;
  height: number;
  /** Erases every pixel to transparent, whatever the context's transform. */
  clear(): void;
};

export type RenderOptions = {
  fonts: FontLibrary;
  /** Decoded image handles (whatever the target's drawImage accepts), keyed by asset id. */
  images: Map<string, unknown>;
  /** Rasterized reference pages, keyed by `${assetId}#${page}`. */
  references?: Map<string, unknown>;
  /** Draw reference nodes (raster if available, else a dashed placeholder). Default false. */
  includeReferences?: boolean;
  /** Page background painted before everything else. */
  background?: Color | null;
  /** Where the background goes, in canvas mm (default: the page, the first artboard). */
  backgroundBox?: { x: number; y: number; width: number; height: number };
  /** Fallback font library used when a text's family is missing (only when `allowMissingFonts` is true). */
  fallbackFont?: FontLibrary;
  /** When true, missing fonts do not throw: fallbackFont or a dashed frame placeholder is drawn. Default false. */
  allowMissingFonts?: boolean;
  /** Reuse the resolution of an unchanged `doc` between renders (see resolveDocumentCached). Default false. */
  reuseResolved?: boolean;
  /**
   * Makes an offscreen layer the size of the target. With it, a node's or group's opacity applies
   * to the node rendered as a whole, as in SVG/PDF; without it, the opacity is multiplied into each
   * paint, so a stroke shows darker where it overlaps its fill and overlapping children of a
   * group show through each other. Called at most once per nesting depth per render; the layers
   * are reused for every node at that depth.
   */
  layer?: () => RenderLayer;
  /**
   * Makes a sized offscreen layer (pixel width × height) for rendering live node effects (outline,
   * blur, drop shadow, outer glow, color adjustments). Without it, pixel effects are skipped and
   * simple CSS filters fall back directly on the target context when available.
   */
  scratchLayer?: (width: number, height: number) => RenderLayer;
  /** Max pixel side for a node's effect scratch buffer (default 1024 for interactive speed; set 4096 for export). */
  maxEffectPx?: number;
};

/** Placeholder stroke for reference nodes (same look as the SVG/PDF exporters). */
const REFERENCE_STROKE: Stroke = {
  color: { space: "rgb", r: 128, g: 128, b: 128, a: 1 },
  width: 0.25,
  cap: "butt",
  join: "miter",
  dash: [2, 2],
};

type Ctx = {
  g: Render2DContext;
  opts: RenderOptions;
  layouts: Map<string, TextLayout>;
  /** save()s currently open on `g`, so a throw can unwind them. */
  depth: number;
  /** Layers made so far, one per nesting depth (shared by every Ctx of one render). */
  layers: RenderLayer[];
  /** Nesting depth of `g`: 0 for the target, n inside n isolated nodes. */
  level: number;
};

function save(ctx: Ctx): void {
  ctx.g.save();
  ctx.depth++;
}

function restore(ctx: Ctx): void {
  ctx.g.restore();
  ctx.depth--;
}

/** Opaque CSS color; the color's alpha goes through globalAlpha instead. */
function opaqueCss(c: Color): string {
  const rgb = c.space === "cmyk" ? cmykToRgb(c) : c;
  return toCssColor({ ...rgb, a: 1 });
}

const hasSegments = (outline: Subpath[]): boolean => outline.some((s) => s.length > 0);

function tracePath(outline: Subpath[], g: Render2DContext): void {
  g.beginPath();
  for (const sub of outline) {
    for (const seg of sub) {
      switch (seg.type) {
        case "M":
          g.moveTo(seg.x, seg.y);
          break;
        case "L":
          g.lineTo(seg.x, seg.y);
          break;
        case "C":
          g.bezierCurveTo(seg.x1, seg.y1, seg.x2, seg.y2, seg.x, seg.y);
          break;
        case "Z":
          g.closePath();
          break;
      }
    }
  }
}

const applyMatrix = (m: Matrix, g: Render2DContext): void => g.transform(...m);

/** The stroke that would be drawn: a width-0 stroke is not drawn. */
const drawnStroke = (style: Style): Stroke | null => (style.stroke && style.stroke.width > 0 ? style.stroke : null);

/** Paints an outline in the current (node-local) space: fill then stroke, nonzero winding. */
function paintOutline(outline: Subpath[], style: Style, opacity: number, g: Render2DContext): void {
  const fillGrad = style.fillGradient ?? null;
  const fillColor = style.fill;
  const strokeStyle = drawnStroke(style);
  tracePath(outline, g);
  if (fillGrad) {
    const stops = sortedStops(fillGrad.stops);
    const box = subpathsBounds(outline);
    let painted: unknown = null;
    if (box) {
      if (fillGrad.type === "linear" && typeof g.createLinearGradient === "function") {
        const { x0, y0, x1, y1 } = linearGradientCoords(fillGrad.angle, box);
        const cg = g.createLinearGradient(x0, y0, x1, y1);
        for (const s of stops) cg.addColorStop(s.offset, toCssColor(s.color));
        painted = cg;
      } else if (fillGrad.type === "radial" && typeof g.createRadialGradient === "function") {
        const { cx, cy, r } = radialGradientCoords(fillGrad, box);
        const cg = g.createRadialGradient(cx, cy, 0, cx, cy, Math.max(r, 1e-6));
        for (const s of stops) cg.addColorStop(s.offset, toCssColor(s.color));
        painted = cg;
      }
    }
    if (painted !== null) {
      g.globalAlpha = opacity;
      g.fillStyle = painted;
      g.fill("nonzero");
    } else if (stops[0]) {
      g.globalAlpha = opacity * stops[0].color.a;
      g.fillStyle = opaqueCss(stops[0].color);
      g.fill("nonzero");
    }
  } else if (fillColor) {
    g.globalAlpha = opacity * fillColor.a;
    g.fillStyle = opaqueCss(fillColor);
    g.fill("nonzero");
  }
  if (strokeStyle) {
    g.globalAlpha = opacity * strokeStyle.color.a;
    g.strokeStyle = opaqueCss(strokeStyle.color);
    g.lineWidth = strokeStyle.width;
    g.lineCap = strokeStyle.cap; // butt | round | square map 1:1 to canvas
    g.lineJoin = strokeStyle.join; // miter | round | bevel map 1:1 to canvas
    g.miterLimit = strokeStyle.miterLimit ?? MITER_LIMIT;
    g.setLineDash(isDashed(strokeStyle.dash) ? [...strokeStyle.dash] : []);
    if (g.lineDashOffset !== undefined) g.lineDashOffset = strokeStyle.dashOffset ?? 0;
    g.stroke();
  }
}

/** Local-coordinate outline of a node, or null when it has none (group, unlaid text). */
function outlineOf(node: SceneNode, ctx: Ctx): Subpath[] | null {
  if (node.type === "group") return null;
  if (node.type === "text") return ctx.layouts.get(node.id)?.outline ?? null;
  return nodeToSubpaths(node);
}

function drawHandle(
  handle: unknown,
  node: SceneNode & { width: number; height: number },
  opacity: number,
  ctx: Ctx,
): void {
  const g = ctx.g;
  save(ctx);
  applyMatrix(fromTransform(node.transform), g);
  g.globalAlpha = opacity;
  g.drawImage(handle, 0, 0, node.width, node.height);
  restore(ctx);
}

/** LRU cache of squared Euclidean distance fields for live contour/glow dragging at 60 FPS. */
const EDT_CACHE_LIMIT = 24;
const edtCache = new Map<string, Float32Array>();

function alphaFingerprint(rgba: Uint8ClampedArray, width: number, height: number): string {
  // Fast FNV-1a hash sampling up to 512 points across the alpha channel + dimensions.
  let h = 2166136261;
  const total = width * height;
  const step = Math.max(1, Math.floor(total / 512));
  for (let i = 0; i < total; i += step) {
    h ^= rgba[i * 4 + 3]!;
    h = Math.imul(h, 16777619);
  }
  return `${width}x${height}:${(h >>> 0).toString(16)}`;
}

function cachedDistField(
  cachePrefix: string,
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): Float32Array {
  const key = `${cachePrefix}:${alphaFingerprint(rgba, width, height)}`;
  const hit = edtCache.get(key);
  if (hit) {
    edtCache.delete(key);
    edtCache.set(key, hit);
    return hit;
  }
  const dist = computeSquaredDistanceField(rgba, width, height, { stride: 4, offset: 3, threshold: 128 });
  if (edtCache.size >= EDT_CACHE_LIMIT) {
    const oldest = edtCache.keys().next().value;
    if (oldest !== undefined) edtCache.delete(oldest);
  }
  edtCache.set(key, dist);
  return dist;
}

function unionBox(a: Box | null, b: Box | null): Box | null {
  if (!a) return b;
  if (!b) return a;
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y };
}

function transformBox(box: Box, m: Matrix): Box {
  const pts = [
    { x: box.x, y: box.y },
    { x: box.x + box.width, y: box.y },
    { x: box.x + box.width, y: box.y + box.height },
    { x: box.x, y: box.y + box.height },
  ].map((p) => applyToPoint(m, p));
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

function expandBox(box: Box, pad: number): Box {
  return { x: box.x - pad, y: box.y - pad, width: box.width + pad * 2, height: box.height + pad * 2 };
}

/** Axis-aligned bounds of `node` in its parent's coordinate space (including stroke and descendant effects). */
function nodeBoundsInParent(node: SceneNode, ctx: Ctx, includeOwnEffects: boolean): Box | null {
  const m = fromTransform(node.transform);
  let box: Box | null = null;
  if (node.type === "group") {
    if (node.clip && node.children.length > 0) {
      const maskBox = nodeBoundsInParent(node.children[0]!, ctx, false);
      box = maskBox ? transformBox(maskBox, m) : null;
    } else {
      let inner: Box | null = null;
      for (const c of node.children) {
        if (!c.visible) continue;
        inner = unionBox(inner, nodeBoundsInParent(c, ctx, true));
      }
      box = inner ? transformBox(inner, m) : null;
    }
  } else if (node.type === "text") {
    if (node.mode === "box") {
      box = transformBox({ x: 0, y: 0, width: node.width, height: node.height }, m);
    } else {
      const outline = ctx.layouts.get(node.id)?.outline;
      if (outline && hasSegments(outline)) {
        box = subpathsBounds(transformSubpaths(outline, m));
      }
    }
  } else {
    const outline = nodeToSubpaths(node);
    box = subpathsBounds(transformSubpaths(outline, m));
  }
  if (!box) return null;
  const stroke = drawnStroke(node.style);
  if (stroke) {
    const maxScale = Math.max(Math.abs(node.transform.scaleX), Math.abs(node.transform.scaleY), 1);
    box = expandBox(box, (stroke.width / 2) * maxScale);
  }
  if (includeOwnEffects) {
    const fxPad = nodeEffectMarginMm(node);
    if (fxPad > 0) box = expandBox(box, fxPad);
  }
  return box;
}

/** Tints `srcRgba` by replacing RGB with `color` and scaling alpha by `color.a`. */
function tintAlphaBuffer(srcRgba: Uint8ClampedArray, color: Color, target: Uint8ClampedArray): void {
  const rgb = color.space === "cmyk" ? cmykToRgb(color) : color;
  const r = rgb.r;
  const g = rgb.g;
  const b = rgb.b;
  const a = rgb.a;
  for (let i = 0; i < srcRgba.length; i += 4) {
    const sa = srcRgba[i + 3]!;
    if (sa === 0) {
      target[i] = 0;
      target[i + 1] = 0;
      target[i + 2] = 0;
      target[i + 3] = 0;
    } else {
      target[i] = r;
      target[i + 1] = g;
      target[i + 2] = b;
      target[i + 3] = Math.round(sa * a);
    }
  }
}

function putRgba(layer: RenderLayer, rgba: Uint8ClampedArray): boolean {
  const g = layer.ctx;
  if (!g.createImageData || !g.putImageData) return false;
  const img = g.createImageData(layer.width, layer.height);
  img.data.set(rgba);
  g.putImageData(img, 0, 0);
  return true;
}

/**
 * Renders a node that has active live `effects` into tight offscreen scratch buffers, applying:
 * 1. Base node artwork (with colorAdjust CSS filter)
 * 2. Contour border (outline: interior fill + outer border ring behind base artwork)
 * 3. Gaussian blur (blur)
 * 4. Outer glow (outerGlow) & Drop shadow (dropShadow) behind the content
 * 5. Composite onto `ctx.g` at `own` opacity, respecting active clips and transforms.
 */
function renderWithEffects(node: SceneNode, ctx: Ctx, own: number): void {
  if (own <= 0) return;
  const fx = node.effects;
  const makeScratch = ctx.opts.scratchLayer;
  if (!fx || !makeScratch) {
    // Graceful fallback when no scratchLayer factory is supplied: apply CSS filter if possible.
    const g = ctx.g;
    const t = g.getTransform();
    const scale = Math.max(Math.hypot(t.a, t.b), Math.hypot(t.c, t.d), 0.001);
    const blurPx = isBlurActive(fx?.blur) ? fx.blur.radius * scale : 0;
    const filterStr = buildCssFilterString(fx?.colorAdjust, blurPx);
    if (filterStr !== "none" && "filter" in g) {
      save(ctx);
      g.filter = filterStr;
      drawNode(node, ctx, own);
      restore(ctx);
      return;
    }
    drawNode(node, ctx, own);
    return;
  }

  const rawBox = nodeBoundsInParent(node, ctx, false);
  if (!rawBox || rawBox.width <= 0 || rawBox.height <= 0) return;

  // Quantize the effect padding up to a 4 mm step so dragging outline/glow sliders keeps
  // the exact same scratch buffer geometry and hits the EDT cache on every frame.
  const exactMargin = nodeEffectMarginMm(node);
  const padMm = exactMargin > 0 ? Math.max(exactMargin, Math.ceil(exactMargin / 4) * 4) : 1;
  const bbox = expandBox(rawBox, padMm);

  const t = ctx.g.getTransform();
  const targetScale = Math.max(Math.hypot(t.a, t.b), Math.hypot(t.c, t.d), 0.01);
  const maxPx = ctx.opts.maxEffectPx ?? 1024;
  const desiredW = Math.max(1, Math.ceil(bbox.width * targetScale));
  const desiredH = Math.max(1, Math.ceil(bbox.height * targetScale));
  const clampRatio = Math.max(desiredW, desiredH) > maxPx ? maxPx / Math.max(desiredW, desiredH) : 1;
  const bufScale = targetScale * clampRatio;
  const bufW = Math.max(1, Math.ceil(bbox.width * bufScale));
  const bufH = Math.max(1, Math.ceil(bbox.height * bufScale));

  const baseLayer = makeScratch(bufW, bufH);
  baseLayer.clear();
  const inner: Ctx = { ...ctx, g: baseLayer.ctx, depth: 0, level: ctx.level + 1 };
  const colorFilter = buildCssFilterString(fx.colorAdjust, 0);
  try {
    save(inner);
    baseLayer.ctx.setTransform(bufScale, 0, 0, bufScale, -bbox.x * bufScale, -bbox.y * bufScale);
    if (colorFilter !== "none") baseLayer.ctx.filter = colorFilter;
    drawNode(node, inner, 1);
  } finally {
    baseLayer.ctx.filter = "none";
    while (inner.depth > 0) restore(inner);
  }

  let contentLayer: RenderLayer = baseLayer;
  let cachedBaseData: Uint8ClampedArray | null = null;
  let cachedBaseDist: Float32Array | null = null;

  const getBaseData = (): Uint8ClampedArray | null => {
    if (cachedBaseData) return cachedBaseData;
    const img = baseLayer.ctx.getImageData?.(0, 0, bufW, bufH);
    cachedBaseData = img ? img.data : null;
    return cachedBaseData;
  };

  // 1. Contour border (outline)
  if (isOutlineActive(fx.outline)) {
    const rgba = getBaseData();
    if (rgba) {
      const cacheKeyPrefix = `${node.id}:${node.type === "image" ? node.asset : node.type}`;
      cachedBaseDist = cachedDistField(cacheKeyPrefix, rgba, bufW, bufH);
      const contourLayer = makeScratch(bufW, bufH);
      contourLayer.clear();
      const buf = paintContourBuffer(cachedBaseDist, bufW, bufH, {
        distancePx: fx.outline.distance * bufScale,
        widthPx: fx.outline.width * bufScale,
        color: fx.outline.color,
        fill: fx.outline.fill,
      });
      if (putRgba(contourLayer, buf)) {
        contourLayer.ctx.save();
        contourLayer.ctx.setTransform(1, 0, 0, 1, 0, 0);
        contourLayer.ctx.globalAlpha = 1;
        contourLayer.ctx.drawImage(baseLayer.image, 0, 0, bufW, bufH);
        contourLayer.ctx.restore();
        contentLayer = contourLayer;
      }
    }
  }

  // 2. Gaussian blur
  if (isBlurActive(fx.blur)) {
    const blurPx = fx.blur.radius * bufScale;
    const blurLayer = makeScratch(bufW, bufH);
    blurLayer.clear();
    blurLayer.ctx.save();
    blurLayer.ctx.setTransform(1, 0, 0, 1, 0, 0);
    blurLayer.ctx.globalAlpha = 1;
    blurLayer.ctx.filter = `blur(${blurPx.toFixed(2)}px)`;
    blurLayer.ctx.drawImage(contentLayer.image, 0, 0, bufW, bufH);
    blurLayer.ctx.filter = "none";
    blurLayer.ctx.restore();
    contentLayer = blurLayer;
  }

  // 3. Drop shadow & Outer glow (drawn behind contentLayer)
  const hasShadow = isDropShadowActive(fx.dropShadow);
  const hasGlow = isOuterGlowActive(fx.outerGlow);
  if (hasShadow || hasGlow) {
    const contentImg = contentLayer === baseLayer ? getBaseData() : (contentLayer.ctx.getImageData?.(0, 0, bufW, bufH)?.data ?? null);
    if (contentImg) {
      const finalLayer = makeScratch(bufW, bufH);
      finalLayer.clear();
      finalLayer.ctx.save();
      finalLayer.ctx.setTransform(1, 0, 0, 1, 0, 0);
      finalLayer.ctx.globalAlpha = 1;

      if (hasShadow) {
        const s = fx.dropShadow!;
        const shadowMask = makeScratch(bufW, bufH);
        shadowMask.clear();
        const tinted = new Uint8ClampedArray(bufW * bufH * 4);
        tintAlphaBuffer(contentImg, s.color, tinted);
        if (putRgba(shadowMask, tinted)) {
          const sBlurPx = s.blur * bufScale;
          finalLayer.ctx.filter = sBlurPx > 0 ? `blur(${sBlurPx.toFixed(2)}px)` : "none";
          finalLayer.ctx.drawImage(shadowMask.image, s.offsetX * bufScale, s.offsetY * bufScale, bufW, bufH);
          finalLayer.ctx.filter = "none";
        }
      }

      if (hasGlow) {
        const gl = fx.outerGlow!;
        const glowMask = makeScratch(bufW, bufH);
        glowMask.clear();
        let ok = false;
        if (gl.spread > 0) {
          const dist =
            contentLayer === baseLayer && cachedBaseDist
              ? cachedBaseDist
              : cachedDistField(`${node.id}:glow`, contentImg, bufW, bufH);
          const expanded = paintExpandedSilhouette(dist, bufW, bufH, gl.spread * bufScale, gl.color);
          ok = putRgba(glowMask, expanded);
        } else {
          const tinted = new Uint8ClampedArray(bufW * bufH * 4);
          tintAlphaBuffer(contentImg, gl.color, tinted);
          ok = putRgba(glowMask, tinted);
        }
        if (ok) {
          const gBlurPx = gl.blur * bufScale;
          finalLayer.ctx.filter = gBlurPx > 0 ? `blur(${gBlurPx.toFixed(2)}px)` : "none";
          finalLayer.ctx.drawImage(glowMask.image, 0, 0, bufW, bufH);
          finalLayer.ctx.filter = "none";
        }
      }

      finalLayer.ctx.drawImage(contentLayer.image, 0, 0, bufW, bufH);
      finalLayer.ctx.restore();
      contentLayer = finalLayer;
    }
  }

  // Composite onto target canvas in parent-local mm space (respecting clips, transforms & blendMode).
  const g = ctx.g;
  save(ctx);
  if (isBlended(node.blendMode)) g.globalCompositeOperation = canvasBlendOp(node.blendMode);
  g.globalAlpha = own;
  g.drawImage(contentLayer.image, bbox.x, bbox.y, bbox.width, bbox.height);
  restore(ctx);
}

/** `opacity` is the product of the ancestor opacities not already applied by an isolated ancestor. */
function renderNode(node: SceneNode, ctx: Ctx, opacity: number): void {
  if (!node.visible) return;
  if (node.type === "reference" && !ctx.opts.includeReferences) return;
  const own = opacity * node.opacity;
  if (hasActiveEffects(node)) {
    renderWithEffects(node, ctx, own);
    return;
  }
  if (ctx.opts.layer && needsIsolation(node, ctx.opts.includeReferences ?? false)) {
    isolate(node, ctx, own);
  } else if (isBlended(node.blendMode)) {
    save(ctx);
    ctx.g.globalCompositeOperation = canvasBlendOp(node.blendMode);
    drawNode(node, ctx, own);
    restore(ctx);
  } else {
    drawNode(node, ctx, own);
  }
}

/**
 * Draws the node opaque (color alphas only) into the layer of the next depth, then that layer onto
 * `ctx.g` at `own` (and with `node.blendMode`), 1:1 in pixels. The target's clip still applies.
 */
function isolate(node: SceneNode, ctx: Ctx, own: number): void {
  if (own <= 0) return;
  const layer = (ctx.layers[ctx.level] ??= ctx.opts.layer!());
  // A 0-sized target shows nothing, and drawImage of a 0-sized surface throws InvalidStateError.
  if (layer.width === 0 || layer.height === 0) return;
  layer.clear();
  const t = ctx.g.getTransform();
  const inner: Ctx = { ...ctx, g: layer.ctx, depth: 0, level: ctx.level + 1 };
  try {
    save(inner);
    layer.ctx.globalCompositeOperation = "source-over";
    layer.ctx.setTransform(t.a, t.b, t.c, t.d, t.e, t.f);
    drawNode(node, inner, 1);
  } finally {
    while (inner.depth > 0) restore(inner);
  }
  const g = ctx.g;
  save(ctx);
  g.setTransform(1, 0, 0, 1, 0, 0);
  if (isBlended(node.blendMode)) g.globalCompositeOperation = canvasBlendOp(node.blendMode);
  g.globalAlpha = own;
  g.drawImage(layer.image, 0, 0, layer.width, layer.height);
  restore(ctx);
}

/** Draws a blended document layer into an isolated offscreen surface and composites it onto `ctx.g`. */
function isolateLayer(docLayer: Layer, ctx: Ctx): void {
  const offscreen = (ctx.layers[ctx.level] ??= ctx.opts.layer!());
  if (offscreen.width === 0 || offscreen.height === 0) return;
  offscreen.clear();
  const t = ctx.g.getTransform();
  const inner: Ctx = { ...ctx, g: offscreen.ctx, depth: 0, level: ctx.level + 1 };
  try {
    save(inner);
    offscreen.ctx.globalCompositeOperation = "source-over";
    offscreen.ctx.setTransform(t.a, t.b, t.c, t.d, t.e, t.f);
    for (const n of docLayer.children) renderNode(n, inner, 1);
  } finally {
    while (inner.depth > 0) restore(inner);
  }
  const g = ctx.g;
  save(ctx);
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalCompositeOperation = canvasBlendOp(docLayer.blendMode);
  g.globalAlpha = 1;
  g.drawImage(offscreen.image, 0, 0, offscreen.width, offscreen.height);
  restore(ctx);
}

/** Draws a visible node with `own` as its whole opacity. */
function drawNode(node: SceneNode, ctx: Ctx, own: number): void {
  if (node.type === "group") return renderGroup(node, ctx, own);
  const g = ctx.g;
  if (node.type === "image") {
    const handle = ctx.opts.images.get(node.asset);
    if (handle === undefined) throw new ExportError("MISSING_ASSET", `no image for asset "${node.asset}"`);
    if (node.width === 0 || node.height === 0) return;
    drawHandle(handle, node, own, ctx);
    return;
  }
  if (node.type === "reference") {
    const raster = ctx.opts.references?.get(`${node.asset}#${node.page}`);
    if (raster !== undefined) {
      if (node.width !== 0 && node.height !== 0) drawHandle(raster, node, own, ctx);
      return;
    }
  }
  if (node.type === "text" && ctx.opts.allowMissingFonts && !ctx.layouts.has(node.id) && node.content.trim() !== "") {
    const box = nodeToSubpaths({
      ...node,
      type: "rect",
      radius: [0, 0, 0, 0],
    });
    save(ctx);
    applyMatrix(fromTransform(node.transform), g);
    paintOutline(box, { fill: null, stroke: REFERENCE_STROKE }, own, g);
    restore(ctx);
    return;
  }
  const outline = node.type === "reference" ? nodeToSubpaths(node) : outlineOf(node, ctx);
  if (!outline || !hasSegments(outline)) return;
  const style: Style = node.type === "reference" ? { fill: null, stroke: REFERENCE_STROKE } : node.style;
  if (!style.fill && !style.fillGradient && !drawnStroke(style)) return;
  save(ctx);
  applyMatrix(fromTransform(node.transform), g);
  if (node.type === "text" && node.mode === "box") {
    g.beginPath();
    g.moveTo(0, 0);
    g.lineTo(node.width, 0);
    g.lineTo(node.width, node.height);
    g.lineTo(0, node.height);
    g.closePath();
    g.clip();
  }
  paintOutline(outline, style, own, g);
  restore(ctx);
}

/** `own`: the group's opacity times the ancestors' (see renderNode). */
function renderGroup(grp: GroupNode, ctx: Ctx, own: number): void {
  const g = ctx.g;
  save(ctx);
  applyMatrix(fromTransform(grp.transform), g);
  let kids = grp.children;
  if (grp.clip && kids.length > 0) {
    const mask = kids[0]!;
    kids = kids.slice(1);
    const outline = outlineOf(mask, ctx);
    if (outline) {
      // Clip in the group's space: bake the mask's own matrix into the path.
      const local = transformSubpaths(outline, fromTransform(mask.transform));
      if (hasSegments(local)) tracePath(local, g);
      else {
        // Empty mask clips everything, as in SVG/PDF.
        g.beginPath();
        g.moveTo(0, 0);
        g.closePath();
      }
      g.clip();
    }
  }
  for (const k of kids) renderNode(k, ctx, own);
  restore(ctx);
}

/**
 * Throws MISSING_ASSET for any image the traversal would reach without a handle. Same visibility
 * rules as renderNode/renderGroup (a clip mask is never drawn, so its asset is not needed).
 */
function checkImages(nodes: readonly SceneNode[], images: Map<string, unknown>): void {
  for (const n of nodes) {
    if (!n.visible) continue;
    if (n.type === "group") checkImages(n.clip ? n.children.slice(1) : n.children, images);
    else if (n.type === "image" && images.get(n.asset) === undefined)
      throw new ExportError("MISSING_ASSET", `no image for asset "${n.asset}"`);
  }
}

/**
 * Draws the resolved document onto a 2D canvas context, in mm: the caller sets the px/mm scale
 * (and any offset) with `ctx.transform` beforehand. Same traversal as exportSvg/exportPdf; text
 * is filled as outlines. Leaves the context state as it found it (every change is inside
 * save/restore, unwound even if drawing throws).
 *
 * The caller must pass a context in default state for everything the renderer does not set:
 * `lineDashOffset`, `globalCompositeOperation`, shadows, `filter` and image smoothing are not
 * reset here.
 *
 * Opacity of a node or group applies to it as a whole (a transparency group, as in SVG/PDF) only
 * when `opts.layer` is given; see RenderOptions.layer.
 *
 * Throws ExportError before touching the context: MISSING_ASSET when a visible image has no
 * handle in `opts.images`, MISSING_FONT for printable text whose font can't be matched.
 */
export function renderToContext(ctx: Render2DContext, doc: VectorDocument, opts: RenderOptions): void {
  const { doc: resolved, layouts } = (opts.reuseResolved ? resolveDocumentCached : resolveDocument)(
    doc,
    opts.fonts,
    opts.allowMissingFonts && opts.fallbackFont ? { fallbackFont: opts.fallbackFont } : undefined,
  );
  if (!opts.allowMissingFonts) assertTextLaidOut(resolved, layouts);
  for (const layer of resolved.layers) if (layer.visible) checkImages(layer.children, opts.images);
  const c: Ctx = { g: ctx, opts, layouts, depth: 0, layers: [], level: 0 };
  try {
    const bg = opts.background;
    if (bg) {
      const box = opts.backgroundBox ?? { x: 0, y: 0, width: resolved.page.width, height: resolved.page.height };
      const x0 = box.x;
      const y0 = box.y;
      const x1 = box.x + box.width;
      const y1 = box.y + box.height;
      save(c);
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y0);
      ctx.lineTo(x1, y1);
      ctx.lineTo(x0, y1);
      ctx.closePath();
      ctx.globalAlpha = bg.a;
      ctx.fillStyle = opaqueCss(bg);
      ctx.fill("nonzero");
      restore(c);
    }
    for (const layer of resolved.layers) {
      if (!layer.visible) continue;
      if (isBlended(layer.blendMode)) {
        if (opts.layer) isolateLayer(layer, c);
        else {
          save(c);
          ctx.globalCompositeOperation = canvasBlendOp(layer.blendMode);
          for (const n of layer.children) renderNode(n, c, 1);
          restore(c);
        }
      } else {
        for (const n of layer.children) renderNode(n, c, 1);
      }
    }
  } finally {
    // Unwind whatever an unexpected throw left open (no-op on success).
    while (c.depth > 0) restore(c);
  }
}
