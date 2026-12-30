import { fittedImageFrame } from "../geometry/bounds";
import type { Binding, GroupNode, ImageNode, Layer, SceneNode, Variable, VectorDocument } from "../model/types";
import { FontNotFoundError, type FontLibrary } from "../text/fonts";
import { layoutTextWithFont, type TextLayout } from "../text/layout";
import { interpolate } from "./interpolate";

export type ResolveIssue = {
  nodeId: string;
  kind: "missing_variable" | "type_mismatch" | "text_overflow" | "missing_font" | "font_substituted";
  detail: string;
};
export type ResolveOptions = {
  /** Fallback font library used when a text's family is missing (canvas only; never exporters). */
  fallbackFont?: FontLibrary;
};
export type ResolvedDocument = { doc: VectorDocument; issues: ResolveIssue[]; layouts: Map<string, TextLayout> };

type Ctx = {
  variables: Variable[];
  assets: VectorDocument["assets"];
  fonts: FontLibrary | undefined;
  fallbackFont: FontLibrary | undefined;
  issues: ResolveIssue[];
  layouts: Map<string, TextLayout>;
};

// The document is plain JSON data, so a JSON round-trip is a faithful deep copy.
const deepClone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/** Applies one binding to `node` in place, or returns the reason it could not be applied. */
export function applyBinding(node: SceneNode, b: Binding, v: Variable, assets: VectorDocument["assets"]): string | null {
  switch (b.property) {
    case "style.fill":
      if (v.type !== "color") return `expected color, got ${v.type}`;
      node.style.fill = { ...v.value };
      return null;
    case "style.stroke.color":
      if (v.type !== "color") return `expected color, got ${v.type}`;
      if (!node.style.stroke) return "node has no stroke";
      node.style.stroke.color = { ...v.value };
      return null;
    case "asset":
      if (v.type !== "image") return `expected image, got ${v.type}`;
      if (node.type !== "image") return `asset binding on ${node.type} node`;
      if (!Object.hasOwn(assets, v.value)) return "asset not found";
      if (assets[v.value]!.kind !== "image") return "asset is not an image";
      node.asset = v.value;
      return null;
  }
  if (v.type !== "number") return `expected number, got ${v.type}`;
  const n = v.value;
  if (!Number.isFinite(n)) return "value is not finite";
  switch (b.property) {
    case "transform.x":
      node.transform.x = n;
      return null;
    case "transform.y":
      node.transform.y = n;
      return null;
    case "transform.rotation":
      node.transform.rotation = n;
      return null;
    case "opacity":
      if (n < 0 || n > 1) return "opacity out of range [0, 1]";
      node.opacity = n;
      return null;
    case "radius":
      if (node.type !== "rect") return `radius binding on ${node.type} node`;
      if (n < 0) return "negative radius";
      node.radius = [n, n, n, n];
      return null;
    case "extrude.height":
    case "extrude.base": {
      if (node.type !== "rect" && node.type !== "ellipse" && node.type !== "path") return `${b.property} binding on ${node.type} node`;
      if (n < 0) return `negative ${b.property}`;
      const extrude = node.extrude ?? { height: 0, base: 0 };
      node.extrude = b.property === "extrude.height" ? { ...extrude, height: n } : { ...extrude, base: n };
      return null;
    }
    case "width":
    case "height":
      if (!("width" in node)) return `${b.property} binding on ${node.type} node`;
      if (n < 0) return `negative ${b.property}`;
      node[b.property] = n;
      return null;
  }
}

function applyBindings(node: SceneNode, ctx: Ctx): void {
  for (const b of node.bindings) {
    const v = ctx.variables.find((x) => x.name === b.variable);
    if (!v) {
      ctx.issues.push({ nodeId: node.id, kind: "missing_variable", detail: `${b.variable}: unknown variable (${b.property})` });
      continue;
    }
    const reason = applyBinding(node, b, v, ctx.assets);
    if (reason) ctx.issues.push({ nodeId: node.id, kind: "type_mismatch", detail: `${b.variable}: ${reason} (${b.property})` });
  }
}

