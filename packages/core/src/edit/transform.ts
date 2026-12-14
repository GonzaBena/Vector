import type { Command } from "../commands/types";
import { nodeWorldMatrix, subpathsBounds, type Box } from "../geometry/bounds";
import { applyToPoint, fromTransform, IDENTITY, multiply, type Matrix } from "../geometry/matrix";
import { nodeToSubpaths, transformSubpaths } from "../geometry/shapes";
import type { Found } from "../model/tree";
import type { Point, SceneNode, TextNode, VectorDocument } from "../model/types";
import { pageDeltaIn, parentMatrix, safeInvert, topmost } from "./common";

export type Handle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";
type Measure = (n: TextNode) => Box;
export type ResizeOptions = { keepRatio?: boolean; fromCenter?: boolean; measureText?: Measure };

// A scale factor of exactly 0 would make the node's matrix singular and impossible to edit again.
const MIN_SCALE = 1e-6;

function union(a: Box | null, b: Box | null): Box | null {
  if (!a) return b;
  if (!b) return a;
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y };
}

function pointsBox(pts: Point[]): Box {
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

/** Geometric box (no stroke) of `node`'s content mapped by `m` (node-local → target frame). */
function contentBox(node: SceneNode, m: Matrix, measureText?: Measure): Box | null {
  switch (node.type) {
    case "group": {
      const kids = node.clip ? node.children.slice(0, 1) : node.children.filter((c) => c.visible);
      let box: Box | null = null;
      for (const c of kids) box = union(box, contentBox(c, multiply(m, fromTransform(c.transform)), measureText));
      return box;
    }
    case "text": {
      // Same fallback as hit testing: without a measurer, the node's declared box.
      const b = measureText ? measureText(node) : { x: 0, y: 0, width: node.width, height: node.height };
      const corners = [
        { x: b.x, y: b.y }, { x: b.x + b.width, y: b.y },
        { x: b.x + b.width, y: b.y + b.height }, { x: b.x, y: b.y + b.height },
      ];
      return pointsBox(corners.map((p) => applyToPoint(m, p)));
    }
    default:
      return subpathsBounds(transformSubpaths(nodeToSubpaths(node), m));
  }
}

function normalizeAngle(deg: number): number {
  const r = ((deg % 360) + 360) % 360;
  return (r > 180 ? r - 360 : r) + 0; // + 0 turns -0 into 0
}

/**
 * One object: its local (unrotated) box, its world angle, and its world matrix (map the box's
 * corners with it to draw the handles in page space). Several: union of page bounds, IDENTITY.
 */
export function selectionBox(
  doc: VectorDocument,
  ids: string[],
  measureText?: Measure,
): { box: Box; rotation: number; matrix: Matrix } | null {
  const found = topmost(doc, ids);
  const only = found[0];
  if (found.length === 1 && only) {
    const box = contentBox(only.node, IDENTITY, measureText);
    if (!box) return null;
    const matrix = nodeWorldMatrix(doc, only.node.id);
    return { box, rotation: normalizeAngle((Math.atan2(matrix[1], matrix[0]) * 180) / Math.PI), matrix };
  }
  let box: Box | null = null;
  for (const f of found) box = union(box, contentBox(f.node, nodeWorldMatrix(doc, f.node.id), measureText));
  return box && { box, rotation: 0, matrix: IDENTITY };
}

/** Moves each object by (dx, dy) mm of page, expressed in its parent's frame. */
export function moveCommands(doc: VectorDocument, ids: string[], dx: number, dy: number): Command[] {
  const out: Command[] = [];
  for (const f of topmost(doc, ids)) {
    const d = pageDeltaIn(parentMatrix(doc, f), dx, dy);
    if (!d) continue;
    const t = f.node.transform;
    out.push({ type: "updateNode", id: f.node.id, patch: { transform: { x: t.x + d.x, y: t.y + d.y } } });
  }
  return out;
}

/** Scale factors and fixed point for dragging `handle` of `box` from `from` to `to` (all in one frame). */
function handleScale(box: Box, handle: Handle, from: Point, to: Point, opts: ResizeOptions) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const k = opts.fromCenter ? 2 : 1;
  const e = handle.endsWith("e");
  const w = handle.endsWith("w");
  const n = handle.startsWith("n");
  const s = handle.startsWith("s");
  let width = box.width;
  let height = box.height;
  if (e) width += k * dx;
  if (w) width -= k * dx;
  if (s) height += k * dy;
  if (n) height -= k * dy;
  // Crossing zero clamps to 0: no mirroring in 3a. A zero-size axis cannot be scaled.
  let sx = box.width > 0 ? Math.max(0, width) / box.width : 1;
  let sy = box.height > 0 ? Math.max(0, height) / box.height : 1;
  if (opts.keepRatio) {
    const horiz = e || w;
    const vert = n || s;
    const f = horiz && vert ? Math.max(sx, sy) : horiz ? sx : sy;
    sx = f;
    sy = f;
  }
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const fixed = opts.fromCenter
    ? { x: cx, y: cy }
    : { x: e ? box.x : w ? box.x + box.width : cx, y: s ? box.y : n ? box.y + box.height : cy };
  return { sx, sy, fixed };
}

/**
 * Patch that scales `node`'s local geometry by (sx, sy) around the local point `fixed`. The new
 * local frame is old·translate(fixed·(1−s))·[scale(s) | resized geometry], so its origin in the
 * parent frame is fromTransform(old)(fixed·(1−s)).
 */
