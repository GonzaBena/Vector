import { convertColor, type Color, type ColorMode } from "../color";
import { createGroup, createPath } from "../model/factory";
import { newId } from "../model/id";
import { findNode } from "../model/tree";
import type {
  BlendMeta,
  EllipseNode,
  GroupNode,
  LineNode,
  PathNode,
  PathPoint,
  Point,
  RectNode,
  SceneNode,
  Stroke,
  Style,
  VectorDocument,
} from "../model/types";
import type { Command } from "../commands/types";
import { nodeWorldMatrix } from "../geometry/bounds";
import { applyToPoint, IDENTITY, invert, type Matrix } from "../geometry/matrix";
import { nodeToSubpaths, transformSubpaths, type Subpath } from "../geometry/shapes";
import { isEditable } from "./hit";

export type BlendOptions = BlendMeta;
export type BlendSpacingMode = BlendMeta["mode"];
export type BlendOrientation = NonNullable<BlendMeta["orientation"]>;
export type BlendEasingType = NonNullable<BlendMeta["easingType"]>;

export const DEFAULT_BLEND_OPTIONS: Required<
  Pick<
    BlendMeta,
    | "mode"
    | "steps"
    | "distanceMm"
    | "orientation"
    | "reverse"
    | "easingType"
    | "easingCenter"
    | "easingStrength"
    | "appearanceShift"
  >
> = {
  mode: "steps",
  steps: 6,
  distanceMm: 5,
  orientation: "page",
  reverse: false,
  easingType: "linear",
  easingCenter: 50,
  easingStrength: 50,
  appearanceShift: 50,
};

const BLENDABLE_TYPES = new Set<SceneNode["type"]>(["rect", "ellipse", "line", "path"]);

type BlendableNode = RectNode | EllipseNode | LineNode | PathNode;

type CubicSeg = {
  p0: Point;
  c1: Point;
  c2: Point;
  p3: Point;
  straight: boolean;
};

function isBlendable(node: SceneNode | undefined): node is BlendableNode {
  return node !== undefined && BLENDABLE_TYPES.has(node.type);
}

/** True when at least 2 editable vector shapes (`rect`, `ellipse`, `line`, `path`) are selected. */
export function canBlend(doc: VectorDocument, ids: readonly string[]): boolean {
  let count = 0;
  for (const id of new Set(ids)) {
    if (!isEditable(doc, id)) continue;
    if (isBlendable(findNode(doc, id)?.node)) count++;
    if (count >= 2) return true;
  }
  return false;
}

/** True when `node` is an editable live Blend group. */
export function isBlendGroup(node: SceneNode | undefined): node is GroupNode & { blend: BlendMeta } {
  return node !== undefined && node.type === "group" && node.blend !== undefined && node.children.length >= 2;
}

function normalizeBlendMeta(opts: Partial<BlendMeta> | undefined): BlendMeta {
  const mode: BlendSpacingMode = opts?.mode ?? DEFAULT_BLEND_OPTIONS.mode;
  const steps = Math.max(1, Math.min(200, Math.round(opts?.steps ?? DEFAULT_BLEND_OPTIONS.steps)));
  const distanceMm = Math.max(0.5, Math.round((opts?.distanceMm ?? DEFAULT_BLEND_OPTIONS.distanceMm) * 100) / 100);
  const orientation: BlendOrientation = opts?.orientation ?? DEFAULT_BLEND_OPTIONS.orientation;
  const reverse = Boolean(opts?.reverse ?? DEFAULT_BLEND_OPTIONS.reverse);
  const easingType: BlendEasingType = opts?.easingType ?? DEFAULT_BLEND_OPTIONS.easingType;
  const easingCenter = Math.max(1, Math.min(99, Math.round(opts?.easingCenter ?? DEFAULT_BLEND_OPTIONS.easingCenter)));
  const easingStrength = Math.max(0, Math.min(100, Math.round(opts?.easingStrength ?? DEFAULT_BLEND_OPTIONS.easingStrength)));
  const appearanceShift = Math.max(1, Math.min(99, Math.round(opts?.appearanceShift ?? DEFAULT_BLEND_OPTIONS.appearanceShift)));
  return {
    mode,
    steps,
    distanceMm,
    orientation,
    reverse,
    easingType,
    easingCenter,
    easingStrength,
    appearanceShift,
    ...(opts?.startFractionA !== undefined ? { startFractionA: opts.startFractionA } : {}),
    ...(opts?.startFractionB !== undefined ? { startFractionB: opts.startFractionB } : {}),
  };
}

