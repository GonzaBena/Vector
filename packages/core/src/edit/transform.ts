import type { Command } from "../commands/types";
import { fittedImageFrame, nodeWorldMatrix, subpathsBounds, type Box } from "../geometry/bounds";
import { applyToPoint, fromTransform, IDENTITY, multiply, type Matrix } from "../geometry/matrix";
import { nodeToSubpaths, transformSubpaths } from "../geometry/shapes";
import type { Found } from "../model/tree";
import type { Point, SceneNode, TextNode, VectorDocument } from "../model/types";
import { pageDeltaIn, parentMatrix, safeInvert, topmost } from "./common";
import type { PageAnchor } from "./page";

export type Handle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";
type Measure = (n: TextNode) => Box;
export type ResizeOptions = {
  keepRatio?: boolean;
  fromCenter?: boolean;
  measureText?: Measure;
  /** When true, resizing a box text scales transform.scaleX/scaleY instead of resizing width/height. */
  scaleBoxText?: boolean;
};
export type ResizeToSizeOptions = {
  anchor?: PageAnchor;
  keepRatio?: boolean;
  measureText?: Measure;
  scaleBoxText?: boolean;
};

/** Fractions along a selection box's width/height for each of the 9 anchor points. */
export const ANCHOR_FRACTION: Record<PageAnchor, Point> = {
  nw: { x: 0, y: 0 },
  n: { x: 0.5, y: 0 },
  ne: { x: 1, y: 0 },
  w: { x: 0, y: 0.5 },
  center: { x: 0.5, y: 0.5 },
  e: { x: 1, y: 0.5 },
  sw: { x: 0, y: 1 },
  s: { x: 0.5, y: 1 },
  se: { x: 1, y: 1 },
};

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
      // Box texts use their declared frame; point texts use their measured layout (frame fallback).
      const b =
        node.mode === "box"
          ? { x: 0, y: 0, width: node.width, height: node.height }
          : measureText
            ? measureText(node)
            : { x: 0, y: 0, width: node.width, height: node.height };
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

function effectiveFound(doc: VectorDocument, f: Found): { node: SceneNode; fitted: boolean } {
  if (f.node.type !== "image") return { node: f.node, fitted: false };
  const fit = fittedImageFrame(doc.assets, f.node, f.parent);
  if (!fit) return { node: f.node, fitted: false };
  return {
    node: { ...f.node, width: fit.width, height: fit.height, transform: fit.transform },
    fitted: true,
  };
}

/**
 * When a user directly transforms an auto-fitted image (`fit: "fill" | "fit"` inside a clip mask),
 * bake its visual fitted geometry into the patch and switch to `fit: "keep"` so the edit takes
 * effect smoothly from what the user sees on screen instead of snapping back.
 */
function bakeFittedPatch(
  node: SceneNode,
  fitted: boolean,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  if (!fitted || node.type !== "image") return patch;
  return {
    width: node.width,
    height: node.height,
    ...patch,
    transform: { ...node.transform, ...(patch.transform as Record<string, unknown> | undefined) },
    fit: "keep",
  };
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
    const { node } = effectiveFound(doc, only);
    const box = contentBox(node, IDENTITY, measureText);
    if (!box) return null;
    const matrix = nodeWorldMatrix(doc, only.node.id);
    return { box, rotation: normalizeAngle((Math.atan2(matrix[1], matrix[0]) * 180) / Math.PI), matrix };
  }
  let box: Box | null = null;
  for (const f of found) {
    const { node } = effectiveFound(doc, f);
    box = union(box, contentBox(node, nodeWorldMatrix(doc, f.node.id), measureText));
  }
  return box && { box, rotation: 0, matrix: IDENTITY };
}