function scalePatch(node: SceneNode, sx: number, sy: number, fixed: Point): Record<string, unknown> {
  const t = node.transform;
  switch (node.type) {
    case "line":
      return {
        points: node.points.map((p) => ({ x: fixed.x + (p.x - fixed.x) * sx, y: fixed.y + (p.y - fixed.y) * sy })),
      };
    case "rect":
    case "ellipse":
    case "image":
    case "reference": {
      const o = applyToPoint(fromTransform(t), { x: fixed.x * (1 - sx), y: fixed.y * (1 - sy) });
      return { width: node.width * sx, height: node.height * sy, transform: { x: o.x, y: o.y } };
    }
    default: {
      const fx = Math.max(sx, MIN_SCALE);
      const fy = Math.max(sy, MIN_SCALE);
      const o = applyToPoint(fromTransform(t), { x: fixed.x * (1 - fx), y: fixed.y * (1 - fy) });
      return { transform: { x: o.x, y: o.y, scaleX: t.scaleX * fx, scaleY: t.scaleY * fy } };
    }
  }
}

function resizeOne(doc: VectorDocument, f: Found, handle: Handle, from: Point, to: Point, opts: ResizeOptions): Command[] {
  const inv = safeInvert(nodeWorldMatrix(doc, f.node.id));
  const box = contentBox(f.node, IDENTITY, opts.measureText);
  if (!inv || !box) return [];
  const { sx, sy, fixed } = handleScale(box, handle, applyToPoint(inv, from), applyToPoint(inv, to), opts);
  return [{ type: "updateNode", id: f.node.id, patch: scalePatch(f.node, sx, sy, fixed) }];
}

/**
 * Each object keeps its rotation: its local axes are stretched by how much the page scaling
 * lengthens them (exact for 0/90/180/270° and for uniform scaling), and its local box center
 * follows the page scaling of the common box.
 */
function resizeMany(doc: VectorDocument, found: Found[], handle: Handle, from: Point, to: Point, opts: ResizeOptions): Command[] {
  const worlds = found.map((f) => nodeWorldMatrix(doc, f.node.id));
  let common: Box | null = null;
  for (const [i, f] of found.entries()) common = union(common, contentBox(f.node, worlds[i]!, opts.measureText));
  if (!common) return [];
  const { sx, sy, fixed } = handleScale(common, handle, from, to, opts);
  const out: Command[] = [];
  found.forEach((f, i) => {
    const W = worlds[i]!;
    const local = contentBox(f.node, IDENTITY, opts.measureText);
    const lenX = Math.hypot(W[0], W[1]);
    const lenY = Math.hypot(W[2], W[3]);
    if (!local || lenX === 0 || lenY === 0) return;
    const lx = Math.hypot(W[0] * sx, W[1] * sy) / lenX;
    const ly = Math.hypot(W[2] * sx, W[3] * sy) / lenY;
    const c = { x: local.x + local.width / 2, y: local.y + local.height / 2 };
    const a = applyToPoint(W, c);
    const d = pageDeltaIn(parentMatrix(doc, f), fixed.x + (a.x - fixed.x) * sx - a.x, fixed.y + (a.y - fixed.y) * sy - a.y);
    if (!d) return;
    const patch = scalePatch(f.node, lx, ly, c);
    const base = (patch.transform as { x: number; y: number } | undefined) ?? f.node.transform;
    patch.transform = { ...(patch.transform as object | undefined), x: base.x + d.x, y: base.y + d.y };
    out.push({ type: "updateNode", id: f.node.id, patch });
  });
  return out;
}

/**
 * Drag of a selection handle from `from` to `to` (page mm). One object resizes in its own frame
 * (its rotation is untouched); several scale relative to their common page box.
 */
export function resizeCommands(
  doc: VectorDocument,
  ids: string[],
  handle: Handle,
  from: Point,
  to: Point,
  opts: ResizeOptions = {},
): Command[] {
  const found = topmost(doc, ids);
  const only = found[0];
  if (found.length === 1 && only) return resizeOne(doc, only, handle, from, to, opts);
  return resizeMany(doc, found, handle, from, to, opts);
}

/** Rotates each object by `degrees` (clockwise, y down) around the page point `center`. */
export function rotateCommands(doc: VectorDocument, ids: string[], center: Point, degrees: number): Command[] {
  const rot = fromTransform({ x: 0, y: 0, rotation: degrees, scaleX: 1, scaleY: 1 });
  const around: Matrix = multiply(
    [1, 0, 0, 1, center.x, center.y],
    multiply(rot, [1, 0, 0, 1, -center.x, -center.y]),
  );
  const out: Command[] = [];
  for (const f of topmost(doc, ids)) {
    const invParent = safeInvert(parentMatrix(doc, f));
    if (!invParent) continue;
    // New origin: the page origin rotated around center, brought back to the parent's frame.
    const origin = applyToPoint(nodeWorldMatrix(doc, f.node.id), { x: 0, y: 0 });
    const o = applyToPoint(invParent, applyToPoint(around, origin));
    const rotation = normalizeAngle(f.node.transform.rotation + degrees);
    out.push({ type: "updateNode", id: f.node.id, patch: { transform: { x: o.x, y: o.y, rotation } } });
  }
  return out;
}
