import { nodeBounds, nodeWorldMatrix, type Box } from "../geometry/bounds";
import { applyToPoint, type Matrix } from "../geometry/matrix";
import { nodeToSubpaths, transformSubpaths, type Subpath } from "../geometry/shapes";
import { findNode } from "../model/tree";
import type { Point, SceneNode, TextNode, VectorDocument } from "../model/types";
import { topmost } from "./common";

export type SnapLineRole = "edge" | "center" | "page" | "guide";

export type SnapAxisLine = {
  at: number;
  role: SnapLineRole;
  /** Perpendicular span [from, to] for object guides (omitted for full-view page/ruler guides). */
  from?: number;
  to?: number;
  /** Center of the target object (or page) this line belongs to. */
  ownerCenter?: Point;
};

export type SnapAnchorKind = "vertex" | "midpoint" | "center";

export type SnapAnchor = {
  x: number;
  y: number;
  kind: SnapAnchorKind;
  ownerCenter?: Point;
};

export type SnapSegment = {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  /** Unit normal perpendicular to AB. */
  nx: number;
  ny: number;
  /** True when the segment is strictly horizontal or vertical. */
  axisAligned: boolean;
  ownerCenter?: Point;
};

export type SnapLines = {
  x: number[];
  y: number[];
  xLines?: SnapAxisLine[];
  yLines?: SnapAxisLine[];
  boxes?: Box[];
  points?: SnapAnchor[];
  segments?: SnapSegment[];
  pageCenter?: Point;
};

export type Guide = { axis: "x" | "y"; at: number };

export type SnapMarkerKind = "vertex" | "midpoint" | "center" | "edge" | "intersection";

export type SnapMarker = {
  x: number;
  y: number;
  kind: SnapMarkerKind;
  label?: string;
};

export type SnapSegmentGuide = {
  a: Point;
  b: Point;
  kind: "align" | "center" | "edge";
};

export type SnapSpacingGuide = {
  axis: "x" | "y";
  from: number;
  to: number;
  at: number;
  gap: number;
};

export type SnapCenterMark = {
  x: number;
  y: number;
  active: boolean;
  label?: string;
};

export type SnapVisuals = {
  /** Full-view guides (page edges/center and saved ruler guides). */
  fullGuides: Guide[];
  /** Finite alignment guides between objects, center lines, or highlighted snapped edges. */
  segments: SnapSegmentGuide[];
  /** Contact/anchor markers (vertex, midpoint, center, edge, intersection). */
  markers: SnapMarker[];
  /** Equal-spacing measurement indicators between objects. */
  spacings: SnapSpacingGuide[];
  /** Center crosshair indicators (moving object center + snapped/nearby target/page centers). */
  centers: SnapCenterMark[];
};

export type SnapEllipse = {
  cx: number;
  cy: number;
  ux: number;
  uy: number;
  vx: number;
  vy: number;
};

export type SnapSource = {
  box: Box;
  center: Point;
  points: { x: number; y: number; kind: "center" | "vertex" | "midpoint" }[];
  ellipse?: SnapEllipse;
};

export type SnapTargetsOptions = {
  /** Include saved document ruler guides (default: true). */
  includeGuides?: boolean;
};

export type SnapMoveOptions = {
  grid?: number;
  lockX?: boolean;
  lockY?: boolean;
};

export type SnapPointResult = { p: Point; guides: Guide[]; visuals?: SnapVisuals };
export type SnapBoxResult = { dx: number; dy: number; guides: Guide[] };
export type SnapMoveResult = { dx: number; dy: number; guides: Guide[]; visuals: SnapVisuals };

const EPS = 1e-6;
const MAX_ANCHORS = 2000;
const MAX_SEGMENTS = 2000;
const MAX_SOURCE_PATH_POINTS = 32;

const ANCHOR_LABELS: Record<SnapAnchorKind, string> = {
  vertex: "vértice",
  midpoint: "punto medio",
  center: "centro",
};

export function emptySnapVisuals(): SnapVisuals {
  return { fullGuides: [], segments: [], markers: [], spacings: [], centers: [] };
}

function makeSegment(a: Point, b: Point, ownerCenter?: Point): SnapSegment | null {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len < EPS) return null;
  const axisAligned = Math.abs(dx) < EPS || Math.abs(dy) < EPS;
  return {
    ax: a.x,
    ay: a.y,
    bx: b.x,
    by: b.y,
    minX: Math.min(a.x, b.x),
    minY: Math.min(a.y, b.y),
    maxX: Math.max(a.x, b.x),
    maxY: Math.max(a.y, b.y),
    nx: -dy / len,
    ny: dx / len,
    axisAligned,
    ownerCenter,
  };
}

function evalCubic(p0: Point, p1: Point, p2: Point, p3: Point, t: number): Point {
  const u = 1 - t;
  const u2 = u * u;
  const t2 = t * t;
  return {
    x: u2 * u * p0.x + 3 * u2 * t * p1.x + 3 * u * t2 * p2.x + t2 * t * p3.x,
    y: u2 * u * p0.y + 3 * u2 * t * p1.y + 3 * u * t2 * p2.y + t2 * t * p3.y,
  };
}

function addSubpathSegments(
  subpaths: Subpath[],
  steps: number,
  out: SnapSegment[],
  ownerCenter?: Point,
): void {
  for (const sub of subpaths) {
    if (out.length >= MAX_SEGMENTS) return;
    let start: Point | null = null;
    let cur: Point | null = null;
    for (const seg of sub) {
      if (out.length >= MAX_SEGMENTS) return;
      if (seg.type === "M") {
        start = { x: seg.x, y: seg.y };
        cur = start;
      } else if (seg.type === "L" && cur) {
        const next = { x: seg.x, y: seg.y };
        const s = makeSegment(cur, next, ownerCenter);
        if (s) out.push(s);
        cur = next;
      } else if (seg.type === "C" && cur) {
        const p1 = { x: seg.x1, y: seg.y1 };
        const p2 = { x: seg.x2, y: seg.y2 };
        const p3 = { x: seg.x, y: seg.y };
        let prev = cur;
        for (let i = 1; i <= steps && out.length < MAX_SEGMENTS; i++) {
          const next = i === steps ? p3 : evalCubic(cur, p1, p2, p3, i / steps);
          const s = makeSegment(prev, next, ownerCenter);
          if (s) out.push(s);
          prev = next;
        }
        cur = p3;
      } else if (seg.type === "Z" && cur && start) {
        const s = makeSegment(cur, start, ownerCenter);
        if (s) out.push(s);
        cur = start;
      }
    }
  }
}

