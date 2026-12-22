import { convertColor, rgb, type ColorMode } from "../color";
import { newId } from "./id";
import { layoutArtboards, type ArtboardLayoutSpec } from "./artboard-layout";
import type {
  Bleed,
  EllipseNode,
  GroupNode,
  ImageNode,
  Layer,
  LineNode,
  PathNode,
  RectNode,
  ReferenceNode,
  SceneNode,
  Stroke,
  Style,
  TextNode,
  VectorDocument,
} from "./types";

// Colors are built fresh on every call so no mutable defaults are shared.
function defaultStroke(mode: ColorMode): Stroke {
  return {
    color: convertColor(rgb(0, 0, 0), mode),
    width: 0.25,
    cap: "butt",
    join: "miter",
    dash: [],
  };
}

export function defaultStyle(kind: "shape" | "line" | "text", mode: ColorMode): Style {
  switch (kind) {
    case "shape":
      return { fill: convertColor(rgb(255, 255, 255), mode), stroke: defaultStroke(mode) };
    case "line":
      return { fill: null, stroke: defaultStroke(mode) };
    case "text":
      return { fill: convertColor(rgb(0, 0, 0), mode), stroke: null };
  }
}

function base(styleKind: "shape" | "line" | "text" | null, mode: ColorMode) {
  return {
    id: newId(),
    transform: { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 },
    opacity: 1,
    visible: true,
    locked: false,
    style: styleKind ? defaultStyle(styleKind, mode) : { fill: null, stroke: null },
    bindings: [],
  };
}

/** Returns a shallow copy without explicit `undefined` entries so defaults are never wiped out. */
function defined<T extends Record<string, unknown>>(p: T): Partial<T> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(p)) if (v !== undefined) out[k] = v;
  return out as Partial<T>;
}

export function createRect(p: Partial<RectNode> = {}, mode: ColorMode = "rgb"): RectNode {
  return {
    ...base("shape", mode),
    type: "rect",
    width: 10,
    height: 10,
    radius: [0, 0, 0, 0],
    ...defined(p),
  };
}

export function createEllipse(p: Partial<EllipseNode> = {}, mode: ColorMode = "rgb"): EllipseNode {
  return { ...base("shape", mode), type: "ellipse", width: 10, height: 10, ...defined(p) };
}

export function createLine(p: Partial<LineNode> = {}, mode: ColorMode = "rgb"): LineNode {
  return {
    ...base("line", mode),
    type: "line",
    points: [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
    ],
    ...defined(p),
  };
}

export function createPath(p: Partial<PathNode> = {}, mode: ColorMode = "rgb"): PathNode {
  return { ...base("shape", mode), type: "path", subpaths: [], ...defined(p) };
}

export function createText(p: Partial<TextNode> = {}, mode: ColorMode = "rgb"): TextNode {
  return {
    ...base("text", mode),
    type: "text",
    content: "",
    mode: "point",
    width: 50,
    height: 10,
    font: { family: "Noto Sans", weight: 400, style: "normal", size: 12 },
    lineHeight: 1.2,
    align: "left",
    overflow: "shrink",
    ...defined(p),
  };
}

export function createImage(
  asset: string,
  p: Partial<ImageNode> = {},
  mode: ColorMode = "rgb",
): ImageNode {
  return { ...base(null, mode), type: "image", asset, width: 10, height: 10, fit: "keep", ...defined(p) };
}

export function createReference(
  asset: string,
  p: Partial<ReferenceNode> = {},
  mode: ColorMode = "rgb",
): ReferenceNode {
  return {
    ...base(null, mode),
    type: "reference",
    asset,
    page: 1,
    width: 10,
    height: 10,
    ...defined(p),
  };
}

export function createGroup(children: SceneNode[] = [], p: Partial<GroupNode> = {}): GroupNode {
  return { ...base(null, "rgb"), type: "group", clip: false, children, ...defined(p) };
}

export function createLayer(name: string): Layer {
  return { id: newId(), name, visible: true, locked: false, children: [] };
}

export function createDocument(
  opts: { name?: string; width?: number; height?: number; colorMode?: ColorMode; bleed?: Bleed; artboards?: ArtboardLayoutSpec } = {},
): VectorDocument {
  const id = newId();
  const width = opts.width ?? 210;
  const height = opts.height ?? 297;
  return {
    formatVersion: 2,
    id,
    name: opts.name ?? "Sin título",
    page: { width, height },
    artboards: layoutArtboards(width, height, opts.artboards ?? { count: 1 }),
    ...(opts.bleed ? { bleed: { ...opts.bleed } } : {}),
    colorMode: opts.colorMode ?? "rgb",
    isTemplate: false,
    layers: [createLayer("Capa 1")],
    variables: [],
    assets: {},
    metadata: {},
  };
}
