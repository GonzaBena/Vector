import {
  appendBezierCurve,
  clip,
  closePath,
  concatTransformationMatrix,
  drawObject,
  endPath,
  fill,
  fillAndStroke,
  LineCapStyle,
  LineJoinStyle,
  lineTo,
  moveTo,
  PDFDocument,
  PDFNumber,
  PDFOperator,
  PDFOperatorNames,
  popGraphicsState,
  pushGraphicsState,
  setDashPattern,
  setFillingCmykColor,
  setFillingRgbColor,
  setGraphicsState,
  setLineCap,
  setLineJoin,
  setLineWidth,
  setStrokingCmykColor,
  setStrokingRgbColor,
  stroke,
  type PDFName,
  type PDFPage,
} from "pdf-lib";
import type { Color } from "../color";
import { fromTransform, IDENTITY, type Matrix } from "../geometry/matrix";
import { nodeToSubpaths, transformSubpaths, type Subpath } from "../geometry/shapes";
import type { GroupNode, ImageNode, SceneNode, Stroke, Style, VectorDocument } from "../model/types";
import type { TextLayout } from "../text/layout";
import { resolveDocument } from "../variables/resolve";
import { assertTextLaidOut, ExportError, isDashed, MITER_LIMIT, type ExportOptions } from "./svg";

const PT_PER_MM = 72 / 25.4;

const CAP: Record<Stroke["cap"], LineCapStyle> = {
  butt: LineCapStyle.Butt,
  round: LineCapStyle.Round,
  square: LineCapStyle.Projecting,
};
const JOIN: Record<Stroke["join"], LineJoinStyle> = {
  miter: LineJoinStyle.Miter,
  round: LineJoinStyle.Round,
  bevel: LineJoinStyle.Bevel,
};

/** Placeholder stroke for reference nodes (same look as the SVG exporter). */
const REFERENCE_STROKE: Stroke = {
  color: { space: "rgb", r: 128, g: 128, b: 128, a: 1 },
  width: 0.25,
  cap: "butt",
  join: "miter",
  dash: [2, 2],
};

type Ctx = {
  opts: ExportOptions;
  doc: VectorDocument;
  layouts: Map<string, TextLayout>;
  pdf: PDFDocument;
  page: PDFPage;
  ops: PDFOperator[];
  /** ExtGState resource name per "ca CA" key. */
  gstates: Map<string, PDFName>;
  /** XObject resource name per asset id. */
  images: Map<string, PDFName>;
};

const isIdentity = (m: Matrix): boolean => m.every((v, i) => v === IDENTITY[i]);

/** Rounds away float noise so equal products share one ExtGState. */
const alpha = (n: number): number => Math.round(n * 1e6) / 1e6;

function pushMatrix(m: Matrix, ctx: Ctx): void {
  if (!isIdentity(m)) ctx.ops.push(concatTransformationMatrix(...m));
}

function pushPath(outline: Subpath[], ctx: Ctx): void {
  for (const sub of outline) {
    for (const seg of sub) {
      switch (seg.type) {
        case "M":
          ctx.ops.push(moveTo(seg.x, seg.y));
          break;
        case "L":
          ctx.ops.push(lineTo(seg.x, seg.y));
          break;
        case "C":
          ctx.ops.push(appendBezierCurve(seg.x1, seg.y1, seg.x2, seg.y2, seg.x, seg.y));
          break;
        case "Z":
          ctx.ops.push(closePath());
          break;
      }
    }
  }
}

const hasSegments = (outline: Subpath[]): boolean => outline.some((s) => s.length > 0);

/** Sets the absolute fill/stroke alpha; skipped when fully opaque. */
function pushOpacity(ca: number, CA: number, ctx: Ctx): void {
  const f = alpha(ca);
  const s = alpha(CA);
  if (f === 1 && s === 1) return;
  const key = `${f} ${s}`;
  let name = ctx.gstates.get(key);
  if (!name) {
    const dict = ctx.pdf.context.obj({ Type: "ExtGState", ca: f, CA: s });
    name = ctx.page.node.newExtGState("GS", dict);
    ctx.gstates.set(key, name);
  }
  ctx.ops.push(setGraphicsState(name));
}

function pushColor(c: Color, stroking: boolean, ctx: Ctx): void {
  if (c.space === "cmyk") {
    const set = stroking ? setStrokingCmykColor : setFillingCmykColor;
    ctx.ops.push(set(c.c / 100, c.m / 100, c.y / 100, c.k / 100));
  } else {
    const set = stroking ? setStrokingRgbColor : setFillingRgbColor;
    ctx.ops.push(set(c.r / 255, c.g / 255, c.b / 255));
  }
}

function pushStrokeState(s: Stroke, ctx: Ctx): void {
  pushColor(s.color, true, ctx);
  ctx.ops.push(setLineWidth(s.width), setLineCap(CAP[s.cap]), setLineJoin(JOIN[s.join]));
  // 10 is already the PDF default; set explicitly so parity with SVG doesn't rely on it.
  if (s.join === "miter") ctx.ops.push(PDFOperator.of(PDFOperatorNames.SetLineMiterLimit, [PDFNumber.of(MITER_LIMIT)]));
  // ISO 32000 forbids an all-zero dash array; such a dash is drawn solid, as in SVG.
  if (isDashed(s.dash)) ctx.ops.push(setDashPattern(s.dash, 0));
}