function boxCorners(b: Box, m: Matrix): [Point, Point, Point, Point] {
  return [
    applyToPoint(m, { x: b.x, y: b.y }),
    applyToPoint(m, { x: b.x + b.width, y: b.y }),
    applyToPoint(m, { x: b.x + b.width, y: b.y + b.height }),
    applyToPoint(m, { x: b.x, y: b.y + b.height }),
  ];
}

function midOf(a: Point, b: Point): Point {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

function unionBox(a: Box | null, b: Box | null): Box | null {
  if (!a) return b;
  if (!b) return a;
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  };
}

function extractNodeGeometry(
  doc: VectorDocument,
  node: SceneNode,
  bounds: Box | null,
  measureText: ((n: TextNode) => Box) | undefined,
  points: SnapAnchor[],
  segments: SnapSegment[],
): void {
  if (node.type === "group") return;
  const world = nodeWorldMatrix(doc, node.id);
  const pushPoint = (p: Point, kind: SnapAnchorKind, ownerCenter?: Point) => {
    if (points.length < MAX_ANCHORS) points.push({ x: p.x, y: p.y, kind, ownerCenter });
  };
  const pushSeg = (a: Point, b: Point, ownerCenter?: Point) => {
    if (segments.length >= MAX_SEGMENTS) return;
    const s = makeSegment(a, b, ownerCenter);
    if (s) segments.push(s);
  };

  if (node.type === "rect" || node.type === "image" || node.type === "reference") {
    const corners = boxCorners({ x: 0, y: 0, width: node.width, height: node.height }, world);
    const center = applyToPoint(world, { x: node.width / 2, y: node.height / 2 });
    pushPoint(center, "center", center);
    for (let i = 0; i < 4; i++) {
      const a = corners[i]!;
      const b = corners[(i + 1) % 4]!;
      pushPoint(a, "vertex", center);
      pushPoint(midOf(a, b), "midpoint", center);
    }
    if (node.type === "rect" && node.radius.some((r) => r > 0)) {
      addSubpathSegments(transformSubpaths(nodeToSubpaths(node), world), 8, segments, center);
    } else {
      for (let i = 0; i < 4; i++) pushSeg(corners[i]!, corners[(i + 1) % 4]!, center);
    }
    return;
  }

  if (node.type === "ellipse") {
    const hw = node.width / 2;
    const hh = node.height / 2;
    const center = applyToPoint(world, { x: hw, y: hh });
    pushPoint(center, "center", center);
    const cardinals = [
      { x: hw, y: 0 },
      { x: node.width, y: hh },
      { x: hw, y: node.height },
      { x: 0, y: hh },
    ];
    for (const c of cardinals) pushPoint(applyToPoint(world, c), "vertex", center);
    addSubpathSegments(transformSubpaths(nodeToSubpaths(node), world), 8, segments, center);
    return;
  }

  if (node.type === "line") {
    const a = applyToPoint(world, node.points[0]);
    const b = applyToPoint(world, node.points[1]);
    const mid = midOf(a, b);
    pushPoint(a, "vertex", mid);
    pushPoint(b, "vertex", mid);
    pushPoint(mid, "midpoint", mid);
    pushSeg(a, b, mid);
    return;
  }

  if (node.type === "text") {
    const tb =
      node.mode === "box"
        ? { x: 0, y: 0, width: node.width, height: node.height }
        : measureText
          ? measureText(node)
          : null;
    if (!tb) return;
    const corners = boxCorners(tb, world);
    const center = applyToPoint(world, { x: tb.x + tb.width / 2, y: tb.y + tb.height / 2 });
    pushPoint(center, "center", center);
    for (let i = 0; i < 4; i++) {
      const a = corners[i]!;
      const b = corners[(i + 1) % 4]!;
      pushPoint(a, "vertex", center);
      pushPoint(midOf(a, b), "midpoint", center);
      pushSeg(a, b, center);
    }
    return;
  }

  if (node.type === "path") {
    const center = bounds ? { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 } : undefined;
    if (center) pushPoint(center, "center", center);
    let segCount = 0;
    for (const sp of node.subpaths) segCount += sp.points.length;
    const steps = segCount <= 40 ? 12 : segCount <= 120 ? 4 : 2;
    for (const sp of node.subpaths) {
      const pts = sp.points;
      if (pts.length === 0) continue;
      const worldPts = pts.map((pt) => applyToPoint(world, pt));
      for (const wp of worldPts) pushPoint(wp, "vertex", center);
      const count = sp.closed && pts.length > 1 ? pts.length : pts.length - 1;
      for (let i = 0; i < count; i++) {
        const aNode = pts[i]!;
        const bNode = pts[(i + 1) % pts.length]!;
        const wa = worldPts[i]!;
        const wb = worldPts[(i + 1) % pts.length]!;
        if (!aNode.out && !bNode.in) {
          pushPoint(midOf(wa, wb), "midpoint", center);
        } else {
          const p1 = applyToPoint(world, aNode.out ?? aNode);
          const p2 = applyToPoint(world, bNode.in ?? bNode);
          pushPoint(evalCubic(wa, p1, p2, wb, 0.5), "midpoint", center);
        }
      }
    }
    addSubpathSegments(transformSubpaths(nodeToSubpaths(node), world), steps, segments, center);
  }
}

/**
 * Collects snap targets for one gesture: page edges/center, visible ruler guides, axis-aligned
 * object edges/centers, boxes (for equal spacing), and real geometric anchors & edges (corners,
 * midpoints, centers, rotated edges, paths, ellipses) including children inside visible groups.
 * With `scope` (an entered group id) targets are that group's descendants instead of all layers.
 */
