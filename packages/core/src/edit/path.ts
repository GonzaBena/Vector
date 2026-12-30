// Node-level editing of paths (and lines): pure geometry for the editor's Nodes tool. Handles are
// absolute points in the node's local frame, like PathPoint.in/out; the public positions and the
// inputs of the hit/move functions are in page mm.
import { nodeWorldMatrix } from "../geometry/bounds";
import { applyToPoint } from "../geometry/matrix";
import { nodeToSubpaths } from "../geometry/shapes";
import { findNode } from "../model/tree";
import type { EllipseNode, LineNode, PathNode, PathPoint, Point, RectNode, VectorDocument } from "../model/types";
import { CommandError, type Command } from "../commands/types";
import { pageDeltaIn, safeInvert } from "./common";

export type NodeRef = { subpath: number; point: number };
export type HandleRef = NodeRef & { side: "in" | "out" };
type Kind = PathPoint["kind"];
type Sub = PathNode["subpaths"][number];

const EPS = 1e-9;
const STEPS = 16;
const SIZE_BINDINGS = new Set(["width", "height", "radius"]);

const same = (a: Point, b: Point) => Math.abs(a.x - b.x) < EPS && Math.abs(a.y - b.y) < EPS;
const lerp = (a: Point, b: Point, t: number): Point => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
const clonePoint = (p: PathPoint): PathPoint => ({ ...p, in: p.in && { ...p.in }, out: p.out && { ...p.out } });
const cloneSubs = (subs: Sub[]): Sub[] => subs.map((s) => ({ closed: s.closed, points: s.points.map(clonePoint) }));

/** corner unless both handles exist and are collinear on opposite sides; symmetric if also equally long. */
function classify(p: { x: number; y: number; in: Point | null; out: Point | null }): Kind {
  if (!p.in || !p.out) return "corner";
  const ax = p.in.x - p.x;
  const ay = p.in.y - p.y;
  const bx = p.out.x - p.x;
  const by = p.out.y - p.y;
  const la = Math.hypot(ax, ay);
  const lb = Math.hypot(bx, by);
  if (la < EPS || lb < EPS) return "corner";
  if (Math.abs(ax * by - ay * bx) > EPS * la * lb || ax * bx + ay * by > 0) return "corner";
  return Math.abs(la - lb) <= EPS * Math.max(la, lb) ? "symmetric" : "smooth";
}

/** The rect, ellipse or line as the equivalent path: same identity and look, no size bindings. */
export function toPathNode(node: RectNode | EllipseNode | LineNode): PathNode {
  const subpaths: Sub[] = [];
  for (const segs of nodeToSubpaths(node)) {
    const points: PathPoint[] = [];
    let closed = false;
    for (const s of segs) {
      if (s.type === "Z") closed = true;
      else if (s.type === "C") {
        const prev = points[points.length - 1]!;
        const c1 = { x: s.x1, y: s.y1 };
        const c2 = { x: s.x2, y: s.y2 };
        if (!same(c1, prev)) prev.out = c1;
        points.push({ x: s.x, y: s.y, in: same(c2, s) ? null : c2, out: null, kind: "corner" });
      } else points.push({ x: s.x, y: s.y, in: null, out: null, kind: "corner" });
    }
    if (closed && points.length > 1 && same(points[points.length - 1]!, points[0]!)) {
      points[0]!.in = points.pop()!.in;
    }
    for (const p of points) p.kind = classify(p);
    subpaths.push({ closed, points });
  }
  const { id, name, transform, opacity, visible, locked, style, bindings } = node;
  return {
    id,
    ...(name === undefined ? {} : { name }),
    type: "path",
    ...("extrude" in node && node.extrude ? { extrude: node.extrude } : {}),
    transform,
    opacity,
    visible,
    locked,
    style,
    bindings: bindings.filter((b) => !SIZE_BINDINGS.has(b.property)),
    subpaths,
  };
}

/** Replaces each rect, ellipse and line among `ids` with its path (same id, same index). */
export function toPathCommands(doc: VectorDocument, ids: string[]): Command[] {
  const out: Command[] = [];
  for (const id of new Set(ids)) {
    const f = findNode(doc, id);
    if (!f || (f.node.type !== "rect" && f.node.type !== "ellipse" && f.node.type !== "line")) continue;
    out.push(
      { type: "deleteNode", id },
      { type: "createNode", parentId: f.parent.id, index: f.index, node: toPathNode(f.node) },
    );
  }
  return out;
}

