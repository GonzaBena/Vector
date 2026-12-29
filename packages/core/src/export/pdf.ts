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
  setStrokingGrayscaleColor,
  setStrokingRgbColor,
  stroke,
  PDFDict,
  PDFName,
  type PDFPage,
  type PDFRef,
} from "pdf-lib";
import { cmykToRgb, rgbToCmyk, type Color } from "../color";
import { subpathsBounds } from "../geometry/bounds";
import { applyToPoint, fromTransform, IDENTITY, invert, multiply, type Matrix } from "../geometry/matrix";
import { nodeToSubpaths, transformSubpaths, type Subpath } from "../geometry/shapes";
import type { Artboard, BlendMode, Gradient, GroupNode, ImageNode, Layer, SceneNode, Stroke, Style, VectorDocument } from "../model/types";
import type { TextLayout } from "../text/layout";
import { hasActiveEffects } from "../render/effects";
import { linearGradientCoords, radialGradientCoords, sortedStops } from "../render/gradient";
import { isBlended, needsIsolation } from "../render/isolation";
import { resolveDocument } from "../variables/resolve";
import {
  attachOutputIntent,
  attachPdfX4Xmp,
  embedCmykImage,
  embedIccProfile,
  formatUuidFromHex,
  formatXmpDate,
  generatePdfIdHex,
  patchPdfVersion16,
  setPdfX4InfoAndId,
  tagImageColorSpace,
  type PdfColorSpaceKind,
  type PdfIccProfile,
} from "./pdf-x4";
import { MARK_GAP_MM, MARK_LENGTH_MM, MARK_WIDTH_PT, outputMargins } from "./bleed";
import { assertTextLaidOut, ExportError, isDashed, MITER_LIMIT, type EffectRaster, type ExportOptions } from "./svg";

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

type PdfX4State = {
  targetSpace: PdfColorSpaceKind;
  srgbProfile?: PdfIccProfile;
  cmykProfile?: PdfIccProfile;
  srgbRef?: PDFRef;
  cmykRef?: PDFRef;
  srgbCsName?: PDFName;
  cmykCsName?: PDFName;
};

type Ctx = {
  opts: ExportOptions;
  doc: VectorDocument;
  layouts: Map<string, TextLayout>;
  pdf: PDFDocument;
  page: PDFPage;
  /** Where operators go: the page's content, or the transparency group being built. */
  ops: PDFOperator[];
  /** Current transformation matrix: user space → default page space (pt, y up). */
  ctm: Matrix;
  /**
   * The page's resource dict, made an indirect object once a transparency group needs it, so
   * that the page and every group share one copy (and every font, image and ExtGState in it).
   */
  resources: PDFRef | null;
  /** ExtGState resource name per "ca CA" key. */
  gstates: Map<string, PDFName>;
  /** XObject resource name per asset id (this page). */
  images: Map<string, PDFName>;
  /** Embedded image per asset id, shared by every page of the document. */
  sharedImages: Map<string, PDFRef>;
  /** Counter for unique Shading resource names (`SH1`, `SH2`, ...). */
  shadingCount?: number;
  /** Present when exporting PDF/X-4:2008. */
  pdfX4?: PdfX4State;
};

const isIdentity = (m: Matrix): boolean => m.every((v, i) => v === IDENTITY[i]);

/** Rounds away float noise so equal products share one ExtGState. */
const alpha = (n: number): number => Math.round(n * 1e6) / 1e6;