export function snapTargets(
  doc: VectorDocument,
  exclude: string[],
  measureText?: (n: TextNode) => Box,
  scope?: string | null,
  options?: SnapTargetsOptions,
): SnapLines {
  const pw = doc.page.width;
  const ph = doc.page.height;
  const pageCenter: Point = { x: pw / 2, y: ph / 2 };

  const x = [0, pw / 2, pw];
  const y = [0, ph / 2, ph];
  const xLines: SnapAxisLine[] = [
    { at: 0, role: "page" },
    { at: pw / 2, role: "center", ownerCenter: pageCenter },
    { at: pw, role: "page" },
  ];
  const yLines: SnapAxisLine[] = [
    { at: 0, role: "page" },
    { at: ph / 2, role: "center", ownerCenter: pageCenter },
    { at: ph, role: "page" },
  ];
  const boxes: Box[] = [];
  const points: SnapAnchor[] = [{ x: pageCenter.x, y: pageCenter.y, kind: "center", ownerCenter: pageCenter }];
  const segments: SnapSegment[] = [];

  // The other artboards snap like the page: edges and center (the first one is the page above).
  for (const a of doc.artboards.slice(1)) {
    const c: Point = { x: a.x + a.width / 2, y: a.y + a.height / 2 };
    x.push(a.x, c.x, a.x + a.width);
    y.push(a.y, c.y, a.y + a.height);
    xLines.push({ at: a.x, role: "page" }, { at: c.x, role: "center", ownerCenter: c }, { at: a.x + a.width, role: "page" });
    yLines.push({ at: a.y, role: "page" }, { at: c.y, role: "center", ownerCenter: c }, { at: a.y + a.height, role: "page" });
    points.push({ x: c.x, y: c.y, kind: "center", ownerCenter: c });
  }

  if (options?.includeGuides !== false) {
    for (const g of doc.guides ?? []) {
      if (g.axis === "x") {
        x.push(g.at);
        xLines.push({ at: g.at, role: "guide" });
      } else {
        y.push(g.at);
        yLines.push({ at: g.at, role: "guide" });
      }
    }
  }

  const skip = new Set(exclude);
  // Ancestor groups of excluded nodes have bounds that include what is moving: never snap to them,
  // only visit their non-excluded children.
  const ancestors = new Set<string>();
  for (const id of exclude) {
    let cur = findNode(doc, id);
    while (cur && "transform" in cur.parent) {
      ancestors.add(cur.parent.id);
      cur = findNode(doc, cur.parent.id);
    }
  }

  const addBoxLines = (b: Box) => {
    const cx = b.x + b.width / 2;
    const cy = b.y + b.height / 2;
    const ownerCenter: Point = { x: cx, y: cy };
    x.push(b.x, cx, b.x + b.width);
    y.push(b.y, cy, b.y + b.height);
    xLines.push(
      { at: b.x, role: "edge", from: b.y, to: b.y + b.height, ownerCenter },
      { at: cx, role: "center", from: b.y, to: b.y + b.height, ownerCenter },
      { at: b.x + b.width, role: "edge", from: b.y, to: b.y + b.height, ownerCenter },
    );
    yLines.push(
      { at: b.y, role: "edge", from: b.x, to: b.x + b.width, ownerCenter },
      { at: cy, role: "center", from: b.x, to: b.x + b.width, ownerCenter },
      { at: b.y + b.height, role: "edge", from: b.x, to: b.x + b.width, ownerCenter },
    );
  };

  const addNode = (node: SceneNode, isTopLevel: boolean) => {
    if (!node.visible || skip.has(node.id)) return;
    if (node.type === "group") {
      if (!ancestors.has(node.id)) {
        const b = nodeBounds(doc, node.id, measureText);
        if (b) {
          addBoxLines(b);
          if (isTopLevel) boxes.push(b);
        }
      }
      for (const child of node.children) addNode(child, ancestors.has(node.id) ? isTopLevel : false);
      return;
    }
    const b = nodeBounds(doc, node.id, measureText);
    if (b) {
      addBoxLines(b);
      if (isTopLevel) boxes.push(b);
    }
    extractNodeGeometry(doc, node, b, measureText, points, segments);
  };

  const group = scope ? findNode(doc, scope)?.node : undefined;
  if (group?.type === "group") {
    for (const child of group.children) addNode(child, true);
    return { x, y, xLines, yLines, boxes, points, segments, pageCenter };
  }
  for (const layer of doc.layers) {
    if (!layer.visible) continue;
    for (const child of layer.children) addNode(child, true);
  }
  return { x, y, xLines, yLines, boxes, points, segments, pageCenter };
}

/**
 * Extracts the moving selection's world-space bounding box, center, key points, and (for a single
 * ellipse) exact tangent descriptor once at gesture start.
 */
