import { cmykToRgb, toCssColor, type Color } from "../color";
import type { Box } from "../geometry/bounds";
import { fromTransform, IDENTITY, type Matrix } from "../geometry/matrix";
import { nodeToSubpaths, type Subpath } from "../geometry/shapes";
import { toSvgPathData } from "../geometry/svgpath";
import type { BlendMode, Gradient, GroupNode, NodeEffects, SceneNode, Stroke, Style, VectorDocument } from "../model/types";
import { linearGradientSvgCoords, sortedStops } from "../render/gradient";
import {
  hasActiveEffects,
  isBlurActive,
  isColorAdjustActive,
  isDropShadowActive,
  isOuterGlowActive,
  isOutlineActive,
} from "../render/effects";
import type { FontLibrary } from "../text/fonts";
import type { TextLayout } from "../text/layout";
import { encodeBase64 } from "../util/base64";
import { resolveDocument } from "../variables/resolve";
import { outputMargins } from "./bleed";
import type { PdfExportOptions } from "./pdf-x4";

/** Pre-rasterized PNG for a node with live effects, with `bounds` in the node's parent coordinate space (mm). */
export type EffectRaster = {
  png: Uint8Array;
  bounds: Box;
};

export type ExportOptions = {
  /** Asset bytes keyed by asset id. */
  assets: Map<string, Uint8Array>;
  fonts?: FontLibrary;
  /** Draw reference nodes as dashed placeholders. Default false. */
  includeReferences?: boolean;
  /** Optional pre-rasterized effect layers keyed by `node.id` (provided by server exporters for exact parity). */
  effectRasters?: Map<string, EffectRaster>;
  /** Extend the output past the page (trim size) by the document's bleed. Default false. */
  includeBleed?: boolean;
  /** PDF only, with `includeBleed`: draw crop marks outside the bleed. Default false. */
  cropMarks?: boolean;
  /**
   * Artboard ids to export. PDF: those pages, in document order (default: every artboard). SVG: the
   * first id (default: the first artboard), since an SVG holds a single artboard.
   */
  artboards?: string[];
  /** PDF-specific options (standard, ICC OutputIntent, timestamp). Ignored by SVG export. */
  pdf?: PdfExportOptions;
};

export type ExportErrorCode =
  | "MISSING_ASSET"
  | "UNSUPPORTED_ASSET"
  | "MISSING_FONT"
  | "INVALID_PDF_OPTIONS"
  | "INVALID_ARTBOARD";

export class ExportError extends Error {
  readonly code: ExportErrorCode;
  readonly detail?: string;
  constructor(code: ExportErrorCode, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "ExportError";
    this.code = code;
    if (detail !== undefined) this.detail = detail;
  }
}

/** Same formatting as toSvgPathData: at most 4 decimals, no trailing zeros, no -0. */
function num(n: number): string {
  const r = Math.round(n * 1e4) / 1e4;
  return String(r === 0 ? 0 : r);
}

/** Escapes a non-numeric attribute value. */
function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function isIdentity(m: Matrix): boolean {
  return m.every((v, i) => num(v) === num(IDENTITY[i]!));
}

function blendStyleAttr(bm: BlendMode | undefined, isolate = false): string {
  if (!bm || bm === "normal") return "";
  return ` style="mix-blend-mode:${bm}${isolate ? ";isolation:isolate" : ""}"`;
}

function xformAttrs(node: SceneNode): string {
  const m = fromTransform(node.transform);
  let s = "";
  if (!isIdentity(m)) s += ` transform="matrix(${m.map(num).join(" ")})"`;
  if (node.opacity !== 1) s += ` opacity="${num(node.opacity)}"`;
  s += blendStyleAttr(node.blendMode, node.type === "group");
  return s;
}

/**
 * A dash array draws dashes only if some element is positive; an all-zero one is solid (and is
 * invalid in PDF). Shared by both exporters so they agree.
 */
export const isDashed = (dash: readonly number[]): boolean => dash.some((v) => v > 0);

/** Miter limit used by every renderer (PDF/Canvas default; SVG's own default is 4). */
export const MITER_LIMIT = 10;