/** Moves each object by (dx, dy) mm of page, expressed in its parent's frame. */
export function moveCommands(doc: VectorDocument, ids: string[], dx: number, dy: number): Command[] {
  const out: Command[] = [];
  for (const f of topmost(doc, ids)) {
    const d = pageDeltaIn(parentMatrix(doc, f), dx, dy);
    if (!d) continue;
    const { node, fitted } = effectiveFound(doc, f);
    const t = node.transform;
    out.push({
      type: "updateNode",
      id: f.node.id,
      patch: bakeFittedPatch(node, fitted, { transform: { x: t.x + d.x, y: t.y + d.y } }),
    });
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
  // Crossing zero clamps to 0: no mirroring in 3a. A zero-size axis has no ratio (factor 1), but
  // `width`/`height` still carry the dragged size so width/height nodes can grow back from 0.
  let sx = box.width > 0 ? Math.max(0, width) / box.width : 1;
  let sy = box.height > 0 ? Math.max(0, height) / box.height : 1;
  if (opts.keepRatio) {
    const horiz = e || w;
    const vert = n || s;
    const f = horiz && vert ? Math.max(sx, sy) : horiz ? sx : sy;
    sx = f;
    sy = f;
  }
  width = box.width > 0 ? box.width * sx : Math.max(0, width);
  height = box.height > 0 ? box.height * sy : Math.max(0, height);
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const fixed = opts.fromCenter
    ? { x: cx, y: cy }
    : { x: e ? box.x : w ? box.x + box.width : cx, y: s ? box.y : n ? box.y + box.height : cy };
  // Where the fixed point sits along each axis of the box, as a fraction of its size.
  const anchor = opts.fromCenter
    ? { x: 0.5, y: 0.5 }
    : { x: e ? 0 : w ? 1 : 0.5, y: s ? 0 : n ? 1 : 0.5 };
  return { sx, sy, width, height, fixed, anchor };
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
  const { node, fitted } = effectiveFound(doc, f);
  const inv = safeInvert(nodeWorldMatrix(doc, f.node.id));
  const box = contentBox(node, IDENTITY, opts.measureText);
  if (!inv || !box) return [];
  const r = handleScale(box, handle, applyToPoint(inv, from), applyToPoint(inv, to), opts);
  const resizeFrame =
    node.type === "rect" ||
    node.type === "ellipse" ||
    node.type === "image" ||
    node.type === "reference" ||
    (node.type === "text" && node.mode === "box" && !opts.scaleBoxText);
  if (resizeFrame) {
    // Sizes taken directly (not as ratios), so a side clamped to 0 can grow again. The box starts
    // at local (0,0); its new min corner in the old local frame becomes the new origin.
    const o = applyToPoint(fromTransform(node.transform), {
      x: r.fixed.x - r.anchor.x * r.width,
      y: r.fixed.y - r.anchor.y * r.height,
    });
    return [{
      type: "updateNode",
      id: node.id,
      patch: bakeFittedPatch(node, fitted, { width: r.width, height: r.height, transform: { x: o.x, y: o.y } }),
    }];
  }
  return [{ type: "updateNode", id: node.id, patch: bakeFittedPatch(node, fitted, scalePatch(node, r.sx, r.sy, r.fixed)) }];
}

function scaleMany(
  doc: VectorDocument,
  found: Found[],
  worlds: Matrix[],
  sx: number,
  sy: number,
  fixed: Point,
  measureText?: Measure,
): Command[] {
  const out: Command[] = [];
  found.forEach((f, i) => {
    const W = worlds[i]!;
    const { node, fitted } = effectiveFound(doc, f);
    const local = contentBox(node, IDENTITY, measureText);
    const lenX = Math.hypot(W[0], W[1]);
    const lenY = Math.hypot(W[2], W[3]);
    if (!local || lenX === 0 || lenY === 0) return;
    const lx = Math.hypot(W[0] * sx, W[1] * sy) / lenX;
    const ly = Math.hypot(W[2] * sx, W[3] * sy) / lenY;
    const c = { x: local.x + local.width / 2, y: local.y + local.height / 2 };
    const a = applyToPoint(W, c);
    const d = pageDeltaIn(parentMatrix(doc, f), fixed.x + (a.x - fixed.x) * sx - a.x, fixed.y + (a.y - fixed.y) * sy - a.y);
    if (!d) return;
    const patch = scalePatch(node, lx, ly, c);
    const base = (patch.transform as { x: number; y: number } | undefined) ?? node.transform;
    patch.transform = { ...(patch.transform as object | undefined), x: base.x + d.x, y: base.y + d.y };
    out.push({ type: "updateNode", id: f.node.id, patch: bakeFittedPatch(node, fitted, patch) });
  });
  return out;
}

/**
 * Each object keeps its rotation: its local axes are stretched by how much the page scaling
 * lengthens them (exact for 0/90/180/270° and for uniform scaling), and its local box center
 * follows the page scaling of the common box.
 */
function resizeMany(doc: VectorDocument, found: Found[], handle: Handle, from: Point, to: Point, opts: ResizeOptions): Command[] {
  const worlds = found.map((f) => nodeWorldMatrix(doc, f.node.id));
  let common: Box | null = null;
  for (const [i, f] of found.entries()) {
    const { node } = effectiveFound(doc, f);
    common = union(common, contentBox(node, worlds[i]!, opts.measureText));
  }
  if (!common) return [];
  const { sx, sy, fixed } = handleScale(common, handle, from, to, opts);
  return scaleMany(doc, found, worlds, sx, sy, fixed, opts.measureText);
}

/**
 * Resizes the selection to exact page dimensions (mm) while keeping `opts.anchor` (default `"nw"`)
 * fixed in page space. When only one of `width` or `height` is provided and `opts.keepRatio` is
 * true, the other side scales proportionally.
 */
export function resizeToSizeCommands(
  doc: VectorDocument,
  ids: string[],
  target: { width?: number; height?: number },
  opts: ResizeToSizeOptions = {},
): Command[] {
  const found = topmost(doc, ids);
  if (found.length === 0) return [];
  const anchor = ANCHOR_FRACTION[opts.anchor ?? "nw"];
  const EPS = 1e-9;

  const resolveSizes = (curW: number, curH: number): { w: number; h: number } | null => {
    let w: number;
    let h: number;
    if (target.width !== undefined && target.height !== undefined) {
      w = Math.max(0, target.width);
      h = Math.max(0, target.height);
    } else if (target.width !== undefined) {
      w = Math.max(0, target.width);
      h = opts.keepRatio && curW > EPS ? curH * (w / curW) : curH;
    } else if (target.height !== undefined) {
      h = Math.max(0, target.height);
      w = opts.keepRatio && curH > EPS ? curW * (h / curH) : curW;
    } else {
      return null;
    }
    if (Math.abs(w - curW) < EPS && Math.abs(h - curH) < EPS) return null;
    return { w, h };
  };

  const only = found[0];
  if (found.length === 1 && only) {
    const { node, fitted } = effectiveFound(doc, only);
    const W = nodeWorldMatrix(doc, only.node.id);
    const box = contentBox(node, IDENTITY, opts.measureText);
    const scaleX = Math.hypot(W[0], W[1]);
    const scaleY = Math.hypot(W[2], W[3]);
    if (!box || scaleX === 0 || scaleY === 0) return [];
    const next = resolveSizes(box.width * scaleX, box.height * scaleY);
    if (!next) return [];
    const localW = next.w / scaleX;
    const localH = next.h / scaleY;
    const fixed = { x: box.x + anchor.x * box.width, y: box.y + anchor.y * box.height };
    const resizeFrame =
      node.type === "rect" ||
      node.type === "ellipse" ||
      node.type === "image" ||
      node.type === "reference" ||
      (node.type === "text" && node.mode === "box" && !opts.scaleBoxText);
    if (resizeFrame) {
      const o = applyToPoint(fromTransform(node.transform), {
        x: fixed.x - anchor.x * localW,
        y: fixed.y - anchor.y * localH,
      });
      return [{
        type: "updateNode",
        id: node.id,
        patch: bakeFittedPatch(node, fitted, { width: localW, height: localH, transform: { x: o.x, y: o.y } }),
      }];
    }
    const sx = box.width > 0 ? localW / box.width : 1;
    const sy = box.height > 0 ? localH / box.height : 1;
    return [{ type: "updateNode", id: node.id, patch: bakeFittedPatch(node, fitted, scalePatch(node, sx, sy, fixed)) }];
  }

  const worlds = found.map((f) => nodeWorldMatrix(doc, f.node.id));
  let common: Box | null = null;
  for (const [i, f] of found.entries()) {
    const { node } = effectiveFound(doc, f);
    common = union(common, contentBox(node, worlds[i]!, opts.measureText));
  }
  if (!common) return [];
  const next = resolveSizes(common.width, common.height);
  if (!next) return [];
  const sx = common.width > 0 ? next.w / common.width : 1;
  const sy = common.height > 0 ? next.h / common.height : 1;
  const fixed = { x: common.x + anchor.x * common.width, y: common.y + anchor.y * common.height };
  return scaleMany(doc, found, worlds, sx, sy, fixed, opts.measureText);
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
    const { node, fitted } = effectiveFound(doc, f);
    // New origin: the page origin rotated around center, brought back to the parent's frame.
    const origin = applyToPoint(nodeWorldMatrix(doc, f.node.id), { x: 0, y: 0 });
    const o = applyToPoint(invParent, applyToPoint(around, origin));
    const rotation = normalizeAngle(node.transform.rotation + degrees);
    out.push({
      type: "updateNode",
      id: f.node.id,
      patch: bakeFittedPatch(node, fitted, { transform: { x: o.x, y: o.y, rotation } }),
    });
  }
  return out;
}