export function snapSource(
  doc: VectorDocument,
  ids: string[],
  measureText?: (n: TextNode) => Box,
): SnapSource | null {
  const found = topmost(doc, ids);
  if (found.length === 0) return null;
  let box: Box | null = null;
  for (const f of found) box = unionBox(box, nodeBounds(doc, f.node.id, measureText));
  if (!box) return null;

  const center: Point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const pts: SnapSource["points"] = [{ x: center.x, y: center.y, kind: "center" }];
  let ellipse: SnapEllipse | undefined;

  if (found.length === 1) {
    const node = found[0]!.node;
    const world = nodeWorldMatrix(doc, node.id);
    if (node.type === "rect" || node.type === "image" || node.type === "reference") {
      const corners = boxCorners({ x: 0, y: 0, width: node.width, height: node.height }, world);
      for (let i = 0; i < 4; i++) {
        pts.push({ ...corners[i]!, kind: "vertex" });
        pts.push({ ...midOf(corners[i]!, corners[(i + 1) % 4]!), kind: "midpoint" });
      }
    } else if (node.type === "ellipse") {
      const hw = node.width / 2;
      const hh = node.height / 2;
      const c = applyToPoint(world, { x: hw, y: hh });
      ellipse = {
        cx: c.x,
        cy: c.y,
        ux: world[0] * hw,
        uy: world[1] * hw,
        vx: world[2] * hh,
        vy: world[3] * hh,
      };
      const cardinals = [
        { x: hw, y: 0 },
        { x: node.width, y: hh },
        { x: hw, y: node.height },
        { x: 0, y: hh },
      ];
      for (const pt of cardinals) pts.push({ ...applyToPoint(world, pt), kind: "vertex" });
    } else if (node.type === "line") {
      const a = applyToPoint(world, node.points[0]);
      const b = applyToPoint(world, node.points[1]);
      pts.push({ ...a, kind: "vertex" }, { ...b, kind: "vertex" }, { ...midOf(a, b), kind: "midpoint" });
    } else if (node.type === "text") {
      const tb =
        node.mode === "box"
          ? { x: 0, y: 0, width: node.width, height: node.height }
          : measureText
            ? measureText(node)
            : null;
      if (tb) {
        for (const c of boxCorners(tb, world)) pts.push({ ...c, kind: "vertex" });
      }
    } else if (node.type === "path") {
      let total = 0;
      for (const sp of node.subpaths) total += sp.points.length;
      if (total > 0 && total <= MAX_SOURCE_PATH_POINTS) {
        for (const sp of node.subpaths) {
          for (const pt of sp.points) pts.push({ ...applyToPoint(world, pt), kind: "vertex" });
        }
      } else {
        pts.push(
          { x: box.x, y: box.y, kind: "vertex" },
          { x: box.x + box.width, y: box.y, kind: "vertex" },
          { x: box.x + box.width, y: box.y + box.height, kind: "vertex" },
          { x: box.x, y: box.y + box.height, kind: "vertex" },
        );
      }
    } else {
      pts.push(
        { x: box.x, y: box.y, kind: "vertex" },
        { x: box.x + box.width, y: box.y, kind: "vertex" },
        { x: box.x + box.width, y: box.y + box.height, kind: "vertex" },
        { x: box.x, y: box.y + box.height, kind: "vertex" },
      );
    }
  } else {
    pts.push(
      { x: box.x, y: box.y, kind: "vertex" },
      { x: box.x + box.width, y: box.y, kind: "vertex" },
      { x: box.x + box.width, y: box.y + box.height, kind: "vertex" },
      { x: box.x, y: box.y + box.height, kind: "vertex" },
    );
  }

  return { box, center, points: pts, ellipse };
}

/** Nearest point on finite segment AB to P, plus parameter t in [0, 1] and Euclidean distance. */
function closestOnSegment(p: Point, seg: SnapSegment): { x: number; y: number; t: number; dist: number } {
  const dx = seg.bx - seg.ax;
  const dy = seg.by - seg.ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 < 1e-12 ? 0 : Math.max(0, Math.min(1, ((p.x - seg.ax) * dx + (p.y - seg.ay) * dy) / len2));
  const x = seg.ax + t * dx;
  const y = seg.ay + t * dy;
  return { x, y, t, dist: Math.hypot(p.x - x, p.y - y) };
}

/** Intersects a vertical (`lockX`) or horizontal (`lockY`) ray through `p` with finite segment `seg`. */
function constrainedSegmentHit(p: Point, seg: SnapSegment, lockX: boolean, lockY: boolean): { dx: number; dy: number; x: number; y: number; dist: number } | null {
  if (lockX) {
    const sdx = seg.bx - seg.ax;
    if (Math.abs(sdx) < EPS) return null;
    const t = (p.x - seg.ax) / sdx;
    if (t < 0 || t > 1) return null;
    const y = seg.ay + t * (seg.by - seg.ay);
    const dy = y - p.y;
    return { dx: 0, dy, x: p.x, y, dist: Math.abs(dy) };
  }
  if (lockY) {
    const sdy = seg.by - seg.ay;
    if (Math.abs(sdy) < EPS) return null;
    const t = (p.y - seg.ay) / sdy;
    if (t < 0 || t > 1) return null;
    const x = seg.ax + t * (seg.bx - seg.ax);
    const dx = x - p.x;
    return { dx, dy: 0, x, y: p.y, dist: Math.abs(dx) };
  }
  return null;
}

type AxisPull = { d: number; at: number; guide: boolean; role?: SnapLineRole };

/** Signed shift that moves v onto the nearest line within tol (lines and grid multiples), or null. */
function pull(v: number, lines: number[], tol: number, grid?: number, rich?: SnapAxisLine[]): AxisPull | null {
  let best: AxisPull | null = null;
  const consider = (at: number, guide: boolean, role?: SnapLineRole) => {
    const d = at - v;
    const ad = Math.abs(d);
    if (ad > tol) return;
    if (!best || ad < Math.abs(best.d) - EPS || (Math.abs(ad - Math.abs(best.d)) <= EPS && guide && !best.guide)) {
      best = { d, at, guide, role };
    }
  };
  if (grid && grid > 0) consider(Math.round(v / grid) * grid, false);
  if (rich && rich.length > 0) {
    for (const l of rich) consider(l.at, true, l.role);
  } else {
    for (const l of lines) consider(l, true);
  }
  return best;
}

function dedupeCenters(list: SnapCenterMark[]): SnapCenterMark[] {
  const out: SnapCenterMark[] = [];
  for (const c of list) {
    const existing = out.find((e) => Math.hypot(e.x - c.x, e.y - c.y) < 1e-3);
    if (existing) {
      if (c.active) existing.active = true;
      if (c.label && !existing.label) existing.label = c.label;
    } else {
      out.push({ ...c });
    }
  }
  return out;
}

function dedupeMarkers(list: SnapMarker[]): SnapMarker[] {
  const out: SnapMarker[] = [];
  for (const m of list) {
    const existing = out.find((e) => Math.hypot(e.x - m.x, e.y - m.y) < 1e-3);
    if (existing) {
      // Prefer more specific marker kind over generic edge/intersection.
      const rank: Record<SnapMarkerKind, number> = { center: 5, vertex: 4, midpoint: 3, intersection: 2, edge: 1 };
      if (rank[m.kind] > rank[existing.kind]) {
        existing.kind = m.kind;
        existing.label = m.label ?? existing.label;
      }
    } else {
      out.push({ ...m });
    }
  }
  return out;
}