function strokeAttrs(s: Stroke): string {
  const miter = s.miterLimit ?? MITER_LIMIT;
  let out =
    ` stroke="${esc(toCssColor(s.color))}" stroke-width="${num(s.width)}"` +
    ` stroke-linecap="${s.cap}" stroke-linejoin="${s.join}"`;
  if (s.join === "miter") out += ` stroke-miterlimit="${num(miter)}"`;
  if (isDashed(s.dash)) {
    out += ` stroke-dasharray="${s.dash.map(num).join(" ")}"`;
    if (s.dashOffset !== undefined && s.dashOffset !== 0) {
      out += ` stroke-dashoffset="${num(s.dashOffset)}"`;
    }
  }
  return out;
}

function pushSvgGradient(nodeId: string, grad: Gradient, ctx: Ctx): string {
  const id = `grad-${esc(nodeId)}`;
  const stopsXml = sortedStops(grad.stops)
    .map((s) => {
      const { hex, alpha } = hexAndAlpha(s.color);
      const op = alpha < 1 ? ` stop-opacity="${num(alpha)}"` : "";
      return `<stop offset="${num(s.offset * 100)}%" stop-color="${hex}"${op}/>`;
    })
    .join("");
  if (grad.type === "linear") {
    const { x1, y1, x2, y2 } = linearGradientSvgCoords(grad.angle);
    ctx.defs.push(
      `<linearGradient id="${id}" x1="${num(x1)}" y1="${num(y1)}" x2="${num(x2)}" y2="${num(y2)}">${stopsXml}</linearGradient>`,
    );
  } else {
    ctx.defs.push(
      `<radialGradient id="${id}" cx="${num(grad.cx)}" cy="${num(grad.cy)}" r="${num(grad.r)}">${stopsXml}</radialGradient>`,
    );
  }
  return id;
}

function styleAttrs(style: Style, nodeId: string, ctx: Ctx): string {
  let fill: string;
  if (style.fillGradient) {
    const gid = pushSvgGradient(nodeId, style.fillGradient, ctx);
    fill = `url(#${gid})`;
  } else {
    fill = style.fill ? esc(toCssColor(style.fill)) : "none";
  }
  return ` fill="${fill}"` + (style.stroke ? strokeAttrs(style.stroke) : "");
}

type Ctx = {
  opts: ExportOptions;
  doc: VectorDocument;
  layouts: Map<string, TextLayout>;
  defs: string[];
};

/** Local-coordinate outline of a node, or null when it has none (group, unlaid text). */
function outlineOf(node: SceneNode, ctx: Ctx): Subpath[] | null {
  if (node.type === "group") return null;
  if (node.type === "text") return ctx.layouts.get(node.id)?.outline ?? null;
  return nodeToSubpaths(node);
}

function hexAndAlpha(c: Color): { hex: string; alpha: number } {
  const r = c.space === "cmyk" ? cmykToRgb(c) : c;
  const h = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0");
  return { hex: `#${h(r.r)}${h(r.g)}${h(r.b)}`, alpha: r.a };
}