/** Paths, lines, rects (including size-bound ones) and ellipses are all node-edited directly as paths. */
export function editsAsPath(doc: VectorDocument, id: string): boolean {
  const f = findNode(doc, id);
  if (!f) return false;
  return f.node.type === "path" || f.node.type === "line" || f.node.type === "rect" || f.node.type === "ellipse";
}

/** The editable view of a path, line, rect or ellipse node: its path form, and how to write subpaths back. */
function editable(doc: VectorDocument, id: string) {
  const f = findNode(doc, id);
  if (!f || !editsAsPath(doc, id)) return null;
  const node = f.node as PathNode | LineNode | RectNode | EllipseNode;
  const isLine = node.type === "line";
  const path = node.type === "path" ? node : toPathNode(node);
  const world = nodeWorldMatrix(doc, id);
  const write = (subpaths: Sub[]): Command[] => {
    if (node.type === "rect" || node.type === "ellipse") {
      return [
        { type: "deleteNode", id },
        { type: "createNode", parentId: f.parent.id, index: f.index, node: { ...path, subpaths } },
      ];
    }
    return [
      {
        type: "updateNode",
        id,
        patch: isLine ? { points: subpaths[0]!.points.map((p) => ({ x: p.x, y: p.y })) } : { subpaths },
      },
    ];
  };
  return { path, world, isLine, write };
}

export function nodePositions(
  doc: VectorDocument,
  id: string,
): { ref: NodeRef; p: Point; in: Point | null; out: Point | null; kind: Kind }[] {
  const e = editable(doc, id);
  if (!e) return [];
  const toPage = (p: Point) => applyToPoint(e.world, p);
  return e.path.subpaths.flatMap((sp, subpath) =>
    sp.points.map((q, point) => ({
      ref: { subpath, point },
      p: toPage(q),
      in: q.in && toPage(q.in),
      out: q.out && toPage(q.out),
      kind: q.kind,
    })),
  );
}

/** The cubic or line between consecutive points, in local coordinates. */
function segmentOf(a: PathPoint, b: PathPoint): [Point, Point, Point, Point] {
  return [a, a.out ?? a, b.in ?? b, b];
}
const segmentCount = (sp: Sub) => (sp.closed && sp.points.length > 1 ? sp.points.length : Math.max(0, sp.points.length - 1));

function cubicAt([p0, p1, p2, p3]: [Point, Point, Point, Point], t: number): Point {
  const u = 1 - t;
  return {
    x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
    y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y,
  };
}

/** Nearest approach of `p` to the flattened segment: distance and the curve parameter. */
function nearestOnSegment(p: Point, cubic: [Point, Point, Point, Point]): { d: number; t: number } {
  const straight = cubic[1] === cubic[0] && cubic[2] === cubic[3];
  const n = straight ? 1 : STEPS;
  let best = { d: Infinity, t: 0 };
  let prev = cubicAt(cubic, 0);
  for (let i = 1; i <= n; i++) {
    const cur = cubicAt(cubic, i / n);
    const dx = cur.x - prev.x;
    const dy = cur.y - prev.y;
    const len2 = dx * dx + dy * dy;
    const s = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - prev.x) * dx + (p.y - prev.y) * dy) / len2));
    const d = Math.hypot(p.x - (prev.x + dx * s), p.y - (prev.y + dy * s));
    if (d < best.d) best = { d, t: (i - 1 + s) / n };
    prev = cur;
  }
  return best;
}