/** Collects finite alignment segments, full-view guides, and center indicators for a snapped axis coordinate. */
function collectAxisVisuals(
  axis: "x" | "y",
  at: number,
  movingBox: Box,
  movingRefKind: "edge" | "center",
  t: SnapLines,
  visuals: SnapVisuals,
): { matchedCenter: boolean; touchedObjectEdge: Point | null } {
  const rich = axis === "x" ? t.xLines : t.yLines;
  const mPerpStart = axis === "x" ? movingBox.y : movingBox.x;
  const mPerpEnd = axis === "x" ? movingBox.y + movingBox.height : movingBox.x + movingBox.width;
  const mPerpMid = (mPerpStart + mPerpEnd) / 2;

  if (!rich) {
    visuals.fullGuides.push({ axis, at });
    return { matchedCenter: false, touchedObjectEdge: null };
  }

  let hasFull = false;
  let matchedCenter = false;
  let touchedObjectEdge: Point | null = null;
  let bestTouchDist = Infinity;

  for (const line of rich) {
    if (Math.abs(line.at - at) > 1e-4) continue;
    if (line.from === undefined || line.to === undefined) {
      if (!hasFull) {
        hasFull = true;
        visuals.fullGuides.push({ axis, at });
      }
      if (line.role === "center" && line.ownerCenter) {
        matchedCenter = true;
        visuals.centers.push({ x: line.ownerCenter.x, y: line.ownerCenter.y, active: true, label: "centro pág." });
      }
      continue;
    }

    const spanMin = Math.min(mPerpStart, line.from);
    const spanMax = Math.max(mPerpEnd, line.to);
    const isCenter = line.role === "center" && movingRefKind === "center";
    if (isCenter) matchedCenter = true;

    visuals.segments.push({
      a: axis === "x" ? { x: at, y: spanMin } : { x: spanMin, y: at },
      b: axis === "x" ? { x: at, y: spanMax } : { x: spanMax, y: at },
      kind: isCenter ? "center" : "align",
    });

    if (line.ownerCenter) {
      visuals.centers.push({
        x: line.ownerCenter.x,
        y: line.ownerCenter.y,
        active: line.role === "center",
      });
    }

    // Check if the moving object is directly touching/overlapping this target edge along the perpendicular axis.
    const overlapStart = Math.max(mPerpStart, line.from);
    const overlapEnd = Math.min(mPerpEnd, line.to);
    if (overlapEnd >= overlapStart - EPS) {
      const contactPerp = Math.max(line.from, Math.min(line.to, mPerpMid));
      const d = Math.abs(contactPerp - mPerpMid);
      if (d < bestTouchDist) {
        bestTouchDist = d;
        touchedObjectEdge = axis === "x" ? { x: at, y: contactPerp } : { x: contactPerp, y: at };
      }
    }
  }

  return { matchedCenter, touchedObjectEdge };
}

type SpacingMatch = { d: number; guides: SnapSpacingGuide[] };

/** Detects equal horizontal or vertical spacing between `b` and neighboring boxes in `boxes`. */
function findSpacingSnap(b: Box, boxes: Box[], axis: "x" | "y", tol: number): SpacingMatch | null {
  if (boxes.length < 2) return null;
  const start = (r: Box) => (axis === "x" ? r.x : r.y);
  const size = (r: Box) => (axis === "x" ? r.width : r.height);
  const end = (r: Box) => start(r) + size(r);
  const pStart = (r: Box) => (axis === "x" ? r.y : r.x);
  const pEnd = (r: Box) => pStart(r) + (axis === "x" ? r.height : r.width);

  const bP0 = pStart(b);
  const bP1 = pEnd(b);
  const b0 = start(b);
  const bSize = size(b);
  const b1 = b0 + bSize;

  // Keep boxes that overlap `b` on the perpendicular axis (same row or column band).
  const band = boxes.filter((o) => pEnd(o) > bP0 - EPS && pStart(o) < bP1 + EPS);
  if (band.length < 2) return null;

  const sorted = [...band].sort((a, c) => start(a) - start(c));
  const leftOf = sorted.filter((o) => end(o) <= b0 + tol + EPS);
  const rightOf = sorted.filter((o) => start(o) >= b1 - tol - EPS);

  let best: SpacingMatch | null = null;
  const consider = (d: number, guides: SnapSpacingGuide[]) => {
    if (Math.abs(d) > tol) return;
    if (!best || Math.abs(d) < Math.abs(best.d)) best = { d, guides };
  };

  const midPerp = (a: Box, c: Box) => {
    const lo = Math.max(pStart(a), pStart(c));
    const hi = Math.min(pEnd(a), pEnd(c));
    return lo <= hi ? (lo + hi) / 2 : (pStart(a) + pEnd(a) + pStart(c) + pEnd(c)) / 4;
  };

  // 1. Centered evenly between nearest left neighbor L and nearest right neighbor R.
  const L = leftOf.length > 0 ? leftOf.reduce((acc, o) => (end(o) > end(acc) ? o : acc)) : null;
  const R = rightOf.length > 0 ? rightOf.reduce((acc, o) => (start(o) < start(acc) ? o : acc)) : null;
  if (L && R) {
    const avail = start(R) - end(L) - bSize;
    if (avail > 0.05) {
      const gap = avail / 2;
      const targetStart = end(L) + gap;
      const d = targetStart - b0;
      const atL = midPerp(L, b);
      const atR = midPerp(b, R);
      consider(d, [
        { axis, from: end(L), to: targetStart, at: atL, gap },
        { axis, from: targetStart + bSize, to: start(R), at: atR, gap },
      ]);
    }
  }

  // 2. Repeating the gap of the two nearest neighbors to the left (A -> L -> B).
  if (L) {
    const leftOfL = leftOf.filter((o) => o !== L && end(o) < start(L) - 0.05);
    if (leftOfL.length > 0) {
      const A = leftOfL.reduce((acc, o) => (end(o) > end(acc) ? o : acc));
      const gap = start(L) - end(A);
      if (gap > 0.05) {
        const targetStart = end(L) + gap;
        const d = targetStart - b0;
        consider(d, [
          { axis, from: end(A), to: start(L), at: midPerp(A, L), gap },
          { axis, from: end(L), to: targetStart, at: midPerp(L, b), gap },
        ]);
      }
    }
  }

  // 3. Repeating the gap of the two nearest neighbors to the right (B -> R -> C).
  if (R) {
    const rightOfR = rightOf.filter((o) => o !== R && start(o) > end(R) + 0.05);
    if (rightOfR.length > 0) {
      const C = rightOfR.reduce((acc, o) => (start(o) < start(acc) ? o : acc));
      const gap = start(C) - end(R);
      if (gap > 0.05) {
        const targetStart = start(R) - gap - bSize;
        const d = targetStart - b0;
        consider(d, [
          { axis, from: targetStart + bSize, to: start(R), at: midPerp(b, R), gap },
          { axis, from: end(R), to: start(C), at: midPerp(R, C), gap },
        ]);
      }
    }
  }

  return best;
}