/** Builds a native SVG `<filter>` representing `fx` in mm user units, and returns its id. */
function pushSvgEffectFilter(nodeId: string, fx: NodeEffects, ctx: Ctx): string {
  const id = `fx-${esc(nodeId)}`;
  const prims: string[] = [];
  let cur = "SourceGraphic";

  // 1. Color adjustments
  if (isColorAdjustActive(fx.colorAdjust)) {
    const ca = fx.colorAdjust;
    if (ca.saturation !== 0) {
      const sat = Math.max(0, 1 + ca.saturation / 100);
      prims.push(`<feColorMatrix in="${cur}" type="saturate" values="${num(sat)}" result="fx_sat"/>`);
      cur = "fx_sat";
    }
    if (ca.grayscale > 0) {
      const sat = Math.max(0, 1 - ca.grayscale / 100);
      prims.push(`<feColorMatrix in="${cur}" type="saturate" values="${num(sat)}" result="fx_gray"/>`);
      cur = "fx_gray";
    }
    if (ca.brightness !== 0 || ca.contrast !== 0) {
      const b = Math.max(0, 1 + ca.brightness / 100);
      const c = Math.max(0, 1 + ca.contrast / 100);
      const slope = b * c;
      const intercept = 0.5 * (1 - c);
      prims.push(
        `<feComponentTransfer in="${cur}" result="fx_bc">` +
          `<feFuncR type="linear" slope="${num(slope)}" intercept="${num(intercept)}"/>` +
          `<feFuncG type="linear" slope="${num(slope)}" intercept="${num(intercept)}"/>` +
          `<feFuncB type="linear" slope="${num(slope)}" intercept="${num(intercept)}"/>` +
          `</feComponentTransfer>`,
      );
      cur = "fx_bc";
    }
  }

  // 2. Contour outline (approximate rounded dilation using morphology + blur + alpha threshold)
  if (isOutlineActive(fx.outline)) {
    const ol = fx.outline;
    const baseRef = cur;
    const layers: string[] = [];
    const outerR = ol.distance + ol.width;
    if (ol.width > 0 && ol.color.a > 0) {
      const { hex, alpha } = hexAndAlpha(ol.color);
      prims.push(`<feMorphology in="${baseRef}" operator="dilate" radius="${num(outerR)}" result="fx_ol_out"/>`);
      if (ol.distance > 0) {
        prims.push(`<feMorphology in="${baseRef}" operator="dilate" radius="${num(ol.distance)}" result="fx_ol_in"/>`);
        prims.push(`<feComposite in="fx_ol_out" in2="fx_ol_in" operator="out" result="fx_ol_ring"/>`);
      } else {
        prims.push(`<feComposite in="fx_ol_out" in2="${baseRef}" operator="over" result="fx_ol_ring"/>`);
      }
      prims.push(`<feFlood flood-color="${hex}" flood-opacity="${num(alpha)}" result="fx_ol_col"/>`);
      prims.push(`<feComposite in="fx_ol_col" in2="fx_ol_ring" operator="in" result="fx_ol_stroke"/>`);
      layers.push("fx_ol_stroke");
    }
    if (ol.fill && ol.fill.a > 0) {
      const { hex, alpha } = hexAndAlpha(ol.fill);
      if (ol.distance > 0) {
        prims.push(`<feMorphology in="${baseRef}" operator="dilate" radius="${num(ol.distance)}" result="fx_ol_fillmask"/>`);
      } else {
        prims.push(`<feComposite in="${baseRef}" in2="${baseRef}" operator="over" result="fx_ol_fillmask"/>`);
      }
      prims.push(`<feFlood flood-color="${hex}" flood-opacity="${num(alpha)}" result="fx_ol_fcol"/>`);
      prims.push(`<feComposite in="fx_ol_fcol" in2="fx_ol_fillmask" operator="in" result="fx_ol_fill"/>`);
      layers.push("fx_ol_fill");
    }
    layers.push(baseRef);
    prims.push(`<feMerge result="fx_outlined">${layers.map((l) => `<feMergeNode in="${l}"/>`).join("")}</feMerge>`);
    cur = "fx_outlined";
  }

  // 3. Gaussian blur
  if (isBlurActive(fx.blur)) {
    prims.push(`<feGaussianBlur in="${cur}" stdDeviation="${num(fx.blur.radius)}" result="fx_blur"/>`);
    cur = "fx_blur";
  }

  // 4. Outer glow & Drop shadow
  const hasGlow = isOuterGlowActive(fx.outerGlow);
  const hasShadow = isDropShadowActive(fx.dropShadow);
  if (hasGlow || hasShadow) {
    const contentRef = cur;
    const mergeNodes: string[] = [];
    if (hasShadow) {
      const s = fx.dropShadow!;
      const { hex, alpha } = hexAndAlpha(s.color);
      prims.push(`<feOffset in="${contentRef}" dx="${num(s.offsetX)}" dy="${num(s.offsetY)}" result="fx_sh_off"/>`);
      prims.push(`<feGaussianBlur in="fx_sh_off" stdDeviation="${num(s.blur)}" result="fx_sh_blur"/>`);
      prims.push(`<feFlood flood-color="${hex}" flood-opacity="${num(alpha)}" result="fx_sh_col"/>`);
      prims.push(`<feComposite in="fx_sh_col" in2="fx_sh_blur" operator="in" result="fx_shadow"/>`);
      mergeNodes.push("fx_shadow");
    }
    if (hasGlow) {
      const gl = fx.outerGlow!;
      const { hex, alpha } = hexAndAlpha(gl.color);
      let glowSrc = contentRef;
      if (gl.spread > 0) {
        prims.push(`<feMorphology in="${glowSrc}" operator="dilate" radius="${num(gl.spread)}" result="fx_gl_sp"/>`);
        glowSrc = "fx_gl_sp";
      }
      prims.push(`<feGaussianBlur in="${glowSrc}" stdDeviation="${num(gl.blur)}" result="fx_gl_blur"/>`);
      prims.push(`<feFlood flood-color="${hex}" flood-opacity="${num(alpha)}" result="fx_gl_col"/>`);
      prims.push(`<feComposite in="fx_gl_col" in2="fx_gl_blur" operator="in" result="fx_glow"/>`);
      mergeNodes.push("fx_glow");
    }
    mergeNodes.push(contentRef);
    prims.push(`<feMerge result="fx_final">${mergeNodes.map((n) => `<feMergeNode in="${n}"/>`).join("")}</feMerge>`);
  }

  ctx.defs.push(
    `<filter id="${id}" x="-50%" y="-50%" width="200%" height="200%" color-interpolation-filters="sRGB">${prims.join("")}</filter>`,
  );
  return id;
}