/** Concatenates `m` to the CTM; the caller restores `ctx.ctm` along with its Q. */
function pushMatrix(m: Matrix, ctx: Ctx): void {
  if (isIdentity(m)) return;
  ctx.ops.push(concatTransformationMatrix(...m));
  ctx.ctm = multiply(ctx.ctm, m);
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

const PDF_BLEND_MODE: Record<BlendMode, string> = {
  normal: "Normal",
  multiply: "Multiply",
  screen: "Screen",
  overlay: "Overlay",
  darken: "Darken",
  lighten: "Lighten",
  "color-dodge": "ColorDodge",
  "color-burn": "ColorBurn",
  "hard-light": "HardLight",
  "soft-light": "SoftLight",
  difference: "Difference",
  exclusion: "Exclusion",
  hue: "Hue",
  saturation: "Saturation",
  color: "Color",
  luminosity: "Luminosity",
};

/** Sets the absolute fill/stroke alpha and optional PDF 1.4 blend mode; skipped when fully opaque & Normal. */
function pushOpacity(ca: number, CA: number, ctx: Ctx, blendMode?: BlendMode): void {
  const f = alpha(ca);
  const s = alpha(CA);
  const bm = blendMode ? PDF_BLEND_MODE[blendMode] : "Normal";
  if (f === 1 && s === 1 && bm === "Normal") return;
  const key = bm === "Normal" ? `${f} ${s}` : `${f} ${s} ${bm}`;
  let name = ctx.gstates.get(key);
  if (!name) {
    const dict = ctx.pdf.context.obj({
      Type: "ExtGState",
      ca: f,
      CA: s,
      ...(bm !== "Normal" ? { BM: PDFName.of(bm) } : {}),
    });
    name = ctx.page.node.newExtGState("GS", dict);
    ctx.gstates.set(key, name);
  }
  ctx.ops.push(setGraphicsState(name));
}

function ensureProfileRef(kind: "srgb" | "cmyk", ctx: Ctx): PDFRef | undefined {
  const x4 = ctx.pdfX4;
  if (!x4) return undefined;
  if (kind === "srgb") {
    if (!x4.srgbRef && x4.srgbProfile) x4.srgbRef = embedIccProfile(ctx.pdf, x4.srgbProfile);
    return x4.srgbRef;
  }
  if (!x4.cmykRef && x4.cmykProfile) x4.cmykRef = embedIccProfile(ctx.pdf, x4.cmykProfile);
  return x4.cmykRef;
}

function registerIccColorSpace(tag: string, profileRef: PDFRef, ctx: Ctx): PDFName {
  const res = ctx.page.node.normalizedEntries().Resources;
  let csDict = res.lookupMaybe(PDFName.of("ColorSpace"), PDFDict);
  if (!csDict) {
    csDict = ctx.pdf.context.obj({});
    res.set(PDFName.of("ColorSpace"), csDict);
  }
  const name = PDFName.of(tag);
  csDict.set(name, ctx.pdf.context.obj([PDFName.of("ICCBased"), profileRef]));
  return name;
}

function ensureIccColorSpace(kind: "srgb" | "cmyk", ctx: Ctx): PDFName | null {
  const x4 = ctx.pdfX4;
  if (!x4) return null;
  if (kind === "srgb") {
    if (x4.srgbCsName) return x4.srgbCsName;
    const ref = ensureProfileRef("srgb", ctx);
    if (!ref) return null;
    x4.srgbCsName = registerIccColorSpace("CSsRGB", ref, ctx);
    return x4.srgbCsName;
  }
  if (x4.cmykCsName) return x4.cmykCsName;
  const ref = ensureProfileRef("cmyk", ctx);
  if (!ref) return null;
  x4.cmykCsName = registerIccColorSpace("CScmyk", ref, ctx);
  return x4.cmykCsName;
}

function pushIccColor(csName: PDFName, components: number[], stroking: boolean, ctx: Ctx): void {
  const csOp = stroking ? PDFOperatorNames.StrokingColorspace : PDFOperatorNames.NonStrokingColorspace;
  const colOp = stroking ? PDFOperatorNames.StrokingColorN : PDFOperatorNames.NonStrokingColorN;
  ctx.ops.push(
    PDFOperator.of(csOp, [csName]),
    PDFOperator.of(colOp, components.map((v) => PDFNumber.of(v))),
  );
}

function pushColor(c: Color, stroking: boolean, ctx: Ctx): void {
  const x4 = ctx.pdfX4;
  if (x4) {
    if (x4.targetSpace === "cmyk") {
      if (c.space === "cmyk") {
        const set = stroking ? setStrokingCmykColor : setFillingCmykColor;
        ctx.ops.push(set(c.c / 100, c.m / 100, c.y / 100, c.k / 100));
      } else {
        const csName = ensureIccColorSpace("srgb", ctx);
        if (csName) {
          pushIccColor(csName, [c.r / 255, c.g / 255, c.b / 255], stroking, ctx);
        } else {
          const k = rgbToCmyk(c);
          const set = stroking ? setStrokingCmykColor : setFillingCmykColor;
          ctx.ops.push(set(k.c / 100, k.m / 100, k.y / 100, k.k / 100));
        }
      }
      return;
    }
    if (c.space === "rgb") {
      const set = stroking ? setStrokingRgbColor : setFillingRgbColor;
      ctx.ops.push(set(c.r / 255, c.g / 255, c.b / 255));
    } else {
      const csName = ensureIccColorSpace("cmyk", ctx);
      if (csName) {
        pushIccColor(csName, [c.c / 100, c.m / 100, c.y / 100, c.k / 100], stroking, ctx);
      } else {
        const r = cmykToRgb(c);
        const set = stroking ? setStrokingRgbColor : setFillingRgbColor;
        ctx.ops.push(set(r.r / 255, r.g / 255, r.b / 255));
      }
    }
    return;
  }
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
  if (s.join === "miter") {
    ctx.ops.push(PDFOperator.of(PDFOperatorNames.SetLineMiterLimit, [PDFNumber.of(s.miterLimit ?? MITER_LIMIT)]));
  }
  // ISO 32000 forbids an all-zero dash array; such a dash is drawn solid, as in SVG.
  if (isDashed(s.dash)) ctx.ops.push(setDashPattern(s.dash, s.dashOffset ?? 0));
}

function colorComponentsForPdf(c: Color, targetCmyk: boolean): number[] {
  if (targetCmyk) {
    const k = c.space === "cmyk" ? c : rgbToCmyk(c);
    return [k.c / 100, k.m / 100, k.y / 100, k.k / 100];
  }
  const r = c.space === "rgb" ? c : cmykToRgb(c);
  return [r.r / 255, r.g / 255, r.b / 255];
}

function registerPdfShading(grad: Gradient, outline: Subpath[], ctx: Ctx): PDFName | null {
  const box = subpathsBounds(outline);
  if (!box) return null;
  const stops = sortedStops(grad.stops);
  if (stops.length < 2) return null;

  const targetCmyk = ctx.pdfX4 ? ctx.pdfX4.targetSpace === "cmyk" : ctx.doc.colorMode === "cmyk";
  const colorSpace = PDFName.of(targetCmyk ? "DeviceCMYK" : "DeviceRGB");

  // Clamp stop offsets into [0, 1] and ensure endpoints at 0 and 1 for clean PDF stitching
  const fullStops = [...stops];
  if (fullStops[0]!.offset > 0) fullStops.unshift({ offset: 0, color: fullStops[0]!.color });
  if (fullStops[fullStops.length - 1]!.offset < 1) fullStops.push({ offset: 1, color: fullStops[fullStops.length - 1]!.color });

  const makeSegmentFn = (c0: Color, c1: Color) =>
    ctx.pdf.context.obj({
      FunctionType: 2,
      Domain: [0, 1],
      C0: colorComponentsForPdf(c0, targetCmyk),
      C1: colorComponentsForPdf(c1, targetCmyk),
      N: 1,
    });

  let fnObj;
  if (fullStops.length === 2) {
    fnObj = makeSegmentFn(fullStops[0]!.color, fullStops[1]!.color);
  } else {
    const fns = [];
    const bounds: number[] = [];
    const encode: number[] = [];
    for (let i = 0; i < fullStops.length - 1; i++) {
      fns.push(makeSegmentFn(fullStops[i]!.color, fullStops[i + 1]!.color));
      if (i > 0) bounds.push(fullStops[i]!.offset);
      encode.push(0, 1);
    }
    fnObj = ctx.pdf.context.obj({
      FunctionType: 3,
      Domain: [0, 1],
      Functions: fns,
      Bounds: bounds,
      Encode: encode,
    });
  }

  let shadingDict;
  if (grad.type === "linear") {
    const { x0, y0, x1, y1 } = linearGradientCoords(grad.angle, box);
    shadingDict = ctx.pdf.context.obj({
      ShadingType: 2,
      ColorSpace: colorSpace,
      Coords: [x0, y0, x1, y1],
      Function: fnObj,
      Extend: [true, true],
    });
  } else {
    const { cx, cy, r } = radialGradientCoords(grad, box);
    shadingDict = ctx.pdf.context.obj({
      ShadingType: 3,
      ColorSpace: colorSpace,
      Coords: [cx, cy, 0, cx, cy, Math.max(r, 1e-6)],
      Function: fnObj,
      Extend: [true, true],
    });
  }

  const shadingRef = ctx.pdf.context.register(shadingDict);
  const res = ctx.page.node.normalizedEntries().Resources;
  let shDict = res.lookupMaybe(PDFName.of("Shading"), PDFDict);
  if (!shDict) {
    shDict = ctx.pdf.context.obj({});
    res.set(PDFName.of("Shading"), shDict);
  }
  ctx.shadingCount = (ctx.shadingCount ?? 0) + 1;
  const name = PDFName.of(`SH${ctx.shadingCount}`);
  shDict.set(name, shadingRef);
  return name;
}

/** Paints an outline in the current (node-local) space. Nonzero winding. */
function paintOutline(outline: Subpath[], style: Style, opacity: number, ctx: Ctx): void {
  const fillGrad = style.fillGradient ?? null;
  const fillColor = style.fill;
  const strokeStyle = style.stroke && style.stroke.width > 0 ? style.stroke : null;
  if ((!fillGrad && !fillColor && !strokeStyle) || !hasSegments(outline)) return;

  if (fillGrad) {
    const shName = registerPdfShading(fillGrad, outline, ctx);
    if (shName) {
      const avgAlpha =
        fillGrad.stops.reduce((acc, s) => acc + s.color.a, 0) / Math.max(1, fillGrad.stops.length);
      ctx.ops.push(pushGraphicsState());
      pushOpacity(opacity * avgAlpha, opacity * avgAlpha, ctx);
      pushPath(outline, ctx);
      ctx.ops.push(clip(), endPath(), PDFOperator.of("sh" as PDFOperatorNames, [shName]), popGraphicsState());
    }
    if (strokeStyle) {
      pushOpacity(opacity, opacity * strokeStyle.color.a, ctx);
      pushStrokeState(strokeStyle, ctx);
      pushPath(outline, ctx);
      ctx.ops.push(stroke());
    }
    return;
  }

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

async function embedRasterXObject(bytes: Uint8Array, mime: string, ctx: Ctx): Promise<PDFRef> {
  const converter = ctx.opts.pdf?.convertImageToCmyk;
  if (converter && (!ctx.pdfX4 || ctx.pdfX4.targetSpace === "cmyk")) {
    const converted = await converter(bytes, mime);
    if (converted !== null) {
      return embedCmykImage(ctx.pdf, converted);
    }
  }
  let image;
  if (mime === "image/png") image = await ctx.pdf.embedPng(bytes);
  else if (mime === "image/jpeg") image = await ctx.pdf.embedJpg(bytes);
  else if (mime === "image/webp" && ctx.opts.pdf?.transcodeImageToPng) {
    const png = await ctx.opts.pdf.transcodeImageToPng(bytes, mime);
    if (!png) throw new ExportError("UNSUPPORTED_ASSET", `unsupported image mime "${mime}"`);
    image = await ctx.pdf.embedPng(png);
  } else throw new ExportError("UNSUPPORTED_ASSET", `unsupported image mime "${mime}"`);
  if (ctx.pdfX4) {
    const srgb = ensureProfileRef("srgb", ctx);
    const cmyk = ensureProfileRef("cmyk", ctx);
    await tagImageColorSpace(ctx.pdf, image, ctx.pdfX4.targetSpace, {
      ...(srgb ? { srgb } : {}),
      ...(cmyk ? { cmyk } : {}),
    });
  }
  return image.ref;
}

async function imageName(node: ImageNode, ctx: Ctx): Promise<PDFName> {
  const cached = ctx.images.get(node.asset);
  if (cached) return cached;
  const bytes = ctx.opts.assets.get(node.asset);
  if (!bytes) throw new ExportError("MISSING_ASSET", `no bytes for asset "${node.asset}"`);
  const mime = ctx.doc.assets[node.asset]?.mime;
  if (mime !== "image/png" && mime !== "image/jpeg" && mime !== "image/webp") {
    throw new ExportError("UNSUPPORTED_ASSET", `asset "${node.asset}" has unsupported mime "${mime ?? "unknown"}"`);
  }
  let ref = ctx.sharedImages.get(node.asset);
  if (!ref) {
    ref = await embedRasterXObject(bytes, mime, ctx);
    ctx.sharedImages.set(node.asset, ref);
  }
  const name = ctx.page.node.newXObject("Im", ref);
  ctx.images.set(node.asset, name);
  return name;
}

async function drawEffectRaster(raster: EffectRaster, own: number, ctx: Ctx): Promise<void> {
  const { width, height, x, y } = raster.bounds;
  if (width <= 0 || height <= 0 || own <= 0) return;
  const ref = await embedRasterXObject(raster.png, "image/png", ctx);
  const name = ctx.page.node.newXObject("Im", ref);
  ctx.ops.push(pushGraphicsState());
  pushOpacity(own, own, ctx);
  // Flip Y back because page CTM points y down.
  ctx.ops.push(concatTransformationMatrix(width, 0, 0, -height, x, y + height));
  ctx.ops.push(drawObject(name), popGraphicsState());
}

/** `opacity` is the product of the ancestor opacities not already applied by an enclosing group. */
async function renderNode(node: SceneNode, ctx: Ctx, opacity: number): Promise<void> {
  if (!node.visible) return;
  if (node.type === "reference" && !ctx.opts.includeReferences) return;
  const own = opacity * node.opacity;
  const ctm = ctx.ctm;
  if (hasActiveEffects(node)) {
    const raster = ctx.opts.effectRasters?.get(node.id);
    if (raster) {
      if (isBlended(node.blendMode)) {
        ctx.ops.push(pushGraphicsState());
        pushOpacity(1, 1, ctx, node.blendMode);
        await drawEffectRaster(raster, own, ctx);
        ctx.ops.push(popGraphicsState());
      } else {
        await drawEffectRaster(raster, own, ctx);
      }
      ctx.ctm = ctm;
      return;
    }
  }
  if (needsIsolation(node, ctx.opts.includeReferences ?? false)) {
    await isolate(node, ctx, own);
  } else if (isBlended(node.blendMode)) {
    ctx.ops.push(pushGraphicsState());
    pushOpacity(1, 1, ctx, node.blendMode);
    await drawNode(node, ctx, own);
    ctx.ops.push(popGraphicsState());
  } else {
    await drawNode(node, ctx, own);
  }
  ctx.ctm = ctm;
}

/**
 * Paints `drawInner` as one isolated, non-knockout PDF transparency group Form XObject,
 * composited at `own` opacity and optional `blendMode` (`/BM`).
 */
async function isolateForm(
  drawInner: () => Promise<void>,
  ctx: Ctx,
  own: number,
  blendMode?: BlendMode,
): Promise<void> {
  if (own <= 0) return;
  let toUser: Matrix;
  try {
    toUser = invert(ctx.ctm);
  } catch {
    return; // a degenerate transform: nothing shows
  }
  const outer = ctx.ops;
  ctx.ops = [];
  await drawInner();
  const inner = ctx.ops;
  ctx.ops = outer;
  // BBox: the page box in the form's space (the current user space).
  const { width: w, height: h } = ctx.page.getSize();
  const corners = [
    { x: 0, y: 0 },
    { x: w, y: 0 },
    { x: w, y: h },
    { x: 0, y: h },
  ].map((p) => applyToPoint(toUser, p));
  const xs = corners.map((p) => p.x);
  const ys = corners.map((p) => p.y);
  const context = ctx.pdf.context;
  ctx.resources ??= context.register(ctx.page.node.normalizedEntries().Resources);
  const form = context.formXObject(inner, {
    BBox: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
    Resources: ctx.resources,
    Group: { Type: "Group", S: "Transparency", I: true, K: false },
  });
  const name = ctx.page.node.newXObject("Fm", context.register(form));
  ctx.ops.push(pushGraphicsState());
  pushOpacity(own, own, ctx, blendMode);
  ctx.ops.push(drawObject(name), popGraphicsState());
}

/**
 * Paints the node as one piece: its operators, opaque but for color alphas, go into a form
 * XObject that is an isolated, non-knockout transparency group, painted at `own` with `gs` + `Do`.
 * The group has no /CS, so it blends in the page's color space: CMYK stays CMYK.
 */
async function isolate(node: SceneNode, ctx: Ctx, own: number): Promise<void> {
  await isolateForm(() => drawNode(node, ctx, 1), ctx, own, node.blendMode);
}

/** Paints a blended layer as an isolated transparency group so children blend normally before the layer blends. */
async function renderLayer(layer: Layer, ctx: Ctx): Promise<void> {
  if (!isBlended(layer.blendMode)) {
    for (const n of layer.children) await renderNode(n, ctx, 1);
    return;
  }
  await isolateForm(
    async () => {
      for (const n of layer.children) await renderNode(n, ctx, 1);
    },
    ctx,
    1,
    layer.blendMode,
  );
}

/** Draws a visible node with `own` as its whole opacity. */
async function drawNode(node: SceneNode, ctx: Ctx, own: number): Promise<void> {
  if (node.type === "group") return renderGroup(node, ctx, own);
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
  if (node.type === "text" && node.mode === "box") {
    ctx.ops.push(
      moveTo(0, 0),
      lineTo(node.width, 0),
      lineTo(node.width, node.height),
      lineTo(0, node.height),
      closePath(),
      clip(),
      endPath(),
    );
  }
  paintOutline(outline, style, own, ctx);
  ctx.ops.push(popGraphicsState());
}

/** `own`: the group's opacity times the ancestors' (see renderNode). */
async function renderGroup(g: GroupNode, ctx: Ctx, own: number): Promise<void> {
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
  for (const k of kids) await renderNode(k, ctx, own);
  ctx.ops.push(popGraphicsState());
}

/** Crop marks at the four trim corners, outside the bleed (default page space, pt, y up). */
function cropMarkOps(m: ReturnType<typeof outputMargins>, width: number, height: number): PDFOperator[] {
  const mm = (v: number) => v * PT_PER_MM;
  const left = mm(m.left);
  const right = mm(m.left + width);
  const bottom = mm(m.bottom);
  const top = mm(m.bottom + height);
  const out: PDFOperator[] = [pushGraphicsState(), setStrokingGrayscaleColor(0), setLineWidth(MARK_WIDTH_PT)];
  const line = (x1: number, y1: number, x2: number, y2: number) => out.push(moveTo(x1, y1), lineTo(x2, y2), stroke());
  const gap = (side: number) => mm(side + MARK_GAP_MM);
  const len = mm(MARK_LENGTH_MM);
  for (const [x, edgeBleed, dirX] of [
    [left, m.bleed.left, -1],
    [right, m.bleed.right, 1],
  ] as const) {
    for (const [y] of [[bottom], [top]] as const) line(x + dirX * gap(edgeBleed), y, x + dirX * (gap(edgeBleed) + len), y);
  }
  for (const [y, edgeBleed, dirY] of [
    [bottom, m.bleed.bottom, -1],
    [top, m.bleed.top, 1],
  ] as const) {
    for (const [x] of [[left], [right]] as const) line(x, y + dirY * gap(edgeBleed), x, y + dirY * (gap(edgeBleed) + len));
  }
  out.push(popGraphicsState());
  return out;
}

/**
 * Renders the resolved document as a vector PDF, one page per artboard (all of them, or the ones in
 * `opts.artboards`), with CMYK staying CMYK and text as outlines.
 *
 * Throws ExportError: MISSING_ASSET / UNSUPPORTED_ASSET for image bytes, MISSING_FONT for printable
 * text whose font can't be matched. Other resolve issues (missing_variable, type_mismatch,
 * text_overflow) are not export errors: get them from `resolveDocument(doc, fonts).issues`.
 */
export async function exportPdf(doc: VectorDocument, opts: ExportOptions): Promise<Uint8Array> {
  const pdfOpts = opts.pdf;
  const isX4 = pdfOpts?.standard === "pdf-x4";
  if (isX4 && !pdfOpts?.outputIntent) {
    throw new ExportError("INVALID_PDF_OPTIONS", "pdf-x4 export requires an outputIntent ICC profile");
  }
  const { doc: resolved, layouts } = resolveDocument(doc, opts.fonts);
  assertTextLaidOut(resolved, layouts);
  const pdf = await PDFDocument.create();
  const now = pdfOpts?.date ?? new Date();
  pdf.setTitle(resolved.name);
  pdf.setProducer("Vector");
  pdf.setCreator("Vector");
  pdf.setCreationDate(now);
  pdf.setModificationDate(now);
  const artboards = selectArtboards(resolved, opts.artboards);
  const m = outputMargins(resolved, opts);
  const sharedImages = new Map<string, PDFRef>();

  let pdfX4: PdfX4State | undefined;
  let intentRef: PDFRef | undefined;
  if (isX4 && pdfOpts?.outputIntent) {
    const intent = pdfOpts.outputIntent;
    intentRef = embedIccProfile(pdf, intent);
    attachOutputIntent(pdf, intent, intentRef);
    const idHex = generatePdfIdHex(`${resolved.id}|${resolved.name}|${formatXmpDate(now)}`);
    setPdfX4InfoAndId(pdf, idHex);
    attachPdfX4Xmp(pdf, {
      title: resolved.name,
      creator: "Vector",
      producer: "Vector",
      date: now,
      documentId: formatUuidFromHex(generatePdfIdHex(`doc|${resolved.id}`)),
      instanceId: formatUuidFromHex(idHex),
    });
    pdfX4 = {
      targetSpace: intent.space,
      ...(pdfOpts.srgbProfile ? { srgbProfile: pdfOpts.srgbProfile } : {}),
      ...(pdfOpts.cmykProfile ? { cmykProfile: pdfOpts.cmykProfile } : {}),
      ...(intent.space === "rgb" ? { srgbRef: intentRef } : { cmykRef: intentRef }),
    };
  }

  // One PDF page per artboard, in document order. The artwork is drawn in canvas coordinates, shifted
  // so the artboard's top-left lands on the trim box.
  for (const a of artboards) {
    const widthPt = a.width * PT_PER_MM;
    const heightPt = a.height * PT_PER_MM;
    // The media box is the artboard, or with `includeBleed` the artboard plus its bleed (and crop-mark slug).
    const mediaW = (a.width + m.left + m.right) * PT_PER_MM;
    const mediaH = (a.height + m.top + m.bottom) * PT_PER_MM;
    const trimX = m.left * PT_PER_MM;
    const trimY = m.bottom * PT_PER_MM; // PDF y points up
    const page = pdf.addPage([mediaW, mediaH]);
    const hasMargins = mediaW !== widthPt || mediaH !== heightPt;
    if (hasMargins) {
      page.setTrimBox(trimX, trimY, widthPt, heightPt);
      const slug = m.left - m.bleed.left; // the same on every side
      page.setBleedBox(
        slug * PT_PER_MM,
        slug * PT_PER_MM,
        (a.width + m.bleed.left + m.bleed.right) * PT_PER_MM,
        (a.height + m.bleed.top + m.bleed.bottom) * PT_PER_MM,
      );
    }
    if (pdfX4 && pdfOpts?.outputIntent) {
      if (!hasMargins) page.setTrimBox(0, 0, widthPt, heightPt);
      page.node.set(
        PDFName.of("Group"),
        pdf.context.obj({
          Type: PDFName.of("Group"),
          S: PDFName.of("Transparency"),
          CS: PDFName.of(pdfOpts.outputIntent.space === "cmyk" ? "DeviceCMYK" : "DeviceRGB"),
        }),
      );
    }

    const ctx: Ctx = {
      opts,
      doc: resolved,
      layouts,
      pdf,
      page,
      ops: [],
      ctm: IDENTITY,
      resources: null,
      gstates: new Map(),
      images: new Map(),
      sharedImages,
      ...(pdfX4 ? { pdfX4 } : {}),
    };
    pushMatrix([PT_PER_MM, 0, 0, -PT_PER_MM, (m.left - a.x) * PT_PER_MM, mediaH + (a.y - m.top) * PT_PER_MM], ctx);
    for (const layer of resolved.layers) {
      if (!layer.visible) continue;
      await renderLayer(layer, ctx);
    }
    if (m.cropMarks) {
      // Content runs inside its own q…Q so the marks are drawn in plain page space, on top.
      page.pushOperators(pushGraphicsState(), ...ctx.ops, popGraphicsState(), ...cropMarkOps(m, a.width, a.height));
    } else {
      page.pushOperators(...ctx.ops);
    }
    // pdf-lib puts the resource dict back inline whenever it adds a resource: point at the shared copy.
    if (ctx.resources) page.node.set(PDFName.of("Resources"), ctx.resources);
  }
  const bytes = await pdf.save();
  return isX4 ? patchPdfVersion16(bytes) : bytes;
}

/** The artboards to export, in document order: `ids` (unknown ids are an error) or all of them. */
function selectArtboards(doc: VectorDocument, ids: string[] | undefined): Artboard[] {
  if (ids === undefined) return doc.artboards;
  const unknown = ids.filter((id) => !doc.artboards.some((a) => a.id === id));
  if (unknown.length > 0) throw new ExportError("INVALID_ARTBOARD", unknown.join(", "));
  const picked = doc.artboards.filter((a) => ids.includes(a.id));
  if (picked.length === 0) throw new ExportError("INVALID_ARTBOARD", "no artboards to export");
  return picked;
}
