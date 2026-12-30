import { findNode, type Container } from "../model/tree";
import type { ImageNode, SceneNode, TextNode, Transform, VectorDocument } from "../model/types";
import { applyToPoint, fromTransform, IDENTITY, multiply, type Matrix } from "./matrix";
import { nodeToSubpaths, transformSubpaths, type Subpath } from "./shapes";

export type Box = { x: number; y: number; width: number; height: number };
export type ImageFrame = { width: number; height: number; transform: Transform };

/**
 * Effective local geometry of `img` when auto-fitted (`fit: "fill" | "fit"`) inside a clipping
 * group (`parent.clip && parent.children[0] !== img`). Returns null when `img` keeps its own
 * stored geometry (`fit: "keep"`, not clipped, mask is text/group, or asset lacks pixel size).
 */
export function fittedImageFrame(
  assets: VectorDocument["assets"],
  img: ImageNode,
  parent: Container,
): ImageFrame | null {
  if (img.fit === "keep") return null;
  if (!("clip" in parent) || !parent.clip) return null;
  const mask = parent.children[0];
  if (!mask || mask.id === img.id) return null;
  if (mask.type === "text" || mask.type === "group") return null;
  const asset = assets[img.asset];
  const aw = asset?.width;
  const ah = asset?.height;
  if (!aw || !ah) return null;
  const box = subpathsBounds(transformSubpaths(nodeToSubpaths(mask), fromTransform(mask.transform)));
  if (!box) return null;
  const sx = box.width / aw;
  const sy = box.height / ah;
  const s = img.fit === "fill" ? Math.max(sx, sy) : Math.min(sx, sy);
  const w = aw * s;
  const h = ah * s;
  return {
    width: w,
    height: h,
    transform: {
      x: box.x + (box.width - w) / 2,
      y: box.y + (box.height - h) / 2,
      rotation: 0,
      scaleX: 1,
      scaleY: 1,
    },
  };
}

// Roots in (0,1) of the derivative of a 1D cubic bezier.
export function cubicExtrema(p0: number, p1: number, p2: number, p3: number): number[] {
  const a = -p0 + 3 * p1 - 3 * p2 + p3;
  const b = 2 * (p0 - 2 * p1 + p2);
  const c = p1 - p0;
  const ts: number[] = [];
  if (Math.abs(a) < 1e-12) {
    if (Math.abs(b) > 1e-12) ts.push(-c / b);
  } else {
    const disc = b * b - 4 * a * c;
    if (disc >= 0) {
      const sq = Math.sqrt(disc);
      ts.push((-b + sq) / (2 * a), (-b - sq) / (2 * a));
    }
  }
  return ts.filter((t) => t > 0 && t < 1);
}

const at = (p0: number, p1: number, p2: number, p3: number, t: number) => {
  const u = 1 - t;
  return u * u * u * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t * p3;
};

/** Exact bounds: cubic extrema come from the roots of the derivative. */
export function subpathsBounds(s: Subpath[]): Box | null {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const add = (x: number, y: number) => {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  };
  for (const sub of s) {
    let cx = 0, cy = 0;
    for (const seg of sub) {
      if (seg.type === "Z") continue;
      if (seg.type === "C") {
        add(seg.x, seg.y);
        for (const t of cubicExtrema(cx, seg.x1, seg.x2, seg.x)) add(at(cx, seg.x1, seg.x2, seg.x, t), at(cy, seg.y1, seg.y2, seg.y, t));
        for (const t of cubicExtrema(cy, seg.y1, seg.y2, seg.y)) add(at(cx, seg.x1, seg.x2, seg.x, t), at(cy, seg.y1, seg.y2, seg.y, t));
      } else add(seg.x, seg.y);
      cx = seg.x;
      cy = seg.y;
    }
  }
  if (minX === Infinity) return null;
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

function worldMatrixOf(doc: VectorDocument, id: string): Matrix {
  const found = findNode(doc, id);
  if (!found) throw new Error("NODE_NOT_FOUND");
  const parentM = found.parent.id && "transform" in found.parent ? worldMatrixOf(doc, found.parent.id) : IDENTITY;
  const fit = found.node.type === "image" ? fittedImageFrame(doc.assets, found.node, found.parent) : null;
  return multiply(parentM, fromTransform(fit ? fit.transform : found.node.transform));
}

/** Product of the node's own and all ancestor group transforms (layers have none). */
export function nodeWorldMatrix(doc: VectorDocument, id: string): Matrix {
  return worldMatrixOf(doc, id);
}

function union(a: Box | null, b: Box | null): Box | null {
  if (!a) return b;
  if (!b) return a;
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y };
}

function boundsOf(doc: VectorDocument, node: SceneNode, measureText?: (n: TextNode) => Box): Box | null {
  const world = worldMatrixOf(doc, node.id);
  if (node.type === "group") {
    if (node.clip) {
      const mask = node.children[0];
      return mask ? boundsOf(doc, mask, measureText) : null;
    }
    let box: Box | null = null;
    for (const c of node.children) if (c.visible) box = union(box, boundsOf(doc, c, measureText));
    return box;
  }
  if (node.type === "text") {
    const b =
      node.mode === "box"
        ? { x: 0, y: 0, width: node.width, height: node.height }
        : measureText
          ? measureText(node)
          : null;
    if (!b) return null;
    const pts = [
      { x: b.x, y: b.y }, { x: b.x + b.width, y: b.y },
      { x: b.x + b.width, y: b.y + b.height }, { x: b.x, y: b.y + b.height },
    ].map((p) => applyToPoint(world, p));
    const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
    const x = Math.min(...xs), y = Math.min(...ys);
    return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
  }
  if (node.type === "image") {
    const found = findNode(doc, node.id);
    const fit = found ? fittedImageFrame(doc.assets, node, found.parent) : null;
    const effective = fit ? { ...node, width: fit.width, height: fit.height } : node;
    return subpathsBounds(transformSubpaths(nodeToSubpaths(effective), world));
  }
  return subpathsBounds(transformSubpaths(nodeToSubpaths(node), world));
}

/** World-space geometric bounds (no stroke). Clip group = its mask (first child). */
export function nodeBounds(doc: VectorDocument, id: string, measureText?: (n: TextNode) => Box): Box | null {
  const found = findNode(doc, id);
  if (!found) throw new Error("NODE_NOT_FOUND");
  return boundsOf(doc, found.node, measureText);
}