function lerpPt(a: Point, b: Point, t: number): Point {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

function lineSeg(a: Point, b: Point): CubicSeg {
  return {
    p0: { x: a.x, y: a.y },
    c1: lerpPt(a, b, 1 / 3),
    c2: lerpPt(a, b, 2 / 3),
    p3: { x: b.x, y: b.y },
    straight: true,
  };
}

function subpathToCubicSegs(sub: Subpath): { segs: CubicSeg[]; closed: boolean } {
  const segs: CubicSeg[] = [];
  let start: Point | null = null;
  let cur: Point | null = null;
  let closed = false;

  for (const s of sub) {
    if (s.type === "M") {
      cur = { x: s.x, y: s.y };
      start = cur;
    } else if (s.type === "L" && cur) {
      const next = { x: s.x, y: s.y };
      if (Math.hypot(next.x - cur.x, next.y - cur.y) > 1e-6) {
        segs.push(lineSeg(cur, next));
        cur = next;
      }
    } else if (s.type === "C" && cur) {
      const next = { x: s.x, y: s.y };
      const c1 = { x: s.x1, y: s.y1 };
      const c2 = { x: s.x2, y: s.y2 };
      if (
        Math.hypot(next.x - cur.x, next.y - cur.y) > 1e-6 ||
        Math.hypot(c1.x - cur.x, c1.y - cur.y) > 1e-6 ||
        Math.hypot(c2.x - next.x, c2.y - next.y) > 1e-6
      ) {
        segs.push({ p0: cur, c1, c2, p3: next, straight: false });
        cur = next;
      }
    } else if (s.type === "Z") {
      closed = true;
      if (cur && start && Math.hypot(start.x - cur.x, start.y - cur.y) > 1e-5) {
        segs.push(lineSeg(cur, start));
      }
      cur = start;
    }
  }
  return { segs, closed };
}

function segApproxLength(s: CubicSeg): number {
  const chord = Math.hypot(s.p3.x - s.p0.x, s.p3.y - s.p0.y);
  if (s.straight) return chord;
  const poly =
    Math.hypot(s.c1.x - s.p0.x, s.c1.y - s.p0.y) +
    Math.hypot(s.c2.x - s.c1.x, s.c2.y - s.c1.y) +
    Math.hypot(s.p3.x - s.c2.x, s.p3.y - s.c2.y);
  return 0.5 * (chord + poly);
}

function splitCubicHalf(s: CubicSeg): [CubicSeg, CubicSeg] {
  const q0 = lerpPt(s.p0, s.c1, 0.5);
  const q1 = lerpPt(s.c1, s.c2, 0.5);
  const q2 = lerpPt(s.c2, s.p3, 0.5);
  const r0 = lerpPt(q0, q1, 0.5);
  const r1 = lerpPt(q1, q2, 0.5);
  const m = lerpPt(r0, r1, 0.5);
  return [
    { p0: s.p0, c1: q0, c2: r0, p3: m, straight: s.straight },
    { p0: m, c1: r1, c2: q2, p3: s.p3, straight: s.straight },
  ];
}

function segsSignedArea(segs: readonly CubicSeg[]): number {
  // Sample midpoints too so curved closed shapes (like ellipses) get accurate winding sign.
  const pts: Point[] = [];
  for (const s of segs) {
    pts.push(s.p0);
    if (!s.straight) {
      const m = splitCubicHalf(s)[0].p3;
      pts.push(m);
    }
  }
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]!;
    const q = pts[(i + 1) % pts.length]!;
    a += p.x * q.y - q.x * p.y;
  }
  return a * 0.5;
}

function reverseSegs(segs: readonly CubicSeg[]): CubicSeg[] {
  const out: CubicSeg[] = [];
  for (let i = segs.length - 1; i >= 0; i--) {
    const s = segs[i]!;
    out.push({ p0: s.p3, c1: s.c2, c2: s.c1, p3: s.p0, straight: s.straight });
  }
  return out;
}

function canonicalSegs(node: BlendableNode, matrix: Matrix): { segs: CubicSeg[]; closed: boolean } {
  const subs = transformSubpaths(nodeToSubpaths(node), matrix);
  if (subs.length === 0) return { segs: [], closed: false };
  const parsed = subpathToCubicSegs(subs[0]!);
  if (parsed.segs.length === 0) return parsed;
  if (parsed.closed && segsSignedArea(parsed.segs) < 0) {
    return { segs: reverseSegs(parsed.segs), closed: true };
  }
  return parsed;
}

/** Subdivides the longest segments via exact De Casteljau splitting until `segs.length === targetCount`. */
function matchSegmentCount(segs: readonly CubicSeg[], targetCount: number): CubicSeg[] {
  const out = segs.map((s) => ({ ...s }));
  while (out.length < targetCount && out.length > 0) {
    let bestIdx = 0;
    let bestLen = -1;
    for (let i = 0; i < out.length; i++) {
      const l = segApproxLength(out[i]!);
      if (l > bestLen) {
        bestLen = l;
        bestIdx = i;
      }
    }
    const [left, right] = splitCubicHalf(out[bestIdx]!);
    out.splice(bestIdx, 1, left, right);
  }
  return out;
}