function renderNodeBody(node: SceneNode, ctx: Ctx): string {
  switch (node.type) {
    case "group":
      return renderGroup(node, ctx);
    case "reference": {
      if (!ctx.opts.includeReferences) return "";
      const d = toSvgPathData(nodeToSubpaths(node));
      return (
        `<path d="${d}" fill="none" stroke="rgba(128,128,128,1)" stroke-width="0.25" stroke-dasharray="2 2"` +
        `${xformAttrs(node)}/>`
      );
    }
    case "image": {
      const bytes = ctx.opts.assets.get(node.asset);
      if (!bytes) throw new ExportError("MISSING_ASSET", `no bytes for asset "${node.asset}"`);
      const mime = ctx.doc.assets[node.asset]?.mime ?? "application/octet-stream";
      return (
        `<image href="data:${esc(mime)};base64,${encodeBase64(bytes)}" width="${num(node.width)}" ` +
        `height="${num(node.height)}" preserveAspectRatio="none"${xformAttrs(node)}/>`
      );
    }
    default: {
      const outline = outlineOf(node, ctx);
      if (!outline) return "";
      if (node.type === "text" && node.mode === "box") {
        const id = `clip-text-${esc(node.id)}`;
        ctx.defs.push(`<clipPath id="${id}"><rect width="${num(node.width)}" height="${num(node.height)}"/></clipPath>`);
        return `<g${xformAttrs(node)} clip-path="url(#${id})"><path d="${toSvgPathData(outline)}"${styleAttrs(node.style, node.id, ctx)}/></g>`;
      }
      return `<path d="${toSvgPathData(outline)}"${styleAttrs(node.style, node.id, ctx)}${xformAttrs(node)}/>`;
    }
  }
}

function renderNode(node: SceneNode, ctx: Ctx): string {
  if (!node.visible) return "";
  if (hasActiveEffects(node)) {
    const raster = ctx.opts.effectRasters?.get(node.id);
    if (raster) {
      const op = node.opacity !== 1 ? ` opacity="${num(node.opacity)}"` : "";
      const b = raster.bounds;
      return (
        `<image href="data:image/png;base64,${encodeBase64(raster.png)}" x="${num(b.x)}" y="${num(b.y)}" ` +
        `width="${num(b.width)}" height="${num(b.height)}" preserveAspectRatio="none"${op}/>`
      );
    }
    const body = renderNodeBody(node, ctx);
    if (!body) return "";
    const filterId = pushSvgEffectFilter(node.id, node.effects!, ctx);
    return `<g filter="url(#${filterId})">${body}</g>`;
  }
  return renderNodeBody(node, ctx);
}

