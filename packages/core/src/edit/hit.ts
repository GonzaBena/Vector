import { fittedImageFrame, nodeBounds, nodeWorldMatrix, type Box } from "../geometry/bounds";
import { applyToPoint, type Matrix } from "../geometry/matrix";
import { nodeToSubpaths, transformSubpaths, type Subpath } from "../geometry/shapes";
import type { GroupNode, Point, SceneNode, TextNode, VectorDocument } from "../model/types";
import { findNode } from "../model/tree";

type Measure = (n: TextNode) => Box;
type Poly = Point[];

const STEPS = 16;

/** Flattens world-space subpaths into polylines; cubics become 16 segments. */
function flatten(subpaths: Subpath[]): { pts: Poly; closed: boolean }[] {
  const out: { pts: Poly; closed: boolean }[] = [];
  for (const sub of subpaths) {
    const pts: Poly = [];
    let closed = false;
    let cx = 0;
    let cy = 0;
    for (const seg of sub) {
      if (seg.type === "Z") {
        closed = true;
        continue;
      }
      if (seg.type === "C") {
        for (let i = 1; i <= STEPS; i++) {
          const t = i / STEPS;
          const u = 1 - t;
          pts.push({
            x: u * u * u * cx + 3 * u * u * t * seg.x1 + 3 * u * t * t * seg.x2 + t * t * t * seg.x,
            y: u * u * u * cy + 3 * u * u * t * seg.y1 + 3 * u * t * t * seg.y2 + t * t * t * seg.y,
          });
        }
      } else pts.push({ x: seg.x, y: seg.y });
      cx = seg.x;
      cy = seg.y;
    }
    if (pts.length) out.push({ pts, closed });
  }
  return out;
}

/** Nonzero winding of p over all polylines (each implicitly closed). */
function insideNonzero(polys: Poly[], p: Point): boolean {
  let wn = 0;
  for (const pts of polys) {
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i]!;
      const b = pts[(i + 1) % pts.length]!;
      const cross = (b.x - a.x) * (p.y - a.y) - (p.x - a.x) * (b.y - a.y);
      if (a.y <= p.y) {
        if (b.y > p.y && cross > 0) wn++;
      } else if (b.y <= p.y && cross < 0) wn--;
    }
  }
  return wn !== 0;
}

function distToSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function distToOutline(lines: { pts: Poly; closed: boolean }[], p: Point): number {
  let best = Infinity;
  for (const { pts, closed } of lines) {
    if (pts.length === 1) best = Math.min(best, Math.hypot(p.x - pts[0]!.x, p.y - pts[0]!.y));
    const n = closed ? pts.length : pts.length - 1;
    for (let i = 0; i < n; i++) best = Math.min(best, distToSegment(p, pts[i]!, pts[(i + 1) % pts.length]!));
  }
  return best;
}


function boxHit(world: Matrix, b: Box, p: Point): boolean {
  const corners: Poly = [
    { x: b.x, y: b.y }, { x: b.x + b.width, y: b.y },
    { x: b.x + b.width, y: b.y + b.height }, { x: b.x, y: b.y + b.height },
  ].map((c) => applyToPoint(world, c));
  return insideNonzero([corners], p);
}

function textHit(doc: VectorDocument, node: TextNode, p: Point, measureText?: Measure): boolean {
  const world = nodeWorldMatrix(doc, node.id);
  if (node.mode === "box") {
    return boxHit(world, { x: 0, y: 0, width: node.width, height: node.height }, p);
  }
  const b = measureText ? measureText(node) : { x: 0, y: 0, width: node.width, height: node.height };
  return boxHit(world, b, p);
}

function leafHit(doc: VectorDocument, node: Exclude<SceneNode, { type: "group" | "text" }>, p: Point, tol: number): boolean {
  let effective: Exclude<SceneNode, { type: "group" | "text" }> = node;
  if (node.type === "image") {
    const found = findNode(doc, node.id);
    const fit = found ? fittedImageFrame(doc.assets, node, found.parent) : null;
    if (fit) effective = { ...node, width: fit.width, height: fit.height };
  }
  const world = flatten(transformSubpaths(nodeToSubpaths(effective), nodeWorldMatrix(doc, node.id)));
  const { fill, stroke } = node.style;
  const solid = node.type === "image" || node.type === "reference";
  if ((fill || solid) && insideNonzero(world.map((l) => l.pts), p)) return true;
  if (solid) return false;
  return distToOutline(world, p) <= tol + (stroke ? stroke.width / 2 : 0);
}

function nodeHit(doc: VectorDocument, node: SceneNode, p: Point, tol: number, measureText?: Measure): boolean {
  if (!node.visible) return false;
  switch (node.type) {
    case "text":
      return textHit(doc, node, p, measureText);
    case "group": {
      const [first, ...rest] = node.children;
      if (node.clip) {
        if (!first) return false;
        if (maskOutlineHit(doc, first, p, tol)) return true;
        if (!maskHit(doc, first, p, measureText)) return false;
        return rest.some((c) => nodeHit(doc, c, p, tol, measureText));
      }
      return node.children.some((c) => nodeHit(doc, c, p, tol, measureText));
    }
    default:
      return leafHit(doc, node, p, tol);
  }
}

/** Inside the mask's area (its fill region, regardless of style). */
function maskHit(doc: VectorDocument, mask: SceneNode, p: Point, measureText?: Measure): boolean {
  if (mask.type === "text") return textHit(doc, mask, p, measureText);
  if (mask.type === "group") return mask.children.some((c) => maskHit(doc, c, p, measureText));
  const polys = flatten(transformSubpaths(nodeToSubpaths(mask), nodeWorldMatrix(doc, mask.id)));
  return insideNonzero(polys.map((l) => l.pts), p);
}