function shiftSegs(segs: readonly CubicSeg[], shift: number): CubicSeg[] {
  const n = segs.length;
  if (n === 0) return [];
  const s = ((shift % n) + n) % n;
  return Array.from({ length: n }, (_, i) => segs[(i + s) % n]!);
}

/** Aligns closed cubic segment rings `a` and `b` (same length) by cyclic shift minimizing vertex-to-vertex cost. */
function alignClosedSegs(a: readonly CubicSeg[], b: readonly CubicSeg[]): CubicSeg[] {
  const n = a.length;
  if (n === 0 || b.length !== n) return [...b];
  let bestShift = 0;
  let bestCost = Infinity;
  for (let shift = 0; shift < n; shift++) {
    let cost = 0;
    for (let i = 0; i < n; i++) {
      const pa = a[i]!.p0;
      const pb = b[(i + shift) % n]!.p0;
      const dx = pa.x - pb.x;
      const dy = pa.y - pb.y;
      cost += dx * dx + dy * dy;
    }
    if (cost < bestCost) {
      bestCost = cost;
      bestShift = shift;
    }
  }
  return shiftSegs(b, bestShift);
}

/** Finds the canonical vertex index fraction (`idx / segs.length`) of a vertex in `segs`. */
function vertexIndexForFraction(segs: readonly CubicSeg[], fraction: number): number {
  const n = segs.length;
  if (n === 0) return 0;
  const f = ((fraction % 1) + 1) % 1;
  return Math.round(f * n) % n;
}

/**
 * Finds the nearest corner/anchor vertex of blendable shape `nodeId` within `tolMm` of `pagePoint`.
 * Returns the world vertex coordinates and its canonical vertex fraction (`vertexIndex / N`) so
 * clicking corresponding or offset vertices maps exact corners without rounding them!
 */
export function findBlendVertex(
  doc: VectorDocument,
  nodeId: string,
  pagePoint: Point,
  tolMm: number,
): { point: Point; fraction: number } | null {
  const node = findNode(doc, nodeId)?.node;
  if (!isBlendable(node)) return null;
  const world = nodeWorldMatrix(doc, nodeId);
  const { segs, closed } = canonicalSegs(node, world);
  if (segs.length === 0) return null;

  const vertices: Point[] = segs.map((s) => s.p0);
  if (!closed) vertices.push(segs[segs.length - 1]!.p3);

  let bestIdx = -1;
  let bestDist = Infinity;
  for (let i = 0; i < vertices.length; i++) {
    const pt = vertices[i]!;
    const dist = Math.hypot(pt.x - pagePoint.x, pt.y - pagePoint.y);
    if (dist <= tolMm && dist < bestDist) {
      bestDist = dist;
      bestIdx = i;
    }
  }
  if (bestIdx < 0) return null;
  const denom = closed ? segs.length : Math.max(1, vertices.length - 1);
  return {
    point: vertices[bestIdx]!,
    fraction: bestIdx / denom,
  };
}

/** Evaluates spatial easing curve for parameter `u ∈ (0, 1)`. */
export function evalBlendEasing(
  u: number,
  type: BlendEasingType,
  centerPct = 50,
  strengthPct = 50,
): number {
  const x = Math.max(0, Math.min(1, u));
  if (type === "linear") return x;
  if (type === "easeIn") return x * x;
  if (type === "easeOut") return 1 - (1 - x) * (1 - x);
  if (type === "easeInOut") return x * x * (3 - 2 * x);
  const c = Math.max(0.05, Math.min(0.95, centerPct / 100));
  const gamma = Math.log(0.5) / Math.log(c);
  const shifted = Math.pow(x, gamma);
  const s = Math.max(0, Math.min(1, strengthPct / 100));
  const smooth = shifted * shifted * (3 - 2 * shifted);
  return shifted * (1 - s) + smooth * s;
}

/** Evaluates appearance (color/stroke/opacity) shift curve for `u ∈ (0, 1)` with midpoint `shiftPct` (1..99%). */
export function evalAppearanceShift(u: number, shiftPct = 50): number {
  const x = Math.max(0, Math.min(1, u));
  const mid = Math.max(0.05, Math.min(0.95, shiftPct / 100));
  if (Math.abs(mid - 0.5) < 1e-4) return x;
  return Math.pow(x, Math.log(0.5) / Math.log(mid));
}