function renderGroup(g: GroupNode, ctx: Ctx): string {
  let kids = g.children;
  let clipAttr = "";
  if (g.clip && kids.length > 0) {
    const mask = kids[0]!;
    kids = kids.slice(1);
    const outline = outlineOf(mask, ctx);
    if (outline) {
      const m = fromTransform(mask.transform);
      const t = isIdentity(m) ? "" : ` transform="matrix(${m.map(num).join(" ")})"`;
      const id = `clip-${esc(g.id)}`;
      ctx.defs.push(`<clipPath id="${id}"><path d="${toSvgPathData(outline)}"${t}/></clipPath>`);
      clipAttr = ` clip-path="url(#${id})"`;
    }
  }
  return `<g${xformAttrs(g)}${clipAttr}>${kids.map((k) => renderNode(k, ctx)).join("")}</g>`;
}

function checkText(node: SceneNode, layouts: Map<string, TextLayout>): void {
  if (node.type !== "text" || layouts.has(node.id) || node.content.trim() === "") return;
  const { family, weight, style } = node.font;
  throw new ExportError("MISSING_FONT", `${family} ${weight} ${style} for text node "${node.id}"`);
}

function checkTextIn(nodes: readonly SceneNode[], layouts: Map<string, TextLayout>): void {
  for (const n of nodes) {
    if (!n.visible) continue;
    if (n.type === "group") {
      // A clip mask is used even when hidden: without its layout the group would print unclipped.
      if (n.clip && n.children[0]) checkText(n.children[0], layouts);
      checkTextIn(n.children, layouts);
    } else checkText(n, layouts);
  }
}

/**
 * Throws ExportError("MISSING_FONT") when text that would print has no layout: a visible text
 * node (in a visible layer and group), or a clip mask, whose resolved content is not blank but
 * whose font is not in the library (or no library was given). Silent omission is never allowed.
 */
export function assertTextLaidOut(resolved: VectorDocument, layouts: Map<string, TextLayout>): void {
  for (const layer of resolved.layers) if (layer.visible) checkTextIn(layer.children, layouts);
}

/**
 * Renders the resolved document as SVG (mm user units, text as outlines).
 *
 * Throws ExportError: MISSING_ASSET / UNSUPPORTED_ASSET for image bytes, MISSING_FONT for printable
 * text whose font can't be matched. Other resolve issues (missing_variable, type_mismatch,
 * text_overflow) are not export errors: get them from `resolveDocument(doc, fonts).issues`.
 */
export function exportSvg(doc: VectorDocument, opts: ExportOptions): string {
  const { doc: resolved, layouts } = resolveDocument(doc, opts.fonts);
  assertTextLaidOut(resolved, layouts);
  const ctx: Ctx = { opts, doc: resolved, layouts, defs: [] };
  const body = resolved.layers
    .filter((l) => l.visible)
    .map((l) => `<g${blendStyleAttr(l.blendMode, true)}>${l.children.map((n) => renderNode(n, ctx)).join("")}</g>`)
    .join("");
  const id = opts.artboards?.[0];
  const art = id === undefined ? resolved.artboards[0]! : resolved.artboards.find((a) => a.id === id);
  if (!art) throw new ExportError("INVALID_ARTBOARD", id);
  // Crop marks are PDF-only: an SVG with bleed is the artboard plus its bleed.
  const m = outputMargins(resolved, { includeBleed: opts.includeBleed === true });
  const w = art.width + m.left + m.right;
  const h = art.height + m.top + m.bottom;
  const defs = ctx.defs.length > 0 ? `<defs>${ctx.defs.join("")}</defs>` : "";
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${num(w)}mm" height="${num(h)}mm" ` +
    `viewBox="${num(art.x - m.left)} ${num(art.y - m.top)} ${num(w)} ${num(h)}">${defs}${body}</svg>`
  );
}