export function snapPoint(p: Point, t: SnapLines, tol: number, grid?: number): SnapPointResult {
  const visuals = emptySnapVisuals();
  const guides: Guide[] = [];

  // 1. Check 2D geometric anchors (corners/vertices, midpoints, centers — including rotated shapes).
  let bestAnchor: { anchor: SnapAnchor; dist: number } | null = null;
  if (t.points) {
    for (const a of t.points) {
      if (Math.abs(a.x - p.x) > tol || Math.abs(a.y - p.y) > tol) continue;
      const dist = Math.hypot(a.x - p.x, a.y - p.y);
      if (dist <= tol && (!bestAnchor || dist < bestAnchor.dist)) {
        bestAnchor = { anchor: a, dist };
      }
    }
  }

  // 2. Check axis lines & grid.
  const px = pull(p.x, t.x, tol, grid, t.xLines);
  const py = pull(p.y, t.y, tol, grid, t.yLines);

  // 3. Check non-axis-aligned geometric segments (rotated edges, diagonal lines, curves).
  let bestSeg: { hit: Point; seg: SnapSegment; dist: number } | null = null;
  if (t.segments) {
    for (const seg of t.segments) {
      if (seg.axisAligned) continue;
      if (p.x < seg.minX - tol || p.x > seg.maxX + tol || p.y < seg.minY - tol || p.y > seg.maxY + tol) continue;
      const c = closestOnSegment(p, seg);
      if (c.dist <= tol && (!bestSeg || c.dist < bestSeg.dist)) {
        bestSeg = { hit: { x: c.x, y: c.y }, seg, dist: c.dist };
      }
    }
  }

  const out: Point = { ...p };
  let snappedByAnchor = false;
  let snappedBySeg = false;

  if (bestAnchor) {
    const axisDist = Math.hypot(px ? px.d : tol * 2, py ? py.d : tol * 2);
    const sameAsAxis = px && py && Math.abs(bestAnchor.anchor.x - px.at) < 1e-4 && Math.abs(bestAnchor.anchor.y - py.at) < 1e-4;
    if (sameAsAxis || bestAnchor.dist <= axisDist + EPS) {
      out.x = bestAnchor.anchor.x;
      out.y = bestAnchor.anchor.y;
      snappedByAnchor = true;
    }
  }

  if (!snappedByAnchor) {
    if (bestSeg) {
      const axisMin = Math.min(px ? Math.abs(px.d) : Infinity, py ? Math.abs(py.d) : Infinity);
      if (bestSeg.dist + EPS < axisMin) {
        out.x = bestSeg.hit.x;
        out.y = bestSeg.hit.y;
        snappedBySeg = true;
      }
    }
    if (!snappedBySeg) {
      if (px) out.x = px.at;
      if (py) out.y = py.at;
    }
  }

  // Build truthful guides + visuals from the final snapped point.
  const ptBox: Box = { x: out.x, y: out.y, width: 0, height: 0 };
  if (px && Math.abs(out.x - px.at) < 1e-4 && px.guide) {
    guides.push({ axis: "x", at: px.at });
    collectAxisVisuals("x", px.at, ptBox, "edge", t, visuals);
  }
  if (py && Math.abs(out.y - py.at) < 1e-4 && py.guide) {
    guides.push({ axis: "y", at: py.at });
    collectAxisVisuals("y", py.at, ptBox, "edge", t, visuals);
  }

  if (snappedByAnchor && bestAnchor) {
    const a = bestAnchor.anchor;
    visuals.markers.push({ x: a.x, y: a.y, kind: a.kind, label: ANCHOR_LABELS[a.kind] });
    if (a.ownerCenter) visuals.centers.push({ x: a.ownerCenter.x, y: a.ownerCenter.y, active: a.kind === "center" });
  } else if (snappedBySeg && bestSeg) {
    visuals.segments.push({
      a: { x: bestSeg.seg.ax, y: bestSeg.seg.ay },
      b: { x: bestSeg.seg.bx, y: bestSeg.seg.by },
      kind: "edge",
    });
    visuals.markers.push({ x: bestSeg.hit.x, y: bestSeg.hit.y, kind: "edge", label: "borde" });
    if (bestSeg.seg.ownerCenter) {
      visuals.centers.push({ x: bestSeg.seg.ownerCenter.x, y: bestSeg.seg.ownerCenter.y, active: false });
    }
  } else if (guides.length === 2) {
    visuals.markers.push({ x: out.x, y: out.y, kind: "intersection" });
  }

  visuals.centers = dedupeCenters(visuals.centers);
  visuals.markers = dedupeMarkers(visuals.markers);
  const hasVisuals =
    visuals.fullGuides.length > 0 ||
    visuals.segments.length > 0 ||
    visuals.markers.length > 0 ||
    visuals.spacings.length > 0 ||
    visuals.centers.length > 0;
  return hasVisuals ? { p: out, guides, visuals } : { p: out, guides };
}

/**
 * Full object-move snapping: combines axis-aligned edges/centers/page/guides, equal spacing,
 * 2D geometric anchors (corners/midpoints/centers of rotated & nested shapes), and 2D geometric
 * edges (including exact ellipse-tangent snapping onto rotated/diagonal edges and curves).
 */