function lerpColor(a: Color, b: Color, t: number, mode: ColorMode): Color {
  const ca = convertColor(a, mode);
  const cb = convertColor(b, mode);
  if (ca.space === "cmyk" && cb.space === "cmyk") {
    return {
      space: "cmyk",
      c: Math.round((ca.c + (cb.c - ca.c) * t) * 10) / 10,
      m: Math.round((ca.m + (cb.m - ca.m) * t) * 10) / 10,
      y: Math.round((ca.y + (cb.y - ca.y) * t) * 10) / 10,
      k: Math.round((ca.k + (cb.k - ca.k) * t) * 10) / 10,
      a: Math.round((ca.a + (cb.a - ca.a) * t) * 1000) / 1000,
    };
  }
  const ra = ca.space === "rgb" ? ca : convertColor(ca, "rgb");
  const rb = cb.space === "rgb" ? cb : convertColor(cb, "rgb");
  if (ra.space === "rgb" && rb.space === "rgb") {
    return {
      space: "rgb",
      r: Math.round(ra.r + (rb.r - ra.r) * t),
      g: Math.round(ra.g + (rb.g - ra.g) * t),
      b: Math.round(ra.b + (rb.b - ra.b) * t),
      a: Math.round((ra.a + (rb.a - ra.a) * t) * 1000) / 1000,
    };
  }
  return t < 0.5 ? ca : cb;
}

function maxColorDelta(a: Style, b: Style): number {
  let maxD = 0;
  const diff = (c1: Color | null | undefined, c2: Color | null | undefined) => {
    if (!c1 || !c2) return;
    const r1 = c1.space === "rgb" ? c1 : convertColor(c1, "rgb");
    const r2 = c2.space === "rgb" ? c2 : convertColor(c2, "rgb");
    if (r1.space === "rgb" && r2.space === "rgb") {
      maxD = Math.max(maxD, Math.abs(r1.r - r2.r), Math.abs(r1.g - r2.g), Math.abs(r1.b - r2.b));
    }
  };
  diff(a.fill, b.fill);
  diff(a.stroke?.color, b.stroke?.color);
  return maxD;
}

function lerpStyle(a: Style, b: Style, t: number, mode: ColorMode): Style {
  let fill: Color | null = null;
  if (a.fill && b.fill) fill = lerpColor(a.fill, b.fill, t, mode);
  else if (a.fill) fill = convertColor(a.fill, mode);
  else if (b.fill) fill = convertColor(b.fill, mode);

  let stroke: Stroke | null = null;
  if (a.stroke && b.stroke) {
    stroke = {
      color: lerpColor(a.stroke.color, b.stroke.color, t, mode),
      width: Math.max(0.05, a.stroke.width + (b.stroke.width - a.stroke.width) * t),
      cap: t < 0.5 ? a.stroke.cap : b.stroke.cap,
      join: t < 0.5 ? a.stroke.join : b.stroke.join,
      dash: t < 0.5 ? [...a.stroke.dash] : [...b.stroke.dash],
    };
  } else if (a.stroke) {
    stroke = { ...a.stroke, width: Math.max(0.05, a.stroke.width * (1 - t)) };
  } else if (b.stroke) {
    stroke = { ...b.stroke, width: Math.max(0.05, b.stroke.width * t) };
  }

  return { fill, stroke };
}

function segsCentroid(segs: readonly CubicSeg[]): Point {
  if (segs.length === 0) return { x: 0, y: 0 };
  let sx = 0;
  let sy = 0;
  for (const s of segs) {
    sx += s.p0.x;
    sy += s.p0.y;
  }
  return { x: sx / segs.length, y: sy / segs.length };
}

function rotatePt(p: Point, c: Point, cos: number, sin: number): Point {
  const dx = p.x - c.x;
  const dy = p.y - c.y;
  return { x: c.x + dx * cos - dy * sin, y: c.y + dx * sin + dy * cos };
}

function rotateSegs(segs: readonly CubicSeg[], c: Point, rad: number): CubicSeg[] {
  if (Math.abs(rad) < 1e-6) return segs.map((s) => ({ ...s }));
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return segs.map((s) => ({
    p0: rotatePt(s.p0, c, cos, sin),
    c1: rotatePt(s.c1, c, cos, sin),
    c2: rotatePt(s.c2, c, cos, sin),
    p3: rotatePt(s.p3, c, cos, sin),
    straight: s.straight,
  }));
}