/** What is under page point `p`: a handle, else a node, else a segment (within `tolerance` mm). */
export function pathHit(
  doc: VectorDocument,
  id: string,
  p: Point,
  tolerance: number,
):
  | { kind: "node"; ref: NodeRef }
  | { kind: "handle"; ref: HandleRef }
  | { kind: "segment"; subpath: number; segment: number; t: number }
  | null {
  const e = editable(doc, id);
  if (!e) return null;
  const dist = (q: Point) => {
    const w = applyToPoint(e.world, q);
    return Math.hypot(w.x - p.x, w.y - p.y);
  };
  let handle: { ref: HandleRef; d: number } | null = null;
  let node: { ref: NodeRef; d: number } | null = null;
  e.path.subpaths.forEach((sp, subpath) =>
    sp.points.forEach((q, point) => {
      for (const side of ["in", "out"] as const) {
        const h = q[side];
        if (!h) continue;
        const d = dist(h);
        if (d <= tolerance && (!handle || d < handle.d)) handle = { ref: { subpath, point, side }, d };
      }
      const d = dist(q);
      if (d <= tolerance && (!node || d < node.d)) node = { ref: { subpath, point }, d };
    }),
  );
  if (handle) return { kind: "handle", ref: (handle as { ref: HandleRef }).ref };
  if (node) return { kind: "node", ref: (node as { ref: NodeRef }).ref };
  let seg: { subpath: number; segment: number; t: number; d: number } | null = null;
  e.path.subpaths.forEach((sp, subpath) => {
    const n = sp.points.length;
    for (let segment = 0; segment < segmentCount(sp); segment++) {
      const cubic = segmentOf(sp.points[segment]!, sp.points[(segment + 1) % n]!).map((q) =>
        applyToPoint(e.world, q),
      ) as [Point, Point, Point, Point];
      const straight = !sp.points[segment]!.out && !sp.points[(segment + 1) % n]!.in;
      if (straight) {
        cubic[1] = cubic[0];
        cubic[2] = cubic[3];
      }
      const r = nearestOnSegment(p, cubic);
      if (r.d <= tolerance && (!seg || r.d < seg.d)) seg = { subpath, segment, t: r.t, d: r.d };
    }
  });
  const s = seg as { subpath: number; segment: number; t: number } | null;
  return s && { kind: "segment", subpath: s.subpath, segment: s.segment, t: s.t };
}

/** Moves the points (with their handles) by a page-space displacement. */
export function moveNodesCommands(doc: VectorDocument, id: string, refs: NodeRef[], dx: number, dy: number): Command[] {
  const e = editable(doc, id);
  if (!e) return [];
  const d = pageDeltaIn(e.world, dx, dy);
  if (!d || (Math.abs(d.x) < EPS && Math.abs(d.y) < EPS)) return [];
  const subs = cloneSubs(e.path.subpaths);
  const distinct = new Map(refs.map((r) => [`${r.subpath}:${r.point}`, r]));
  let moved = false;
  for (const r of distinct.values()) {
    const q = subs[r.subpath]?.points[r.point];
    if (!q) continue;
    moved = true;
    q.x += d.x;
    q.y += d.y;
    if (q.in) q.in = { x: q.in.x + d.x, y: q.in.y + d.y };
    if (q.out) q.out = { x: q.out.x + d.x, y: q.out.y + d.y };
  }
  return moved ? e.write(subs) : [];
}

/** Drags a handle to page point `to`; the opposite one follows according to the node's kind. */
export function moveHandleCommands(
  doc: VectorDocument,
  id: string,
  h: HandleRef,
  to: Point,
  opts: { breakSymmetry?: boolean } = {},
): Command[] {
  const e = editable(doc, id);
  const inv = e && safeInvert(e.world);
  if (!e || !inv || e.isLine) return [];
  const subs = cloneSubs(e.path.subpaths);
  const q = subs[h.subpath]?.points[h.point];
  if (!q?.[h.side]) return [];
  const local = applyToPoint(inv, to);
  const other = h.side === "in" ? "out" : "in";
  const kind = q.kind;
  const opposite = q[other];
  q[h.side] = local;
  if (opts.breakSymmetry || kind === "corner") q.kind = "corner";
  else {
    const vx = local.x - q.x;
    const vy = local.y - q.y;
    const len = Math.hypot(vx, vy);
    if (kind === "symmetric") q[other] = { x: q.x - vx, y: q.y - vy };
    else if (opposite && len > EPS) {
      const k = Math.hypot(opposite.x - q.x, opposite.y - q.y) / len;
      q[other] = { x: q.x - vx * k, y: q.y - vy * k };
    }
  }
  return e.write(subs);
}