export function snapMove(
  source: SnapSource,
  dx: number,
  dy: number,
  t: SnapLines,
  tol: number,
  opts: SnapMoveOptions = {},
): SnapMoveResult {
  const { grid, lockX = false, lockY = false } = opts;
  const movedBox: Box = {
    x: source.box.x + dx,
    y: source.box.y + dy,
    width: source.box.width,
    height: source.box.height,
  };
  const movedCenter: Point = { x: source.center.x + dx, y: source.center.y + dy };
  const movedPoints = source.points.map((p) => ({ ...p, x: p.x + dx, y: p.y + dy }));
  const movedEllipse: SnapEllipse | undefined = source.ellipse
    ? { ...source.ellipse, cx: source.ellipse.cx + dx, cy: source.ellipse.cy + dy }
    : undefined;

  // 1. Axis-aligned box edge & center snapping.
  const snapAxis = (start: number, size: number, lines: number[], rich: SnapAxisLine[] | undefined) => {
    let best: (AxisPull & { movingRole: "edge" | "center" }) | null = null;
    const refs: [number, "edge" | "center"][] = [
      [start, "edge"],
      [start + size / 2, "center"],
      [start + size, "edge"],
    ];
    for (const [v, movingRole] of refs) {
      const r = pull(v, lines, tol, grid, rich);
      if (
        r &&
        (!best ||
          Math.abs(r.d) < Math.abs(best.d) - EPS ||
          (Math.abs(Math.abs(r.d) - Math.abs(best.d)) <= EPS && r.guide && !best.guide))
      ) {
        best = { ...r, movingRole };
      }
    }
    return best;
  };

  let axisX = lockX ? null : snapAxis(movedBox.x, movedBox.width, t.x, t.xLines);
  let axisY = lockY ? null : snapAxis(movedBox.y, movedBox.height, t.y, t.yLines);

  // 2. Equal-spacing snapping between neighboring boxes.
  let spaceX: SpacingMatch | null = null;
  let spaceY: SpacingMatch | null = null;
  if (t.boxes && t.boxes.length >= 2) {
    if (!lockX) {
      const cand = findSpacingSnap(movedBox, t.boxes, "x", tol);
      if (cand && (!axisX || Math.abs(cand.d) + EPS < Math.abs(axisX.d))) {
        spaceX = cand;
        axisX = null;
      }
    }
    if (!lockY) {
      const cand = findSpacingSnap(movedBox, t.boxes, "y", tol);
      if (cand && (!axisY || Math.abs(cand.d) + EPS < Math.abs(axisY.d))) {
        spaceY = cand;
        axisY = null;
      }
    }
  }

  const adx = axisX ? axisX.d : spaceX ? spaceX.d : 0;
  const ady = axisY ? axisY.d : spaceY ? spaceY.d : 0;
  const snappedX = axisX !== null || spaceX !== null;
  const snappedY = axisY !== null || spaceY !== null;

  // 3. 2D Geometric Anchor Snapping (moving center/vertices/midpoints -> target vertices/midpoints/centers).
  type AnchorHit = { dx: number; dy: number; dist: number; anchor: SnapAnchor; sourceKind: "center" | "vertex" | "midpoint" };
  let bestAnchor: AnchorHit | null = null;
  if (t.points && t.points.length > 0 && !(lockX && lockY)) {
    for (const sp of movedPoints) {
      for (const tp of t.points) {
        const ddx = tp.x - sp.x;
        const ddy = tp.y - sp.y;
        if (Math.abs(ddx) > tol || Math.abs(ddy) > tol) continue;
        if (lockX && Math.abs(ddx) > 1e-4) continue;
        if (lockY && Math.abs(ddy) > 1e-4) continue;
        const dist = Math.hypot(ddx, ddy);
        if (dist <= tol && (!bestAnchor || dist < bestAnchor.dist - EPS)) {
          bestAnchor = { dx: lockX ? 0 : ddx, dy: lockY ? 0 : ddy, dist, anchor: tp, sourceKind: sp.kind };
        }
      }
    }
  }

  // 4. 2D Geometric Edge / Contour Snapping (non-axis-aligned edges: rotated rects, diagonal lines, paths, ellipses).
  type EdgeHit = { dx: number; dy: number; dist: number; hit: Point; seg: SnapSegment; sourceKind: "center" | "tangent" | "vertex" };
  let bestEdge: EdgeHit | null = null;
  if (t.segments && t.segments.length > 0 && !(lockX && lockY)) {
    const minX = movedBox.x - tol;
    const maxX = movedBox.x + movedBox.width + tol;
    const minY = movedBox.y - tol;
    const maxY = movedBox.y + movedBox.height + tol;

    const evalPointOnSeg = (pt: Point, seg: SnapSegment, sourceKind: EdgeHit["sourceKind"]): EdgeHit | null => {
      if (lockX || lockY) {
        const hit = constrainedSegmentHit(pt, seg, lockX, lockY);
        if (hit && hit.dist <= tol) {
          return { dx: hit.dx, dy: hit.dy, dist: hit.dist, hit: { x: hit.x, y: hit.y }, seg, sourceKind };
        }
        return null;
      }
      const c = closestOnSegment(pt, seg);
      if (c.dist <= tol) {
        return { dx: c.x - pt.x, dy: c.y - pt.y, dist: c.dist, hit: { x: c.x, y: c.y }, seg, sourceKind };
      }
      return null;
    };

    const pickBetter = (cand: EdgeHit | null): EdgeHit | null =>
      cand && (!bestEdge || cand.dist < bestEdge.dist - EPS) ? cand : bestEdge;

    for (const seg of t.segments) {
      if (seg.axisAligned) continue;
      if (seg.maxX < minX || seg.minX > maxX || seg.maxY < minY || seg.minY > maxY) continue;

      // Center of moving object onto edge.
      bestEdge = pickBetter(evalPointOnSeg(movedCenter, seg, "center"));

      // Exact tangent points of a moving ellipse/circle onto any rotated or curved edge!
      if (movedEllipse) {
        const a = movedEllipse.ux * seg.nx + movedEllipse.uy * seg.ny;
        const b = movedEllipse.vx * seg.nx + movedEllipse.vy * seg.ny;
        const r = Math.hypot(a, b);
        if (r > EPS) {
          const ca = a / r;
          const cb = b / r;
          const ox = ca * movedEllipse.ux + cb * movedEllipse.vx;
          const oy = ca * movedEllipse.uy + cb * movedEllipse.vy;
          bestEdge = pickBetter(evalPointOnSeg({ x: movedEllipse.cx + ox, y: movedEllipse.cy + oy }, seg, "tangent"));
          bestEdge = pickBetter(evalPointOnSeg({ x: movedEllipse.cx - ox, y: movedEllipse.cy - oy }, seg, "tangent"));
        }
      }

      // Vertices/corners of moving object onto edge.
      for (const sp of movedPoints) {
        if (sp.kind === "vertex") bestEdge = pickBetter(evalPointOnSeg(sp, seg, "vertex"));
      }
    }
  }

  // 5. Resolve winner cleanly: axis/spacing vs 2D geometric anchor vs 2D geometric edge.
  let outDx = adx;
  let outDy = ady;
  let usedAnchor: AnchorHit | null = null;
  let usedEdge: EdgeHit | null = null;

  if (bestAnchor) {
    const matchesAxis =
      snappedX &&
      snappedY &&
      Math.abs(bestAnchor.dx - adx) < 1e-4 &&
      Math.abs(bestAnchor.dy - ady) < 1e-4;
    if (matchesAxis) {
      usedAnchor = bestAnchor;
    } else if (!snappedX && !snappedY) {
      outDx = bestAnchor.dx;
      outDy = bestAnchor.dy;
      usedAnchor = bestAnchor;
    } else if ((!snappedX || !snappedY) && bestAnchor.dist <= tol * 0.75) {
      outDx = bestAnchor.dx;
      outDy = bestAnchor.dy;
      usedAnchor = bestAnchor;
      if (Math.abs(outDx - adx) > 1e-4) {
        axisX = null;
        spaceX = null;
      }
      if (Math.abs(outDy - ady) > 1e-4) {
        axisY = null;
        spaceY = null;
      }
    }
  }

  if (!usedAnchor && bestEdge) {
    const axisMin = Math.min(snappedX ? Math.abs(adx) : Infinity, snappedY ? Math.abs(ady) : Infinity);
    if ((!snappedX && !snappedY) || bestEdge.dist + EPS < axisMin) {
      outDx = bestEdge.dx;
      outDy = bestEdge.dy;
      usedEdge = bestEdge;
      axisX = null;
      axisY = null;
      spaceX = null;
      spaceY = null;
    }
  }

  // 6. Build truthful guides + visuals from the final snapped position.
  const finalBox: Box = {
    x: movedBox.x + outDx,
    y: movedBox.y + outDy,
    width: movedBox.width,
    height: movedBox.height,
  };
  const finalCenter: Point = { x: movedCenter.x + outDx, y: movedCenter.y + outDy };
  const guides: Guide[] = [];
  const visuals = emptySnapVisuals();

  let movingCenterActive = false;

  if (axisX && axisX.guide && Math.abs(outDx - axisX.d) < 1e-4) {
    guides.push({ axis: "x", at: axisX.at });
    const res = collectAxisVisuals("x", axisX.at, finalBox, axisX.movingRole, t, visuals);
    if (axisX.movingRole === "center") movingCenterActive = true;
    if (res.touchedObjectEdge && !usedAnchor) {
      const label = axisX.movingRole === "center" ? "centro · borde" : axisX.role === "center" ? "centro" : "borde";
      visuals.markers.push({
        x: res.touchedObjectEdge.x,
        y: res.touchedObjectEdge.y,
        kind: axisX.role === "center" ? "center" : "edge",
        label,
      });
    }
  }

  if (axisY && axisY.guide && Math.abs(outDy - axisY.d) < 1e-4) {
    guides.push({ axis: "y", at: axisY.at });
    const res = collectAxisVisuals("y", axisY.at, finalBox, axisY.movingRole, t, visuals);
    if (axisY.movingRole === "center") movingCenterActive = true;
    if (res.touchedObjectEdge && !usedAnchor) {
      const label = axisY.movingRole === "center" ? "centro · borde" : axisY.role === "center" ? "centro" : "borde";
      visuals.markers.push({
        x: res.touchedObjectEdge.x,
        y: res.touchedObjectEdge.y,
        kind: axisY.role === "center" ? "center" : "edge",
        label,
      });
    }
  }

  if (spaceX) visuals.spacings.push(...spaceX.guides);
  if (spaceY) visuals.spacings.push(...spaceY.guides);

  if (usedAnchor) {
    const a = usedAnchor.anchor;
    const isCenterToCenter = a.kind === "center" && usedAnchor.sourceKind === "center";
    if (usedAnchor.sourceKind === "center") movingCenterActive = true;
    const label =
      isCenterToCenter
        ? "centro"
        : usedAnchor.sourceKind === "center"
          ? `centro · ${ANCHOR_LABELS[a.kind]}`
          : ANCHOR_LABELS[a.kind];
    visuals.markers.push({ x: a.x, y: a.y, kind: a.kind, label });
    if (a.ownerCenter) {
      visuals.centers.push({
        x: a.ownerCenter.x,
        y: a.ownerCenter.y,
        active: a.kind === "center",
      });
    }
  }

  if (usedEdge) {
    const { seg, hit, sourceKind } = usedEdge;
    if (sourceKind === "center") movingCenterActive = true;
    visuals.segments.push({
      a: { x: seg.ax, y: seg.ay },
      b: { x: seg.bx, y: seg.by },
      kind: "edge",
    });
    visuals.markers.push({
      x: hit.x,
      y: hit.y,
      kind: "edge",
      label: sourceKind === "center" ? "centro · borde" : "borde",
    });
    if (seg.ownerCenter) {
      visuals.centers.push({ x: seg.ownerCenter.x, y: seg.ownerCenter.y, active: false });
    }
  }

  // Always show the moving selection's own center crosshair during drag (lights up magenta when center-snapped).
  visuals.centers.unshift({
    x: finalCenter.x,
    y: finalCenter.y,
    active: movingCenterActive,
    ...(movingCenterActive ? { label: "centro" } : {}),
  });

  visuals.centers = dedupeCenters(visuals.centers);
  visuals.markers = dedupeMarkers(visuals.markers);

  return { dx: outDx, dy: outDy, guides, visuals };
}

/** Convenience box-only snap (builds a rectangular SnapSource from `b`). */
export function snapBox(b: Box, t: SnapLines, tol: number, grid?: number): SnapBoxResult {
  const center: Point = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  const source: SnapSource = {
    box: b,
    center,
    points: [
      { ...center, kind: "center" },
      { x: b.x, y: b.y, kind: "vertex" },
      { x: b.x + b.width, y: b.y, kind: "vertex" },
      { x: b.x + b.width, y: b.y + b.height, kind: "vertex" },
      { x: b.x, y: b.y + b.height, kind: "vertex" },
    ],
  };
  const { dx, dy, guides } = snapMove(source, 0, 0, t, tol, { grid });
  return { dx, dy, guides };
}