/** Fits `img` (not the mask) of a clipping group to the local bounds of the group's mask. */
function fitImage(img: ImageNode, parent: GroupNode, ctx: Ctx): void {
  const frame = fittedImageFrame(ctx.assets, img, parent);
  if (!frame) return;
  img.width = frame.width;
  img.height = frame.height;
  img.transform = frame.transform;
}

function resolveText(node: SceneNode & { type: "text" }, ctx: Ctx): void {
  const r = interpolate(node.content, ctx.variables);
  node.content = r.text;
  for (const name of r.missing)
    ctx.issues.push({ nodeId: node.id, kind: "missing_variable", detail: `${name}: unknown variable in text` });
  for (const name of r.mismatched)
    ctx.issues.push({ nodeId: node.id, kind: "type_mismatch", detail: `${name}: color/image variable in text` });
  if (!ctx.fonts) return;
  let layout: TextLayout;
  try {
    const matched = ctx.fonts.match(node.font.family, node.font.weight, node.font.style);
    if (matched.substituted) {
      ctx.issues.push({
        nodeId: node.id,
        kind: "font_substituted",
        detail: `${node.font.family} ${node.font.weight} ${node.font.style}`,
      });
    }
    layout = layoutTextWithFont(node, node.content, matched.font);
  } catch (e) {
    if (e instanceof FontNotFoundError) {
      ctx.issues.push({ nodeId: node.id, kind: "missing_font", detail: `${e.family} ${e.weight} ${e.style}` });
      const fb = ctx.fallbackFont?.first();
      if (!fb) return;
      layout = layoutTextWithFont(node, node.content, fb.font);
    } else {
      throw e;
    }
  }
  ctx.layouts.set(node.id, layout);
  if (node.overflow === "shrink") node.font.size = layout.fontSize;
  if (layout.overflow)
    ctx.issues.push({ nodeId: node.id, kind: "text_overflow", detail: `text does not fit at ${layout.fontSize}pt` });
}

function resolveChildren(parent: Layer | GroupNode, ctx: Ctx): void {
  const kids = parent.children;
  for (let i = 0; i < kids.length; i++) {
    const node = kids[i]!;
    if (node.type === "reference") continue;
    applyBindings(node, ctx);
    if (node.type === "image" && "clip" in parent && parent.clip && i > 0) fitImage(node, parent, ctx);
    if (node.type === "text") resolveText(node, ctx);
    if (node.type === "group") resolveChildren(node, ctx);
  }
}

/** Returns a concrete copy of `doc` with variables applied; never mutates `doc` and never throws on data problems. */
export function resolveDocument(
  doc: VectorDocument,
  fonts?: FontLibrary,
  opts?: ResolveOptions,
): ResolvedDocument {
  const out = deepClone(doc);
  const ctx: Ctx = {
    variables: out.variables,
    assets: out.assets,
    fonts,
    fallbackFont: opts?.fallbackFont,
    issues: [],
    layouts: new Map(),
  };
  for (const layer of out.layers) resolveChildren(layer, ctx);
  return { doc: out, issues: ctx.issues, layouts: ctx.layouts };
}

type CachedResolution = {
  fonts: FontLibrary | undefined;
  fontsRevision: number | undefined;
  fallbackFont: FontLibrary | undefined;
  fallbackRevision: number | undefined;
  resolved: ResolvedDocument;
};
const resolutions = new WeakMap<VectorDocument, CachedResolution>();

/**
 * `resolveDocument`, reusing the last result while `doc` is the same object and the fonts did not
 * change. For redrawing: `doc` must never be mutated in place, and the result is shared, read-only.
 */
export function resolveDocumentCached(doc: VectorDocument, fonts?: FontLibrary, opts?: ResolveOptions): ResolvedDocument {
  const fallbackFont = opts?.fallbackFont;
  const hit = resolutions.get(doc);
  if (
    hit &&
    hit.fonts === fonts &&
    hit.fontsRevision === fonts?.revision &&
    hit.fallbackFont === fallbackFont &&
    hit.fallbackRevision === fallbackFont?.revision
  ) {
    return hit.resolved;
  }
  const resolved = resolveDocument(doc, fonts, opts);
  resolutions.set(doc, {
    fonts,
    fontsRevision: fonts?.revision,
    fallbackFont,
    fallbackRevision: fallbackFont?.revision,
    resolved,
  });
  return resolved;
}