/** Paints an outline in the current (node-local) space. Nonzero winding. */
function paintOutline(outline: Subpath[], style: Style, opacity: number, ctx: Ctx): void {
  const fillColor = style.fill;
  const strokeStyle = style.stroke && style.stroke.width > 0 ? style.stroke : null;
  if ((!fillColor && !strokeStyle) || !hasSegments(outline)) return;
  pushOpacity(opacity * (fillColor?.a ?? 1), opacity * (strokeStyle?.color.a ?? 1), ctx);
  if (fillColor) pushColor(fillColor, false, ctx);
  if (strokeStyle) pushStrokeState(strokeStyle, ctx);
  pushPath(outline, ctx);
  ctx.ops.push(fillColor && strokeStyle ? fillAndStroke() : fillColor ? fill() : stroke());
}

/** Local-coordinate outline of a node, or null when it has none (group, unlaid text). */
function outlineOf(node: SceneNode, ctx: Ctx): Subpath[] | null {
  if (node.type === "group") return null;
  if (node.type === "text") return ctx.layouts.get(node.id)?.outline ?? null;
  return nodeToSubpaths(node);
}

async function imageName(node: ImageNode, ctx: Ctx): Promise<PDFName> {
  const cached = ctx.images.get(node.asset);
  if (cached) return cached;
  const bytes = ctx.opts.assets.get(node.asset);
  if (!bytes) throw new ExportError("MISSING_ASSET", `no bytes for asset "${node.asset}"`);
  const mime = ctx.doc.assets[node.asset]?.mime;
  let image;
  if (mime === "image/png") image = await ctx.pdf.embedPng(bytes);
  else if (mime === "image/jpeg") image = await ctx.pdf.embedJpg(bytes);
  else throw new ExportError("UNSUPPORTED_ASSET", `asset "${node.asset}" has unsupported mime "${mime ?? "unknown"}"`);
  const name = ctx.page.node.newXObject("Im", image.ref);
  ctx.images.set(node.asset, name);
  return name;
}

/** `opacity` is the product of all ancestor group opacities. */
async function renderNode(node: SceneNode, ctx: Ctx, opacity: number): Promise<void> {
  if (!node.visible) return;
  if (node.type === "group") return renderGroup(node, ctx, opacity);
  if (node.type === "reference" && !ctx.opts.includeReferences) return;
  const own = opacity * node.opacity;
  if (node.type === "image") {
    const name = await imageName(node, ctx);
    if (node.width === 0 || node.height === 0) return;
    ctx.ops.push(pushGraphicsState());
    pushMatrix(fromTransform(node.transform), ctx);
    pushOpacity(own, own, ctx);
    // Unit image square → [0,w]×[0,h], flipped back because the base matrix points y down.
    ctx.ops.push(concatTransformationMatrix(node.width, 0, 0, -node.height, 0, node.height));
    ctx.ops.push(drawObject(name), popGraphicsState());
    return;
  }
  const outline = node.type === "reference" ? nodeToSubpaths(node) : outlineOf(node, ctx);
  if (!outline) return;
  const style: Style = node.type === "reference" ? { fill: null, stroke: REFERENCE_STROKE } : node.style;
  ctx.ops.push(pushGraphicsState());
  pushMatrix(fromTransform(node.transform), ctx);
  paintOutline(outline, style, own, ctx);
  ctx.ops.push(popGraphicsState());
}

async function renderGroup(g: GroupNode, ctx: Ctx, opacity: number): Promise<void> {
  ctx.ops.push(pushGraphicsState());
  pushMatrix(fromTransform(g.transform), ctx);
  let kids = g.children;
  if (g.clip && kids.length > 0) {
    const mask = kids[0]!;
    kids = kids.slice(1);
    const outline = outlineOf(mask, ctx);
    if (outline) {
      // Clip in the group's space: bake the mask's own matrix into the path so the clip survives.
      const local = transformSubpaths(outline, fromTransform(mask.transform));
      if (hasSegments(local)) pushPath(local, ctx);
      else ctx.ops.push(moveTo(0, 0), closePath()); // empty mask clips everything, as in SVG
      ctx.ops.push(clip(), endPath());
    }
  }
  const own = opacity * g.opacity;
  for (const k of kids) await renderNode(k, ctx, own);
  ctx.ops.push(popGraphicsState());
}

/**
 * Renders the resolved document as a one-page vector PDF (CMYK stays CMYK, text as outlines).
 *
 * Throws ExportError: MISSING_ASSET / UNSUPPORTED_ASSET for image bytes, MISSING_FONT for printable
 * text whose font can't be matched. Other resolve issues (missing_variable, type_mismatch,
 * text_overflow) are not export errors: get them from `resolveDocument(doc, fonts).issues`.
 */
export async function exportPdf(doc: VectorDocument, opts: ExportOptions): Promise<Uint8Array> {
  const { doc: resolved, layouts } = resolveDocument(doc, opts.fonts);
  assertTextLaidOut(resolved, layouts);
  const pdf = await PDFDocument.create();
  pdf.setTitle(resolved.name);
  pdf.setProducer("Vector");
  pdf.setCreator("Vector");
  const { width, height } = resolved.page;
  const page = pdf.addPage([width * PT_PER_MM, height * PT_PER_MM]);
  const ctx: Ctx = {
    opts,
    doc: resolved,
    layouts,
    pdf,
    page,
    ops: [concatTransformationMatrix(PT_PER_MM, 0, 0, -PT_PER_MM, 0, height * PT_PER_MM)],
    gstates: new Map(),
    images: new Map(),
  };
  for (const layer of resolved.layers) {
    if (!layer.visible) continue;
    for (const n of layer.children) await renderNode(n, ctx, 1);
  }
  page.pushOperators(...ctx.ops);
  return pdf.save();
}
