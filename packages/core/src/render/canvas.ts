import { cmykToRgb, toCssColor, type Color } from "../color";
import { fromTransform, type Matrix } from "../geometry/matrix";
import { nodeToSubpaths, transformSubpaths, type Subpath } from "../geometry/shapes";
import type { GroupNode, SceneNode, Stroke, Style, VectorDocument } from "../model/types";
import type { FontLibrary } from "../text/fonts";
import type { TextLayout } from "../text/layout";
import { resolveDocument } from "../variables/resolve";
import { assertTextLaidOut, ExportError, isDashed, MITER_LIMIT } from "../export/svg";
import type { Render2DContext } from "./context";
import { needsIsolation } from "./isolation";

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
  /** Fallback font library used when a text's family is missing (only when `allowMissingFonts` is true). */
  fallbackFont?: FontLibrary;
  /** When true, missing fonts do not throw: fallbackFont or a dashed frame placeholder is drawn. Default false. */
  allowMissingFonts?: boolean;
  /**
   * Makes an offscreen layer the size of the target. With it, a node's or group's opacity applies
   * to the node rendered as a whole, as in SVG/PDF; without it, the opacity is multiplied into each
   * paint, so a stroke shows darker where it overlaps its fill and overlapping children of a
   * group show through each other. Called at most once per nesting depth per render; the layers
   * are reused for every node at that depth.
   */
  layer?: () => RenderLayer;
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
  const fillColor = style.fill;
  const strokeStyle = drawnStroke(style);
  tracePath(outline, g);
  if (fillColor) {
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
    g.miterLimit = MITER_LIMIT;
    g.setLineDash(isDashed(strokeStyle.dash) ? [...strokeStyle.dash] : []);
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

/** `opacity` is the product of the ancestor opacities not already applied by an isolated ancestor. */
function renderNode(node: SceneNode, ctx: Ctx, opacity: number): void {
  if (!node.visible) return;
  if (node.type === "reference" && !ctx.opts.includeReferences) return;
  const own = opacity * node.opacity;
  if (ctx.opts.layer && needsIsolation(node, ctx.opts.includeReferences ?? false)) isolate(node, ctx, own);
  else drawNode(node, ctx, own);
}

/**
 * Draws the node opaque (color alphas only) into the layer of the next depth, then that layer onto
 * `ctx.g` at `own`, 1:1 in pixels. The target's clip still applies to the composite.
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
    layer.ctx.setTransform(t.a, t.b, t.c, t.d, t.e, t.f);
    drawNode(node, inner, 1);
  } finally {
    while (inner.depth > 0) restore(inner);
  }
  const g = ctx.g;
  save(ctx);
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalAlpha = own;
  g.drawImage(layer.image, 0, 0, layer.width, layer.height);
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
  if (!style.fill && !drawnStroke(style)) return;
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
  const { doc: resolved, layouts } = resolveDocument(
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
      const { width: w, height: h } = resolved.page;
      save(c);
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(w, 0);
      ctx.lineTo(w, h);
      ctx.lineTo(0, h);
      ctx.closePath();
      ctx.globalAlpha = bg.a;
      ctx.fillStyle = opaqueCss(bg);
      ctx.fill("nonzero");
      restore(c);
    }
    for (const layer of resolved.layers) {
      if (!layer.visible) continue;
      for (const n of layer.children) renderNode(n, c, 1);
    }
  } finally {
    // Unwind whatever an unexpected throw left open (no-op on success).
    while (c.depth > 0) restore(c);
  }
}