/** Within tolerance (plus half the stroke width) of the mask's contour, inside or outside. */
function maskOutlineHit(doc: VectorDocument, mask: SceneNode, p: Point, tol: number): boolean {
  if (mask.type === "text" || mask.type === "group") return false;
  const m = nodeWorldMatrix(doc, mask.id);
  const scale = (Math.hypot(m[0], m[1]) + Math.hypot(m[2], m[3])) / 2; // stroke width is local, distance is page space
  const lines = flatten(transformSubpaths(nodeToSubpaths(mask), m));
  return distToOutline(lines, p) <= tol + (mask.style.stroke ? (mask.style.stroke.width * scale) / 2 : 0);
}

/**
 * Whether the node may be selected and edited: it exists and neither it nor any ancestor (group or
 * layer) is locked. Hidden nodes are editable; only picking on the canvas skips them (isSelectable).
 */
export function isEditable(doc: VectorDocument, id: string): boolean {
  let found = findNode(doc, id);
  if (!found) return false;
  for (;;) {
    if (found.node.locked || found.parent.locked) return false;
    const up = findNode(doc, found.parent.id);
    if (!up) return true; // parent is a layer
    found = up;
  }
}

/** False when the node or any ancestor (group or layer) is hidden or locked: what the canvas can pick. */
export function isSelectable(doc: VectorDocument, id: string): boolean {
  let found = findNode(doc, id);
  if (!found) return false;
  for (;;) {
    if (!found.node.visible || found.node.locked) return false;
    const parent = found.parent;
    if (!parent.visible || parent.locked) return false;
    const up = findNode(doc, parent.id);
    if (!up) return true; // parent is a layer
    found = up;
  }
}

export interface ScopeOptions {
  /** Id of a group: pick its direct children instead of layer children. */
  scope?: string;
}

/** The scope group when it exists, is a group and is itself pickable (not hidden or locked, nor inside such). */
function scopeGroup(doc: VectorDocument, scope: string): GroupNode | null {
  const n = findNode(doc, scope)?.node;
  return n?.type === "group" && isSelectable(doc, scope) ? n : null;
}

/**
 * Ids of every selectable object under p, topmost first: layer children, or with `opts.scope` (a
 * group id) the direct children of that group (nothing outside the group is considered).
 * `firstOnly` stops at the topmost.
 */
function hitsAt(
  doc: VectorDocument,
  p: Point,
  tolerance: number,
  measureText: Measure | undefined,
  opts: ScopeOptions,
  firstOnly: boolean,
): string[] {
  const out: string[] = [];
  if (opts.scope !== undefined) {
    const g = scopeGroup(doc, opts.scope);
    if (!g) return out;
    const [first] = g.children;
    if (g.clip && first) {
      if (!first.locked && maskOutlineHit(doc, first, p, tolerance)) {
        out.push(first.id);
        if (firstOnly) return out;
      }
      const inside = maskHit(doc, first, p, measureText);
      for (let i = g.children.length - 1; i > 0 && inside; i--) {
        const node = g.children[i]!;
        if (!node.locked && nodeHit(doc, node, p, tolerance, measureText)) {
          out.push(node.id);
          if (firstOnly) return out;
        }
      }
      if (inside && !first.locked && !out.includes(first.id)) out.push(first.id);
      return out;
    }
    for (let i = g.children.length - 1; i >= 0; i--) {
      const node = g.children[i]!;
      if (node.locked) continue;
      if (nodeHit(doc, node, p, tolerance, measureText)) {
        out.push(node.id);
        if (firstOnly) return out;
      }
    }
    return out;
  }
  for (let l = doc.layers.length - 1; l >= 0; l--) {
    const layer = doc.layers[l]!;
    if (!layer.visible || layer.locked) continue;
    for (let i = layer.children.length - 1; i >= 0; i--) {
      const node = layer.children[i]!;
      if (node.locked) continue;
      if (nodeHit(doc, node, p, tolerance, measureText)) {
        out.push(node.id);
        if (firstOnly) return out;
      }
    }
  }
  return out;
}

/**
 * Id of the topmost selectable object under p: the layer child, or with `opts.scope` (a group id)
 * the direct child of that group (nothing outside the group is considered).
 */
export function hitTest(
  doc: VectorDocument,
  p: Point,
  tolerance: number,
  measureText?: Measure,
  opts: ScopeOptions = {},
): string | null {
  return hitsAt(doc, p, tolerance, measureText, opts, true)[0] ?? null;
}

/** Every selectable object under p (same rules as `hitTest`), topmost first. */
export function hitTestAll(
  doc: VectorDocument,
  p: Point,
  tolerance: number,
  measureText?: Measure,
  opts: ScopeOptions = {},
): string[] {
  return hitsAt(doc, p, tolerance, measureText, opts, false);
}

/** Selectable ids whose bounds lie entirely inside box, in document order (children of `opts.scope` when given). */
export function nodesInBox(doc: VectorDocument, box: Box, measureText?: Measure, opts: ScopeOptions = {}): string[] {
  let candidates: SceneNode[];
  if (opts.scope !== undefined) candidates = scopeGroup(doc, opts.scope)?.children ?? [];
  else candidates = doc.layers.flatMap((l) => l.children);
  const out: string[] = [];
  for (const node of candidates) {
    if (!isSelectable(doc, node.id)) continue;
    const b = nodeBounds(doc, node.id, measureText);
    if (!b) continue;
    if (b.x >= box.x && b.y >= box.y && b.x + b.width <= box.x + box.width && b.y + b.height <= box.y + box.height) out.push(node.id);
  }
  return out;
}