/** Converts cubic segments into a clean normalized `PathNode` preserving sharp corners and smooth cubic handles. */
function cubicSegsToPathNode(
  segs: readonly CubicSeg[],
  closed: boolean,
  style: Style,
  opacity: number,
  mode: ColorMode,
  blendMode?: SceneNode["blendMode"],
): PathNode {
  const pts: PathPoint[] = [];
  if (closed) {
    const n = segs.length;
    for (let i = 0; i < n; i++) {
      const prev = segs[(i - 1 + n) % n]!;
      const cur = segs[i]!;
      pts.push({
        x: cur.p0.x,
        y: cur.p0.y,
        in: prev.straight ? null : { x: prev.c2.x, y: prev.c2.y },
        out: cur.straight ? null : { x: cur.c1.x, y: cur.c1.y },
        kind: prev.straight && cur.straight ? "corner" : "smooth",
      });
    }
  } else {
    for (let i = 0; i < segs.length; i++) {
      const cur = segs[i]!;
      const prev = i > 0 ? segs[i - 1]! : null;
      pts.push({
        x: cur.p0.x,
        y: cur.p0.y,
        in: prev && !prev.straight ? { x: prev.c2.x, y: prev.c2.y } : null,
        out: cur.straight ? null : { x: cur.c1.x, y: cur.c1.y },
        kind: "corner",
      });
    }
    const last = segs[segs.length - 1];
    if (last) {
      pts.push({
        x: last.p3.x,
        y: last.p3.y,
        in: last.straight ? null : { x: last.c2.x, y: last.c2.y },
        out: null,
        kind: "corner",
      });
    }
  }

  let minX = Infinity;
  let minY = Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
  }
  if (!Number.isFinite(minX)) minX = 0;
  if (!Number.isFinite(minY)) minY = 0;

  const normalized: PathPoint[] = pts.map((p) => ({
    x: p.x - minX,
    y: p.y - minY,
    in: p.in ? { x: p.in.x - minX, y: p.in.y - minY } : null,
    out: p.out ? { x: p.out.x - minX, y: p.out.y - minY } : null,
    kind: p.kind,
  }));

  return createPath(
    {
      id: newId(),
      transform: { x: minX, y: minY, rotation: 0, scaleX: 1, scaleY: 1 },
      opacity: Math.max(0, Math.min(1, opacity)),
      locked: true,
      ...(blendMode ? { blendMode } : {}),
      style,
      subpaths: [{ closed, points: normalized }],
    },
    mode,
  );
}

/**
 * Generates intermediate interpolated `PathNode`s between `startNode` and `endNode` using exact
 * anchor-to-anchor cubic Bézier correspondence (so rects blend into crisp 4-corner rects and
 * rect-to-ellipse blends into exact smooth 4-node cubics), honoring spacing, orientation,
 * vertex mapping, easing, and appearance shift.
 */
export function buildBlendSteps(
  startNode: BlendableNode,
  startMatrix: Matrix,
  endNode: BlendableNode,
  endMatrix: Matrix,
  rawOpts: BlendOptions,
  mode: ColorMode,
): PathNode[] {
  const opts = normalizeBlendMeta(rawOpts);
  const canA = canonicalSegs(startNode, startMatrix);
  const canB = canonicalSegs(endNode, endMatrix);
  if (canA.segs.length === 0 || canB.segs.length === 0) return [];

  const closed = canA.closed || canB.closed;
  let segsA = canA.segs;
  let segsB = canB.segs;

  // Apply explicit vertex alignment BEFORE subdividing if both fractions were picked on original shapes.
  const hasExplicitVertices = closed && opts.startFractionA !== undefined && opts.startFractionB !== undefined;
  if (hasExplicitVertices) {
    segsA = shiftSegs(segsA, vertexIndexForFraction(segsA, opts.startFractionA!));
    segsB = shiftSegs(segsB, vertexIndexForFraction(segsB, opts.startFractionB!));
  }

  // Match segment counts cleanly via exact De Casteljau subdivision when vertex counts differ.
  const targetCount = Math.max(segsA.length, segsB.length);
  if (segsA.length < targetCount) segsA = matchSegmentCount(segsA, targetCount);
  if (segsB.length < targetCount) segsB = matchSegmentCount(segsB, targetCount);

  if (closed && !hasExplicitVertices) {
    segsB = alignClosedSegs(segsA, segsB);
  }

  const cA = segsCentroid(segsA);
  const cB = segsCentroid(segsB);
  const spineDist = Math.hypot(cB.x - cA.x, cB.y - cA.y);
  const spineAngle = Math.atan2(cB.y - cA.y, cB.x - cA.x);

  let count: number;
  if (opts.mode === "smooth") {
    const colorSteps = Math.ceil(maxColorDelta(startNode.style, endNode.style) / 4);
    const geomSteps = Math.ceil(spineDist / 1.5);
    count = Math.max(12, Math.min(64, Math.max(colorSteps, geomSteps)));
  } else if (opts.mode === "distance") {
    const stepMm = Math.max(0.5, opts.distanceMm);
    count = Math.max(1, Math.min(200, Math.round(spineDist / stepMm) - 1));
  } else {
    count = Math.max(1, Math.min(200, Math.round(opts.steps)));
  }

  const useEasing = opts.mode === "steps";
  const useAppearance = opts.mode === "steps" || opts.mode === "distance";
  const alignToPath = opts.orientation === "path";

  const out: PathNode[] = [];
  for (let i = 1; i <= count; i++) {
    const u = i / (count + 1);
    const tGeom = useEasing
      ? evalBlendEasing(u, opts.easingType ?? "linear", opts.easingCenter ?? 50, opts.easingStrength ?? 50)
      : u;
    const tColor = useAppearance ? evalAppearanceShift(u, opts.appearanceShift ?? 50) : u;

    let interpSegs: CubicSeg[] = segsA.map((sa, idx) => {
      const sb = segsB[idx]!;
      return {
        p0: lerpPt(sa.p0, sb.p0, tGeom),
        c1: lerpPt(sa.c1, sb.c1, tGeom),
        c2: lerpPt(sa.c2, sb.c2, tGeom),
        p3: lerpPt(sa.p3, sb.p3, tGeom),
        straight: sa.straight && sb.straight,
      };
    });

    if (alignToPath) {
      const cStep = segsCentroid(interpSegs);
      const rot = Math.abs(spineAngle) > 1e-4 ? spineAngle : Math.PI * 0.5 * tGeom;
      interpSegs = rotateSegs(interpSegs, cStep, rot);
    }

    const style = lerpStyle(startNode.style, endNode.style, tColor, mode);
    const opacity = startNode.opacity + (endNode.opacity - startNode.opacity) * tColor;
    const blendMode = tColor < 0.5 ? startNode.blendMode : endNode.blendMode;
    out.push(cubicSegsToPathNode(interpSegs, closed, style, opacity, mode, blendMode));
  }
  return out;
}

