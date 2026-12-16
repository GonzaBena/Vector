import { toCssColor } from "../color";
import { fromTransform, IDENTITY, type Matrix } from "../geometry/matrix";
import { nodeToSubpaths, type Subpath } from "../geometry/shapes";
import { toSvgPathData } from "../geometry/svgpath";
import type { GroupNode, SceneNode, Stroke, Style, VectorDocument } from "../model/types";
import type { FontLibrary } from "../text/fonts";
import type { TextLayout } from "../text/layout";
import { encodeBase64 } from "../util/base64";
import { resolveDocument } from "../variables/resolve";

export type ExportOptions = {
  /** Asset bytes keyed by asset id. */
  assets: Map<string, Uint8Array>;
  fonts?: FontLibrary;
  /** Draw reference nodes as dashed placeholders. Default false. */
  includeReferences?: boolean;
};

export type ExportErrorCode = "MISSING_ASSET" | "UNSUPPORTED_ASSET" | "MISSING_FONT";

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

function xformAttrs(node: SceneNode): string {
  const m = fromTransform(node.transform);
  let s = "";
  if (!isIdentity(m)) s += ` transform="matrix(${m.map(num).join(" ")})"`;
  if (node.opacity !== 1) s += ` opacity="${num(node.opacity)}"`;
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
  let out =
    ` stroke="${esc(toCssColor(s.color))}" stroke-width="${num(s.width)}"` +
    ` stroke-linecap="${s.cap}" stroke-linejoin="${s.join}"`;
  if (s.join === "miter") out += ` stroke-miterlimit="${MITER_LIMIT}"`;
  if (isDashed(s.dash)) out += ` stroke-dasharray="${s.dash.map(num).join(" ")}"`;
  return out;
}

function styleAttrs(style: Style): string {
  const fill = style.fill ? esc(toCssColor(style.fill)) : "none";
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

function renderNode(node: SceneNode, ctx: Ctx): string {
  if (!node.visible) return "";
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
        return `<g${xformAttrs(node)} clip-path="url(#${id})"><path d="${toSvgPathData(outline)}"${styleAttrs(node.style)}/></g>`;
      }
      return `<path d="${toSvgPathData(outline)}"${styleAttrs(node.style)}${xformAttrs(node)}/>`;
    }
  }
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
    .map((l) => `<g>${l.children.map((n) => renderNode(n, ctx)).join("")}</g>`)
    .join("");
  const { width: w, height: h } = resolved.page;
  const defs = ctx.defs.length > 0 ? `<defs>${ctx.defs.join("")}</defs>` : "";
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${num(w)}mm" height="${num(h)}mm" ` +
    `viewBox="0 0 ${num(w)} ${num(h)}">${defs}${body}</svg>`
  );
}