/** Splits segment `segment` of a subpath at `t` (de Casteljau) without changing the shape. */
export function insertNodeCommands(
  doc: VectorDocument,
  id: string,
  subpath: number,
  segment: number,
  t: number,
): { commands: Command[]; ref: NodeRef } {
  const e = editable(doc, id);
  const sp = e?.path.subpaths[subpath];
  if (!e || !sp || segment < 0 || segment >= segmentCount(sp)) {
    throw new CommandError("INVALID_VALUE", `no segment ${subpath}/${segment} in ${id}`);
  }
  const tt = Math.max(0, Math.min(1, t));
  const subs = cloneSubs(e.path.subpaths);
  const pts = subs[subpath]!.points;
  const a = pts[segment]!;
  const b = pts[(segment + 1) % pts.length]!;
  let node: PathPoint;
  if (!a.out && !b.in) {
    const m = lerp(a, b, tt);
    node = { x: m.x, y: m.y, in: null, out: null, kind: "corner" };
  } else {
    const [p0, p1, p2, p3] = segmentOf(a, b);
    const q0 = lerp(p0, p1, tt);
    const q1 = lerp(p1, p2, tt);
    const q2 = lerp(p2, p3, tt);
    const r0 = lerp(q0, q1, tt);
    const r1 = lerp(q1, q2, tt);
    const s = lerp(r0, r1, tt);
    const handle = (h: Point, anchor: Point) => (same(h, anchor) ? null : h);
    if (a.out) a.out = handle(q0, a);
    if (b.in) b.in = handle(q2, b);
    const hin = handle(r0, s);
    const hout = handle(r1, s);
    node = { x: s.x, y: s.y, in: hin, out: hout, kind: hin && hout ? "smooth" : "corner" };
  }
  pts.splice(segment + 1, 0, node);
  const commands: Command[] = e.isLine
    ? [...toPathCommands(doc, [id]), { type: "updateNode", id, patch: { subpaths: subs } }]
    : e.write(subs);
  return { commands, ref: { subpath, point: segment + 1 } };
}

/** Deletes points; a subpath left with fewer than 2 goes away, a closed one left with 2 opens. */
export function deleteNodesCommands(doc: VectorDocument, id: string, refs: NodeRef[]): Command[] {
  const e = editable(doc, id);
  if (!e || e.isLine) return [];
  const drop = new Set(refs.map((r) => `${r.subpath}:${r.point}`));
  let changed = false;
  const subs: Sub[] = [];
  e.path.subpaths.forEach((sp, i) => {
    const points = sp.points.filter((_, j) => !drop.has(`${i}:${j}`));
    if (points.length === sp.points.length) return void subs.push(sp);
    changed = true;
    if (points.length < 2) return;
    const closed = sp.closed && points.length > 2;
    if (sp.closed && !closed) {
      // The closing segment is gone: its handles at the ends are stale.
      points[0] = { ...points[0]!, in: null };
      points[points.length - 1] = { ...points[points.length - 1]!, out: null };
    }
    subs.push({ closed, points });
  });
  if (!changed) return [];
  return subs.length === 0 ? [{ type: "deleteNode", id }] : e.write(subs);
}

/** `corner` drops the handles; `smooth` aims them along the tangent through the neighbours. */
export function setNodeKindCommands(
  doc: VectorDocument,
  id: string,
  refs: NodeRef[],
  kind: "corner" | "smooth",
): Command[] {
  const e = editable(doc, id);
  if (!e || e.isLine) return [];
  const subs = cloneSubs(e.path.subpaths);
  let changed = false;
  for (const r of refs) {
    const sp = subs[r.subpath];
    const q = sp?.points[r.point];
    if (!sp || !q) continue;
    changed = true;
    if (kind === "corner") {
      q.in = null;
      q.out = null;
      q.kind = "corner";
      continue;
    }
    const n = sp.points.length;
    const prev = r.point > 0 ? sp.points[r.point - 1] : sp.closed && n > 1 ? sp.points[n - 1] : undefined;
    const next = r.point < n - 1 ? sp.points[r.point + 1] : sp.closed && n > 1 ? sp.points[0] : undefined;
    const toward = (o: PathPoint | undefined) => {
      const d = o ? Math.hypot(o.x - q.x, o.y - q.y) : 0;
      return o && d > EPS ? { d, x: (o.x - q.x) / d, y: (o.y - q.y) / d } : null;
    };
    const u = toward(next);
    const v = toward(prev);
    // Tangent through the point, perpendicular to the bisector of the neighbours' directions.
    let tx = 0;
    let ty = 0;
    if (u && v) {
      tx = u.x - v.x;
      ty = u.y - v.y;
      const l = Math.hypot(tx, ty);
      if (l < EPS) [tx, ty] = [-u.y, u.x];
      else [tx, ty] = [tx / l, ty / l];
    } else if (u) [tx, ty] = [u.x, u.y];
    else if (v) [tx, ty] = [-v.x, -v.y];
    q.out = u ? { x: q.x + (tx * u.d) / 3, y: q.y + (ty * u.d) / 3 } : null;
    q.in = v ? { x: q.x - (tx * v.d) / 3, y: q.y - (ty * v.d) / 3 } : null;
    q.kind = q.in && q.out ? "smooth" : "corner";
  }
  return changed ? e.write(subs) : [];
}
