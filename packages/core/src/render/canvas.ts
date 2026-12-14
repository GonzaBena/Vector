import { cmykToRgb, toCssColor, type Color } from "../color";
import { fromTransform, type Matrix } from "../geometry/matrix";
import { nodeToSubpaths, transformSubpaths, type Subpath } from "../geometry/shapes";
import type { GroupNode, SceneNode, Stroke, Style, VectorDocument } from "../model/types";
import type { FontLibrary } from "../text/fonts";
import type { TextLayout } from "../text/layout";
import { resolveDocument } from "../variables/resolve";
import { assertTextLaidOut, ExportError, isDashed, MITER_LIMIT } from "../export/svg";
import type { Render2DContext } from "./context";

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
  /** save()s currently open, so a throw can unwind them. */
  depth: number;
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

/** `opacity` is the product of all ancestor group opacities. */
function renderNode(node: SceneNode, ctx: Ctx, opacity: number): void {
  if (!node.visible) return;
  if (node.type === "group") return renderGroup(node, ctx, opacity);
  if (node.type === "reference" && !ctx.opts.includeReferences) return;
  const own = opacity * node.opacity;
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
  const outline = node.type === "reference" ? nodeToSubpaths(node) : outlineOf(node, ctx);
  if (!outline || !hasSegments(outline)) return;
  const style: Style = node.type === "reference" ? { fill: null, stroke: REFERENCE_STROKE } : node.style;
  if (!style.fill && !drawnStroke(style)) return;
  save(ctx);
  applyMatrix(fromTransform(node.transform), g);
  paintOutline(outline, style, own, g);
  restore(ctx);
}

function renderGroup(grp: GroupNode, ctx: Ctx, opacity: number): void {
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
  const own = opacity * grp.opacity;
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
 * Throws ExportError before touching the context: MISSING_ASSET when a visible image has no
 * handle in `opts.images`, MISSING_FONT for printable text whose font can't be matched.
 */
export function renderToContext(ctx: Render2DContext, doc: VectorDocument, opts: RenderOptions): void {
  const { doc: resolved, layouts } = resolveDocument(doc, opts.fonts);
  assertTextLaidOut(resolved, layouts);
  for (const layer of resolved.layers) if (layer.visible) checkImages(layer.children, opts.images);
  const c: Ctx = { g: ctx, opts, layouts, depth: 0 };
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