function collectDocumentOrder(doc: VectorDocument, wanted: ReadonlySet<string>): string[] {
  const ordered: string[] = [];
  const visit = (nodes: readonly SceneNode[]) => {
    for (const n of nodes) {
      if (wanted.has(n.id)) ordered.push(n.id);
      if (n.type === "group") visit(n.children);
    }
  };
  for (const layer of doc.layers) visit(layer.children);
  return ordered;
}

function cloneToLocal(node: BlendableNode, world: Matrix, toLocal: Matrix, mode: ColorMode): BlendableNode {
  const copy = JSON.parse(JSON.stringify(node)) as BlendableNode;
  copy.id = newId();
  if (
    Math.abs(toLocal[0] - 1) > 1e-6 ||
    Math.abs(toLocal[1]) > 1e-6 ||
    Math.abs(toLocal[2]) > 1e-6 ||
    Math.abs(toLocal[3] - 1) > 1e-6 ||
    Math.abs(toLocal[4]) > 1e-6 ||
    Math.abs(toLocal[5]) > 1e-6
  ) {
    const subs = transformSubpaths(nodeToSubpaths(node), world);
    const localSubs = transformSubpaths(subs, toLocal);
    const parsed = subpathToCubicSegs(localSubs[0] ?? []);
    if (parsed.segs.length > 0) {
      return cubicSegsToPathNode(parsed.segs, parsed.closed, copy.style, copy.opacity, mode, copy.blendMode);
    }
  }
  return copy;
}

/**
 * Creates a live, editable Blend group (`GroupNode` with `blend` metadata) interpolating
 * between 2 or more selected shapes (pairwise when > 2) in one undoable batch.
 */
export function blendCommands(
  doc: VectorDocument,
  ids: readonly string[],
  rawOpts: Partial<BlendOptions> = DEFAULT_BLEND_OPTIONS,
): { commands: Command[]; resultId: string | null } {
  const opts = normalizeBlendMeta(rawOpts);
  let orderedIds: string[];
  if (ids.length === 2 && ids[0] !== ids[1] && isEditable(doc, ids[0]!) && isEditable(doc, ids[1]!)) {
    const a = findNode(doc, ids[0]!)?.node;
    const b = findNode(doc, ids[1]!)?.node;
    if (!isBlendable(a) || !isBlendable(b)) return { commands: [], resultId: null };
    orderedIds = [ids[0]!, ids[1]!];
  } else {
    const wanted = new Set<string>();
    for (const id of ids) {
      if (!isEditable(doc, id)) continue;
      if (isBlendable(findNode(doc, id)?.node)) wanted.add(id);
    }
    if (wanted.size < 2) return { commands: [], resultId: null };
    orderedIds = collectDocumentOrder(doc, wanted);
    if (orderedIds.length < 2) return { commands: [], resultId: null };
  }

  const baseFound = findNode(doc, orderedIds[0]!)!;
  let toLocal: Matrix = IDENTITY;
  if ("type" in baseFound.parent && baseFound.parent.type === "group") {
    const inv = invert(nodeWorldMatrix(doc, baseFound.parent.id));
    if (inv) toLocal = inv;
  }

  const children: SceneNode[] = [];
  for (let i = 0; i < orderedIds.length; i++) {
    const id = orderedIds[i]!;
    const node = findNode(doc, id)!.node as BlendableNode;
    const world = nodeWorldMatrix(doc, id);
    const localMatrix: Matrix = [
      toLocal[0] * world[0] + toLocal[2] * world[1],
      toLocal[1] * world[0] + toLocal[3] * world[1],
      toLocal[0] * world[2] + toLocal[2] * world[3],
      toLocal[1] * world[2] + toLocal[3] * world[3],
      toLocal[0] * world[4] + toLocal[2] * world[5] + toLocal[4],
      toLocal[1] * world[4] + toLocal[3] * world[5] + toLocal[5],
    ];
    if (i === 0) {
      children.push(cloneToLocal(node, world, toLocal, doc.colorMode));
    }
    if (i < orderedIds.length - 1) {
      const nextId = orderedIds[i + 1]!;
      const nextNode = findNode(doc, nextId)!.node as BlendableNode;
      const nextWorld = nodeWorldMatrix(doc, nextId);
      const nextLocalMatrix: Matrix = [
        toLocal[0] * nextWorld[0] + toLocal[2] * nextWorld[1],
        toLocal[1] * nextWorld[0] + toLocal[3] * nextWorld[1],
        toLocal[0] * nextWorld[2] + toLocal[2] * nextWorld[3],
        toLocal[1] * nextWorld[2] + toLocal[3] * nextWorld[3],
        toLocal[0] * nextWorld[4] + toLocal[2] * nextWorld[5] + toLocal[4],
        toLocal[1] * nextWorld[4] + toLocal[3] * nextWorld[5] + toLocal[5],
      ];
      const steps = buildBlendSteps(node, localMatrix, nextNode, nextLocalMatrix, opts, doc.colorMode);
      children.push(...steps);
      children.push(cloneToLocal(nextNode, nextWorld, toLocal, doc.colorMode));
    }
  }

  const finalChildren = opts.reverse ? [...children].reverse() : children;

  const group = createGroup(finalChildren, {
    id: newId(),
    name: "Fusión",
    blend: opts,
  });

  const deleteOrder = collectDocumentOrder(doc, new Set(orderedIds)).reverse();
  const commands: Command[] = [];
  for (const id of deleteOrder) {
    commands.push({ type: "deleteNode", id });
  }
  let insertIndex = baseFound.index;
  for (const id of orderedIds.slice(1)) {
    const f = findNode(doc, id);
    if (f && f.parent.id === baseFound.parent.id && f.index < baseFound.index) {
      insertIndex--;
    }
  }
  commands.push({
    type: "createNode",
    parentId: baseFound.parent.id,
    index: Math.max(0, insertIndex),
    node: group,
  });

  return { commands, resultId: group.id };
}

/** Rebuilds the intermediate steps & stacking direction of an existing live Blend group with updated `opts`. */
export function updateBlendCommands(
  doc: VectorDocument,
  groupId: string,
  rawOpts: Partial<BlendOptions>,
): Command[] {
  if (!isEditable(doc, groupId)) return [];
  const found = findNode(doc, groupId);
  if (!found || !isBlendGroup(found.node)) return [];
  const g = found.node;
  const prevMeta = normalizeBlendMeta(g.blend);
  const nextMeta = normalizeBlendMeta({
    ...prevMeta,
    ...rawOpts,
  });

  const firstChild = g.children[0];
  const lastChild = g.children[g.children.length - 1];
  const startNode = prevMeta.reverse ? lastChild : firstChild;
  const endNode = prevMeta.reverse ? firstChild : lastChild;
  if (!isBlendable(startNode) || !isBlendable(endNode)) return [];

  const invGroup = invert(nodeWorldMatrix(doc, g.id)) ?? IDENTITY;
  const toGroupLocal = (nodeId: string): Matrix => {
    const w = nodeWorldMatrix(doc, nodeId);
    return [
      invGroup[0] * w[0] + invGroup[2] * w[1],
      invGroup[1] * w[0] + invGroup[3] * w[1],
      invGroup[0] * w[2] + invGroup[2] * w[3],
      invGroup[1] * w[2] + invGroup[3] * w[3],
      invGroup[0] * w[4] + invGroup[2] * w[5] + invGroup[4],
      invGroup[1] * w[4] + invGroup[3] * w[5] + invGroup[5],
    ];
  };

  const newSteps = buildBlendSteps(
    startNode,
    toGroupLocal(startNode.id),
    endNode,
    toGroupLocal(endNode.id),
    nextMeta,
    doc.colorMode,
  );

  const orderedSteps = nextMeta.reverse ? [...newSteps].reverse() : newSteps;
  const flipped = Boolean(prevMeta.reverse) !== Boolean(nextMeta.reverse);

  const commands: Command[] = [];
  for (let i = g.children.length - 2; i >= 1; i--) {
    commands.push({ type: "deleteNode", id: g.children[i]!.id });
  }
  if (flipped) {
    commands.push({ type: "moveNode", id: lastChild!.id, parentId: g.id, index: 0 });
  }
  for (let i = 0; i < orderedSteps.length; i++) {
    commands.push({ type: "createNode", parentId: g.id, index: 1 + i, node: orderedSteps[i]! });
  }
  commands.push({
    type: "updateNode",
    id: g.id,
    patch: { blend: nextMeta },
  });
  return commands;
}

/** Expands a live Blend group into a normal editable group of independent paths (unsets `blend` and unlocks all steps). */
export function expandBlendCommands(doc: VectorDocument, groupId: string): Command[] {
  if (!isEditable(doc, groupId)) return [];
  const found = findNode(doc, groupId);
  if (!found || !isBlendGroup(found.node)) return [];
  const cmds: Command[] = [{ type: "updateNode", id: groupId, patch: { blend: null } }];
  for (const child of found.node.children) {
    if (child.locked) {
      cmds.push({ type: "updateNode", id: child.id, patch: { locked: false } });
    }
  }
  return cmds;
}

function collectTouchedBlendIds(
  commands: readonly Command[],
  out: Set<string>,
  touchedParents: Set<string>,
  blendGroupsUpdated: Set<string>,
): void {
  for (const c of commands) {
    if (c.type === "updateNode") {
      out.add(c.id);
      if (Object.prototype.hasOwnProperty.call(c.patch, "blend")) {
        blendGroupsUpdated.add(c.id);
      }
    } else if (c.type === "moveNode") {
      out.add(c.id);
      touchedParents.add(c.parentId);
    } else if (c.type === "createNode") {
      out.add(c.node.id);
      touchedParents.add(c.parentId);
    } else if (c.type === "batch") {
      collectTouchedBlendIds(c.commands, out, touchedParents, blendGroupsUpdated);
    }
  }
}

function collectLiveBlendGroups(doc: VectorDocument): (GroupNode & { blend: BlendMeta })[] {
  const out: (GroupNode & { blend: BlendMeta })[] = [];
  const visit = (nodes: readonly SceneNode[]) => {
    for (const n of nodes) {
      if (isBlendGroup(n)) out.push(n);
      if (n.type === "group") visit(n.children);
    }
  };
  for (const layer of doc.layers) visit(layer.children);
  return out;
}

/**
 * Generates commands to regenerate intermediate steps for any live Blend group whose operator
 * endpoints (`children[0]` or `children[n-1]`) were modified by `commands`.
 */
export function syncLiveBlendsCommands(
  docBefore: VectorDocument,
  docAfter: VectorDocument,
  commands: readonly Command[],
): Command[] {
  if (commands.length === 0) return [];
  const liveBefore = collectLiveBlendGroups(docBefore);
  if (liveBefore.length === 0) return [];

  const touched = new Set<string>();
  const touchedParents = new Set<string>();
  const alreadyUpdated = new Set<string>();
  collectTouchedBlendIds(commands, touched, touchedParents, alreadyUpdated);
  if (touched.size === 0 && touchedParents.size === 0) return [];

  const sync: Command[] = [];
  for (const g of collectLiveBlendGroups(docAfter)) {
    if (alreadyUpdated.has(g.id)) continue;
    if (!isEditable(docAfter, g.id)) continue;
    const firstId = g.children[0]?.id;
    const lastId = g.children[g.children.length - 1]?.id;
    if (
      (firstId && touched.has(firstId)) ||
      (lastId && touched.has(lastId)) ||
      touchedParents.has(g.id)
    ) {
      sync.push(...updateBlendCommands(docAfter, g.id, g.blend));
    }
  }
  return sync;
}

/** Releases a live Blend group back into just its original start and end shapes (removing intermediate steps). */
export function releaseBlendCommands(
  doc: VectorDocument,
  groupId: string,
): { commands: Command[]; releasedIds: string[] } {
  if (!isEditable(doc, groupId)) return { commands: [], releasedIds: [] };
  const found = findNode(doc, groupId);
  if (!found || !isBlendGroup(found.node)) return { commands: [], releasedIds: [] };
  const g = found.node;
  const startNode = g.children[0]!;
  const endNode = g.children[g.children.length - 1]!;
  const invParent =
    "type" in found.parent && found.parent.type === "group"
      ? (invert(nodeWorldMatrix(doc, found.parent.id)) ?? IDENTITY)
      : IDENTITY;

  const rebuild = (child: SceneNode): SceneNode => {
    if (!isBlendable(child)) return JSON.parse(JSON.stringify(child)) as SceneNode;
    return cloneToLocal(child, nodeWorldMatrix(doc, child.id), invParent, doc.colorMode);
  };

  const outA = rebuild(startNode);
  const outB = rebuild(endNode);
  const commands: Command[] = [
    { type: "deleteNode", id: g.id },
    { type: "createNode", parentId: found.parent.id, index: found.index, node: outA },
    { type: "createNode", parentId: found.parent.id, index: found.index + 1, node: outB },
  ];
  return { commands, releasedIds: [outA.id, outB.id] };
}
