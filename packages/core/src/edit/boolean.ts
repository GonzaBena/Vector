import { createGroup } from "../model/factory";
import { newId } from "../model/id";
import { findNode } from "../model/tree";
import type {
  EllipseNode,
  GroupNode,
  PathNode,
  PathPoint,
  Point,
  RectNode,
  SceneNode,
  VectorDocument,
} from "../model/types";
import type { Command } from "../commands/types";
import { nodeWorldMatrix } from "../geometry/bounds";
import { applyToPoint, IDENTITY, invert, type Matrix } from "../geometry/matrix";
import { nodeToSubpaths, transformSubpaths, type Subpath } from "../geometry/shapes";
import { volumeOf } from "./common";
import { isEditable } from "./hit";

export type BooleanOp = "unite" | "subtract" | "intersect" | "exclude" | "divide";

export type DividedPiece = {
  subpaths: PathNode["subpaths"];
  /** Index into the input `shapes` array of the topmost shape covering this region. */
  sourceIndex: number;
};

type PolyPoint = { x: number; y: number };
type Seg = { a: PolyPoint; b: PolyPoint; curved: boolean };
type Ring = { points: PolyPoint[]; curved: boolean[]; minX: number; minY: number; maxX: number; maxY: number };

const SNAP_EPS = 1e-5;
const FLAT_TOL = 0.02;
const MAX_SUBDIV_DEPTH = 10;
const FIT_TOL = 0.03;

// ---------- 1. Flatten subpaths into closed rings ----------

function cubicPoint(p0: PolyPoint, p1: PolyPoint, p2: PolyPoint, p3: PolyPoint, t: number): PolyPoint {
  const u = 1 - t;
  const u2 = u * u;
  const t2 = t * t;
  return {
    x: u2 * u * p0.x + 3 * u2 * t * p1.x + 3 * u * t2 * p2.x + t2 * t * p3.x,
    y: u2 * u * p0.y + 3 * u2 * t * p1.y + 3 * u * t2 * p2.y + t2 * t * p3.y,
  };
}

function pointToLineDistSq(p: PolyPoint, a: PolyPoint, b: PolyPoint): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-18) {
    const ex = p.x - a.x;
    const ey = p.y - a.y;
    return ex * ex + ey * ey;
  }
  const cross = (p.x - a.x) * dy - (p.y - a.y) * dx;
  return (cross * cross) / len2;
}

function flattenCubic(
  p0: PolyPoint,
  p1: PolyPoint,
  p2: PolyPoint,
  p3: PolyPoint,
  outPts: PolyPoint[],
  outCurved: boolean[],
  depth = 0,
): void {
  const tolSq = FLAT_TOL * FLAT_TOL;
  const d1 = pointToLineDistSq(p1, p0, p3);
  const d2 = pointToLineDistSq(p2, p0, p3);
  const chordSq = (p3.x - p0.x) ** 2 + (p3.y - p0.y) ** 2;
  if (!Number.isFinite(d1) || !Number.isFinite(d2)) return;
  // Also subdivide if control points bulge beyond endpoints when chord is tiny
  const bulge =
    chordSq < 1e-12 &&
    ((p1.x - p0.x) ** 2 + (p1.y - p0.y) ** 2 > tolSq || (p2.x - p0.x) ** 2 + (p2.y - p0.y) ** 2 > tolSq);
  if (depth >= MAX_SUBDIV_DEPTH || (!bulge && d1 <= tolSq && d2 <= tolSq)) {
    outPts.push(p3);
    outCurved.push(true);
    return;
  }
  const q0 = { x: (p0.x + p1.x) * 0.5, y: (p0.y + p1.y) * 0.5 };
  const q1 = { x: (p1.x + p2.x) * 0.5, y: (p1.y + p2.y) * 0.5 };
  const q2 = { x: (p2.x + p3.x) * 0.5, y: (p2.y + p3.y) * 0.5 };
  const r0 = { x: (q0.x + q1.x) * 0.5, y: (q0.y + q1.y) * 0.5 };
  const r1 = { x: (q1.x + q2.x) * 0.5, y: (q1.y + q2.y) * 0.5 };
  const m = { x: (r0.x + r1.x) * 0.5, y: (r0.y + r1.y) * 0.5 };
  flattenCubic(p0, q0, r0, m, outPts, outCurved, depth + 1);
  flattenCubic(m, r1, q2, p3, outPts, outCurved, depth + 1);
}

function subpathToRing(sub: Subpath): Ring | null {
  const pts: PolyPoint[] = [];
  const curved: boolean[] = [];
  let cur: PolyPoint | null = null;
  let start: PolyPoint | null = null;

  for (const seg of sub) {
    if (seg.type === "M") {
      cur = { x: seg.x, y: seg.y };
      start = cur;
      pts.push(cur);
    } else if (seg.type === "L") {
      if (!cur) continue;
      if (Math.hypot(seg.x - cur.x, seg.y - cur.y) > 1e-8) {
        cur = { x: seg.x, y: seg.y };
        pts.push(cur);
        curved.push(false);
      }
    } else if (seg.type === "C") {
      if (!cur) continue;
      const p1 = { x: seg.x1, y: seg.y1 };
      const p2 = { x: seg.x2, y: seg.y2 };
      const p3 = { x: seg.x, y: seg.y };
      flattenCubic(cur, p1, p2, p3, pts, curved);
      cur = p3;
    } else if (seg.type === "Z") {
      if (cur && start && Math.hypot(cur.x - start.x, cur.y - start.y) > 1e-8) {
        curved.push(false);
      } else if (pts.length > 1 && start && Math.hypot(pts[pts.length - 1]!.x - start.x, pts[pts.length - 1]!.y - start.y) <= 1e-8) {
        pts.pop();
      }
    }
  }

  // Implicitly close if last point repeats first
  if (pts.length > 1 && Math.hypot(pts[pts.length - 1]!.x - pts[0]!.x, pts[pts.length - 1]!.y - pts[0]!.y) <= 1e-8) {
    pts.pop();
  }
  while (curved.length < pts.length) curved.push(false);
  if (curved.length > pts.length) curved.length = pts.length;
  if (pts.length < 3) return null;

  let area2 = 0;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    area2 += a.x * b.y - b.x * a.y;
    if (a.x < minX) minX = a.x;
    if (a.y < minY) minY = a.y;
    if (a.x > maxX) maxX = a.x;
    if (a.y > maxY) maxY = a.y;
  }
  if (Math.abs(area2) < 1e-9) return null;
  return { points: pts, curved, minX, minY, maxX, maxY };
}

function subpathsToRings(subs: Subpath[]): Ring[] {
  const out: Ring[] = [];
  for (const s of subs) {
    const r = subpathToRing(s);
    if (r) out.push(r);
  }
  return out;
}

// ---------- 2. Exact winding-number point-in-shape test ----------

function isLeft(a: PolyPoint, b: PolyPoint, p: PolyPoint): number {
  return (b.x - a.x) * (p.y - a.y) - (p.x - a.x) * (b.y - a.y);
}

function windingNumber(rings: readonly Ring[], p: PolyPoint): number {
  let wn = 0;
  for (const r of rings) {
    if (p.x < r.minX - 1e-7 || p.x > r.maxX + 1e-7 || p.y < r.minY - 1e-7 || p.y > r.maxY + 1e-7) continue;
    const pts = r.points;
    const n = pts.length;
    for (let i = 0; i < n; i++) {
      const a = pts[i]!;
      const b = pts[(i + 1) % n]!;
      if (a.y <= p.y) {
        if (b.y > p.y && isLeft(a, b, p) > 0) wn++;
      } else {
        if (b.y <= p.y && isLeft(a, b, p) < 0) wn--;
      }
    }
  }
  return wn;
}

function pointInsideRings(rings: readonly Ring[], p: PolyPoint): boolean {
  return windingNumber(rings, p) !== 0;
}

// ---------- 3. Planar arrangement: split all segments at every intersection ----------

function segmentIntersections(a1: PolyPoint, a2: PolyPoint, b1: PolyPoint, b2: PolyPoint): [number[], number[]] {
  const ax = a2.x - a1.x;
  const ay = a2.y - a1.y;
  const bx = b2.x - b1.x;
  const by = b2.y - b1.y;
  const lenA2 = ax * ax + ay * ay;
  const lenB2 = bx * bx + by * by;
  if (lenA2 < 1e-16 || lenB2 < 1e-16) return [[], []];

  const denom = ax * by - ay * bx;
  const lenA = Math.sqrt(lenA2);
  const lenB = Math.sqrt(lenB2);
  const tsA: number[] = [];
  const tsB: number[] = [];

  if (Math.abs(denom) > 1e-10 * lenA * lenB) {
    const dx = b1.x - a1.x;
    const dy = b1.y - a1.y;
    const t = (dx * by - dy * bx) / denom;
    const u = (dx * ay - dy * ax) / denom;
    const epsT = SNAP_EPS / lenA;
    const epsU = SNAP_EPS / lenB;
    if (t >= -epsT && t <= 1 + epsT && u >= -epsU && u <= 1 + epsU) {
      const tc = Math.max(0, Math.min(1, t));
      const uc = Math.max(0, Math.min(1, u));
      if (tc > epsT && tc < 1 - epsT) tsA.push(tc);
      if (uc > epsU && uc < 1 - epsU) tsB.push(uc);
    }
    return [tsA, tsB];
  }

  // Parallel / nearly collinear: check if distance between lines <= SNAP_EPS
  const distSq = pointToLineDistSq(b1, a1, a2);
  if (distSq > SNAP_EPS * SNAP_EPS) return [[], []];

  // Project B endpoints onto A
  const projOnA = (p: PolyPoint) => ((p.x - a1.x) * ax + (p.y - a1.y) * ay) / lenA2;
  const projOnB = (p: PolyPoint) => ((p.x - b1.x) * bx + (p.y - b1.y) * by) / lenB2;
  const epsT = SNAP_EPS / lenA;
  const epsU = SNAP_EPS / lenB;
  for (const p of [b1, b2]) {
    const t = projOnA(p);
    if (t > epsT && t < 1 - epsT) tsA.push(t);
  }
  for (const p of [a1, a2]) {
    const u = projOnB(p);
    if (u > epsU && u < 1 - epsU) tsB.push(u);
  }
  return [tsA, tsB];
}

function pointToSegDistSq(p: PolyPoint, a: PolyPoint, b: PolyPoint): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-18) return (p.x - a.x) ** 2 + (p.y - a.y) ** 2;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  const cx = a.x + dx * t;
  const cy = a.y + dy * t;
  return (p.x - cx) ** 2 + (p.y - cy) ** 2;
}

class VertexPool {
  readonly coords: PolyPoint[] = [];
  private readonly buckets = new Map<string, number[]>();
  private readonly cell = SNAP_EPS * 2;

  intern(p: PolyPoint): number {
    const gx = Math.round(p.x / this.cell);
    const gy = Math.round(p.y / this.cell);
    const eps2 = SNAP_EPS * SNAP_EPS;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const list = this.buckets.get(`${gx + dx},${gy + dy}`);
        if (!list) continue;
        for (const id of list) {
          const q = this.coords[id]!;
          const d2 = (q.x - p.x) ** 2 + (q.y - p.y) ** 2;
          if (d2 <= eps2) return id;
        }
      }
    }
    const id = this.coords.length;
    this.coords.push({ x: p.x, y: p.y });
    const key = `${gx},${gy}`;
    let list = this.buckets.get(key);
    if (!list) {
      list = [];
      this.buckets.set(key, list);
    }
    list.push(id);
    return id;
  }
}

function evalPredicate(op: Exclude<BooleanOp, "divide">, inside: boolean[]): boolean {
  switch (op) {
    case "unite":
      return inside.some(Boolean);
    case "subtract":
      return inside[0] === true && !inside.slice(1).some(Boolean);
    case "intersect":
      return inside.every(Boolean);
    case "exclude": {
      let count = 0;
      for (const b of inside) if (b) count++;
      return count % 2 === 1;
    }
  }
}

// ---------- 4. Simplify collinear straight runs & fit cubic Béziers to curved runs ----------

function simplifyAndConvertLoop(
  pts: PolyPoint[],
  edgeCurved: boolean[],
): { closed: true; points: PathPoint[] } | null {
  if (pts.length < 3) return null;

  // Step A: merge consecutive collinear straight edges
  const cleanPts: PolyPoint[] = [];
  const cleanCurved: boolean[] = [];
  const n0 = pts.length;
  for (let i = 0; i < n0; i++) {
    const prevIdx = (i - 1 + n0) % n0;
    const nextIdx = (i + 1) % n0;
    const prevCurved = edgeCurved[prevIdx]!;
    const curCurved = edgeCurved[i]!;
    if (!prevCurved && !curCurved) {
      const prev = pts[prevIdx]!;
      const cur = pts[i]!;
      const next = pts[nextIdx]!;
      const dx1 = cur.x - prev.x;
      const dy1 = cur.y - prev.y;
      const dx2 = next.x - cur.x;
      const dy2 = next.y - cur.y;
      const l1 = Math.hypot(dx1, dy1);
      const l2 = Math.hypot(dx2, dy2);
      if (l1 > 1e-9 && l2 > 1e-9) {
        const dot = (dx1 * dx2 + dy1 * dy2) / (l1 * l2);
        const dist = Math.sqrt(pointToLineDistSq(cur, prev, next));
        if (dot > 0.99999 && dist < 1e-4) continue;
      }
    }
    cleanPts.push(pts[i]!);
    cleanCurved.push(curCurved);
  }

  if (cleanPts.length < 3) return null;

  // Step B: build segments (straight lines stay L; contiguous curved chains are fitted to cubic Béziers)
  const n = cleanPts.length;
  // Find a starting index that is NOT in the middle of a curved chain (if any straight edge exists)
  let startIdx = 0;
  for (let i = 0; i < n; i++) {
    const prevCurved = cleanCurved[(i - 1 + n) % n]!;
    const curCurved = cleanCurved[i]!;
    if (!prevCurved && curCurved) {
      startIdx = i;
      break;
    }
    if (!curCurved) startIdx = i;
  }

  const orderedPts: PolyPoint[] = [];
  const orderedCurved: boolean[] = [];
  for (let i = 0; i < n; i++) {
    const idx = (startIdx + i) % n;
    orderedPts.push(cleanPts[idx]!);
    orderedCurved.push(cleanCurved[idx]!);
  }

  type CubicSeg = { p0: PolyPoint; c1: PolyPoint | null; c2: PolyPoint | null; p3: PolyPoint };
  const segs: CubicSeg[] = [];

  let i = 0;
  while (i < n) {
    if (!orderedCurved[i]) {
      const a = orderedPts[i]!;
      const b = orderedPts[(i + 1) % n]!;
      segs.push({ p0: a, c1: null, c2: null, p3: b });
      i++;
      continue;
    }
    // Collect maximal curved run (splitting at sharp corners > 35 deg inside the curved run)
    const chain: PolyPoint[] = [orderedPts[i]!];
    while (i < n && orderedCurved[i]) {
      const nextPt = orderedPts[(i + 1) % n]!;
      chain.push(nextPt);
      i++;
      if (i < n && orderedCurved[i]) {
        // Check corner sharpness at nextPt
        const prev = chain[chain.length - 2]!;
        const after = orderedPts[(i + 1) % n]!;
        const ux = nextPt.x - prev.x;
        const uy = nextPt.y - prev.y;
        const vx = after.x - nextPt.x;
        const vy = after.y - nextPt.y;
        const lu = Math.hypot(ux, uy);
        const lv = Math.hypot(vx, vy);
        if (lu > 1e-8 && lv > 1e-8 && (ux * vx + uy * vy) / (lu * lv) < 0.8) {
          break;
        }
      }
    }
    if (chain.length <= 2) {
      segs.push({ p0: chain[0]!, c1: null, c2: null, p3: chain[1]! });
    } else {
      const fitted = fitCurveChain(chain, FIT_TOL);
      for (const c of fitted) segs.push(c);
    }
  }

  if (segs.length === 0) return null;

  // Convert CubicSeg[] into closed PathPoint[]
  const pathPoints: PathPoint[] = segs.map((s) => ({
    x: s.p0.x,
    y: s.p0.y,
    in: null,
    out: s.c1,
    kind: "corner",
  }));
  for (let k = 0; k < segs.length; k++) {
    const nextIdx = (k + 1) % segs.length;
    pathPoints[nextIdx]!.in = segs[k]!.c2;
  }
  // Classify smooth/symmetric corners
  for (const p of pathPoints) {
    if (p.in && p.out) {
      const ax = p.in.x - p.x;
      const ay = p.in.y - p.y;
      const bx = p.out.x - p.x;
      const by = p.out.y - p.y;
      const la = Math.hypot(ax, ay);
      const lb = Math.hypot(bx, by);
      if (la > 1e-6 && lb > 1e-6) {
        const cross = Math.abs(ax * by - ay * bx) / (la * lb);
        const dot = (ax * bx + ay * by) / (la * lb);
        if (cross < 0.02 && dot < -0.98) {
          p.kind = Math.abs(la - lb) < 0.02 * Math.max(la, lb) ? "symmetric" : "smooth";
        }
      }
    }
  }
  return { closed: true, points: pathPoints };
}

// Philip Schneider cubic Bézier curve fitting for smooth curved runs
function unitVec(dx: number, dy: number): PolyPoint {
  const l = Math.hypot(dx, dy);
  return l > 1e-12 ? { x: dx / l, y: dy / l } : { x: 1, y: 0 };
}

function fitCurveChain(
  pts: PolyPoint[],
  tol: number,
): { p0: PolyPoint; c1: PolyPoint | null; c2: PolyPoint | null; p3: PolyPoint }[] {
  const tHat1 = unitVec(pts[1]!.x - pts[0]!.x, pts[1]!.y - pts[0]!.y);
  const last = pts.length - 1;
  const tHat2 = unitVec(pts[last - 1]!.x - pts[last]!.x, pts[last - 1]!.y - pts[last]!.y);
  return fitCubicRecursive(pts, 0, last, tHat1, tHat2, tol);
}

function fitCubicRecursive(
  pts: PolyPoint[],
  first: number,
  last: number,
  tHat1: PolyPoint,
  tHat2: PolyPoint,
  tol: number,
): { p0: PolyPoint; c1: PolyPoint | null; c2: PolyPoint | null; p3: PolyPoint }[] {
  const n = last - first + 1;
  if (n <= 2) {
    return [{ p0: pts[first]!, c1: null, c2: null, p3: pts[last]! }];
  }

  // Chord-length parameterization
  const u: number[] = [0];
  for (let i = first + 1; i <= last; i++) {
    u.push(u[u.length - 1]! + Math.hypot(pts[i]!.x - pts[i - 1]!.x, pts[i]!.y - pts[i - 1]!.y));
  }
  const totalLen = u[u.length - 1]!;
  if (totalLen < 1e-9) return [];
  for (let i = 1; i < u.length; i++) u[i] = u[i]! / totalLen;

  const [c1, c2] = generateBezier(pts, first, last, u, tHat1, tHat2);
  let maxErr = 0;
  let splitIdx = Math.floor((first + last) / 2);
  for (let i = first + 1; i < last; i++) {
    const q = cubicPoint(pts[first]!, c1, c2, pts[last]!, u[i - first]!);
    const err = Math.hypot(q.x - pts[i]!.x, q.y - pts[i]!.y);
    if (err > maxErr) {
      maxErr = err;
      splitIdx = i;
    }
  }

  if (maxErr <= tol) {
    return [{ p0: pts[first]!, c1, c2, p3: pts[last]! }];
  }

  // Split at point of maximum error
  if (splitIdx <= first) splitIdx = first + 1;
  if (splitIdx >= last) splitIdx = last - 1;
  const v1 = unitVec(pts[splitIdx - 1]!.x - pts[splitIdx]!.x, pts[splitIdx - 1]!.y - pts[splitIdx]!.y);
  const v2 = unitVec(pts[splitIdx]!.x - pts[splitIdx + 1]!.x, pts[splitIdx]!.y - pts[splitIdx + 1]!.y);
  const tCenter = unitVec(v1.x + v2.x, v1.y + v2.y);
  const left = fitCubicRecursive(pts, first, splitIdx, tHat1, tCenter, tol);
  const right = fitCubicRecursive(pts, splitIdx, last, { x: -tCenter.x, y: -tCenter.y }, tHat2, tol);
  return [...left, ...right];
}

function generateBezier(
  pts: PolyPoint[],
  first: number,
  last: number,
  u: number[],
  tHat1: PolyPoint,
  tHat2: PolyPoint,
): [PolyPoint, PolyPoint] {
  const p0 = pts[first]!;
  const p3 = pts[last]!;
  let c00 = 0;
  let c01 = 0;
  let c11 = 0;
  let x0 = 0;
  let x1 = 0;

  for (let i = first; i <= last; i++) {
    const t = u[i - first]!;
    const mt = 1 - t;
    const b0 = mt * mt * mt;
    const b1 = 3 * mt * mt * t;
    const b2 = 3 * mt * t * t;
    const b3 = t * t * t;
    const a1x = tHat1.x * b1;
    const a1y = tHat1.y * b1;
    const a2x = tHat2.x * b2;
    const a2y = tHat2.y * b2;
    c00 += a1x * a1x + a1y * a1y;
    c01 += a1x * a2x + a1y * a2y;
    c11 += a2x * a2x + a2y * a2y;

    const tmpX = pts[i]!.x - (p0.x * (b0 + b1) + p3.x * (b2 + b3));
    const tmpY = pts[i]!.y - (p0.y * (b0 + b1) + p3.y * (b2 + b3));
    x0 += a1x * tmpX + a1y * tmpY;
    x1 += a2x * tmpX + a2y * tmpY;
  }

  const det = c00 * c11 - c01 * c01;
  const chord = Math.hypot(p3.x - p0.x, p3.y - p0.y);
  let alphaL = Math.abs(det) > 1e-12 ? (x0 * c11 - x1 * c01) / det : 0;
  let alphaR = Math.abs(det) > 1e-12 ? (c00 * x1 - c01 * x0) / det : 0;

  if (alphaL < 1e-6 * chord || alphaR < 1e-6 * chord || alphaL > chord * 2 || alphaR > chord * 2) {
    alphaL = chord / 3;
    alphaR = chord / 3;
  }

  return [
    { x: p0.x + tHat1.x * alphaL, y: p0.y + tHat1.y * alphaL },
    { x: p3.x + tHat2.x * alphaR, y: p3.y + tHat2.y * alphaR },
  ];
}

// ---------- 5. Core boolean operation on Subpath[][] ----------

// ---------- 5. Shared planar arrangement + boolean / divide operations ----------

type ClassifiedEdge = {
  u: number;
  v: number;
  curved: boolean;
  posInside: boolean[];
  negInside: boolean[];
};

type Arrangement = {
  pool: VertexPool;
  edges: ClassifiedEdge[];
};

function buildArrangement(shapes: readonly Subpath[][]): Arrangement | null {
  if (shapes.length < 2) return null;
  const shapeRings = shapes.map(subpathsToRings);
  if (shapeRings.some((r) => r.length === 0)) return null;

  const rawSegs: (Seg & { minX: number; minY: number; maxX: number; maxY: number })[] = [];
  for (const rings of shapeRings) {
    for (const ring of rings) {
      const pts = ring.points;
      const n = pts.length;
      for (let i = 0; i < n; i++) {
        const a = pts[i]!;
        const b = pts[(i + 1) % n]!;
        if (Math.hypot(b.x - a.x, b.y - a.y) < 1e-7) continue;
        rawSegs.push({
          a,
          b,
          curved: ring.curved[i]!,
          minX: Math.min(a.x, b.x),
          minY: Math.min(a.y, b.y),
          maxX: Math.max(a.x, b.x),
          maxY: Math.max(a.y, b.y),
        });
      }
    }
  }
  if (rawSegs.length === 0) return null;

  const splits: number[][] = rawSegs.map(() => []);
  for (let i = 0; i < rawSegs.length; i++) {
    const si = rawSegs[i]!;
    for (let j = i + 1; j < rawSegs.length; j++) {
      const sj = rawSegs[j]!;
      if (
        si.maxX + SNAP_EPS < sj.minX ||
        sj.maxX + SNAP_EPS < si.minX ||
        si.maxY + SNAP_EPS < sj.minY ||
        sj.maxY + SNAP_EPS < si.minY
      ) {
        continue;
      }
      const [tsA, tsB] = segmentIntersections(si.a, si.b, sj.a, sj.b);
      for (const t of tsA) splits[i]!.push(t);
      for (const u of tsB) splits[j]!.push(u);
    }
  }

  const pool = new VertexPool();
  type Edge = { u: number; v: number; curved: boolean; minX: number; minY: number; maxX: number; maxY: number };
  const edgeMap = new Map<string, Edge>();

  for (let i = 0; i < rawSegs.length; i++) {
    const s = rawSegs[i]!;
    const ts = splits[i]!;
    ts.sort((x, y) => x - y);
    const params = [0];
    for (const t of ts) {
      if (t > params[params.length - 1]! + 1e-6 && t < 1 - 1e-6) params.push(t);
    }
    params.push(1);

    for (let k = 0; k < params.length - 1; k++) {
      const t0 = params[k]!;
      const t1 = params[k + 1]!;
      const p0 = { x: s.a.x + (s.b.x - s.a.x) * t0, y: s.a.y + (s.b.y - s.a.y) * t0 };
      const p1 = { x: s.a.x + (s.b.x - s.a.x) * t1, y: s.a.y + (s.b.y - s.a.y) * t1 };
      const u = pool.intern(p0);
      const v = pool.intern(p1);
      if (u === v) continue;
      const a = Math.min(u, v);
      const b = Math.max(u, v);
      const key = `${a}:${b}`;
      const existing = edgeMap.get(key);
      if (existing) {
        existing.curved = existing.curved || s.curved;
      } else {
        const pa = pool.coords[a]!;
        const pb = pool.coords[b]!;
        edgeMap.set(key, {
          u: a,
          v: b,
          curved: s.curved,
          minX: Math.min(pa.x, pb.x),
          minY: Math.min(pa.y, pb.y),
          maxX: Math.max(pa.x, pb.x),
          maxY: Math.max(pa.y, pb.y),
        });
      }
    }
  }

  const rawEdges = [...edgeMap.values()];
  if (rawEdges.length === 0) return null;

  const classified: ClassifiedEdge[] = [];
  for (let i = 0; i < rawEdges.length; i++) {
    const e = rawEdges[i]!;
    const pu = pool.coords[e.u]!;
    const pv = pool.coords[e.v]!;
    const dx = pv.x - pu.x;
    const dy = pv.y - pu.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-8) continue;

    const mid = { x: (pu.x + pv.x) * 0.5, y: (pu.y + pv.y) * 0.5 };
    let minDistSq = (len * 0.25) ** 2;
    for (let j = 0; j < rawEdges.length; j++) {
      if (j === i) continue;
      const o = rawEdges[j]!;
      const r = Math.sqrt(minDistSq);
      if (mid.x + r < o.minX || mid.x - r > o.maxX || mid.y + r < o.minY || mid.y - r > o.maxY) continue;
      const d2 = pointToSegDistSq(mid, pool.coords[o.u]!, pool.coords[o.v]!);
      if (d2 < minDistSq) minDistSq = d2;
    }

    const delta = Math.max(1e-7, Math.min(len * 0.25, Math.sqrt(minDistSq) * 0.25, 1e-2));
    // Normal pointing to the +cross side (CW interior in Y-down coordinates)
    const nx = -dy / len;
    const ny = dx / len;
    const posPt = { x: mid.x + nx * delta, y: mid.y + ny * delta };
    const negPt = { x: mid.x - nx * delta, y: mid.y - ny * delta };

    const posInside = shapeRings.map((rings) => pointInsideRings(rings, posPt));
    const negInside = shapeRings.map((rings) => pointInsideRings(rings, negPt));
    classified.push({ u: e.u, v: e.v, curved: e.curved, posInside, negInside });
  }

  return { pool, edges: classified };
}

type DirectedHalfEdge = {
  from: number;
  to: number;
  curved: boolean;
  sourceIndex: number;
  used: boolean;
};

type TracedLoop = {
  pts: PolyPoint[];
  curved: boolean[];
  signedArea2: number;
  sourceIndex: number;
};

function stitchHalfEdges(pool: VertexPool, halfEdges: DirectedHalfEdge[]): TracedLoop[] {
  if (halfEdges.length === 0) return [];
  const outgoing = new Map<number, DirectedHalfEdge[]>();
  for (const h of halfEdges) {
    let list = outgoing.get(h.from);
    if (!list) {
      list = [];
      outgoing.set(h.from, list);
    }
    list.push(h);
  }

  const TWO_PI = Math.PI * 2;
  const loops: TracedLoop[] = [];

  for (const start of halfEdges) {
    if (start.used) continue;
    const loopPts: PolyPoint[] = [];
    const loopCurved: boolean[] = [];
    let cur: DirectedHalfEdge | undefined = start;
    let guard = 0;

    while (cur && !cur.used && guard <= halfEdges.length + 1) {
      guard++;
      cur.used = true;
      loopPts.push(pool.coords[cur.from]!);
      loopCurved.push(cur.curved);

      if (cur.to === start.from) break;
      const candidates: DirectedHalfEdge[] = outgoing.get(cur.to)?.filter((h) => !h.used) ?? [];
      if (candidates.length === 0) break;
      if (candidates.length === 1) {
        cur = candidates[0];
        continue;
      }

      // Pick the sharpest turn hugging the +cross interior side (avoiding the reverse twin unless forced)
      const prevPt = pool.coords[cur.from]!;
      const curPt = pool.coords[cur.to]!;
      const inAngle = Math.atan2(prevPt.y - curPt.y, prevPt.x - curPt.x);
      let best: DirectedHalfEdge | undefined;
      let bestTurn = Infinity;
      for (const cand of candidates) {
        const nextPt = pool.coords[cand.to]!;
        const outAngle = Math.atan2(nextPt.y - curPt.y, nextPt.x - curPt.x);
        let turn = (inAngle - outAngle) % TWO_PI;
        if (turn <= 1e-9) turn += TWO_PI;
        // Deprioritize exact 180-deg backtrack onto the reverse twin
        if (cand.to === cur.from) turn += TWO_PI;
        if (turn < bestTurn) {
          bestTurn = turn;
          best = cand;
        }
      }
      cur = best;
    }

    if (loopPts.length >= 3) {
      let area2 = 0;
      for (let i = 0; i < loopPts.length; i++) {
        const a = loopPts[i]!;
        const b = loopPts[(i + 1) % loopPts.length]!;
        area2 += a.x * b.y - b.x * a.y;
      }
      if (Math.abs(area2) > 1e-7) {
        loops.push({ pts: loopPts, curved: loopCurved, signedArea2: area2, sourceIndex: start.sourceIndex });
      }
    }
  }

  return loops;
}

/**
 * Performs a 2D boolean operation (`unite`, `subtract`, `intersect`, `exclude`) across two or more
 * closed vector shapes (each represented as a list of subpaths in a shared coordinate space).
 * Returns resulting `PathNode["subpaths"]` in the same coordinate space.
 */
export function booleanSubpaths(
  shapes: readonly Subpath[][],
  op: Exclude<BooleanOp, "divide">,
): PathNode["subpaths"] {
  const arr = buildArrangement(shapes);
  if (!arr) return [];

  const halfEdges: DirectedHalfEdge[] = [];
  for (const e of arr.edges) {
    const keepPos = evalPredicate(op, e.posInside);
    const keepNeg = evalPredicate(op, e.negInside);
    if (keepPos === keepNeg) continue;
    if (keepPos) {
      halfEdges.push({ from: e.u, to: e.v, curved: e.curved, sourceIndex: 0, used: false });
    } else {
      halfEdges.push({ from: e.v, to: e.u, curved: e.curved, sourceIndex: 0, used: false });
    }
  }

  const loops = stitchHalfEdges(arr.pool, halfEdges);
  const resultSubpaths: PathNode["subpaths"] = [];
  for (const loop of loops) {
    const converted = simplifyAndConvertLoop(loop.pts, loop.curved);
    if (converted) resultSubpaths.push(converted);
  }
  return resultSubpaths;
}

function topCoveringIndex(inside: readonly boolean[]): number {
  for (let i = inside.length - 1; i >= 0; i--) {
    if (inside[i]) return i;
  }
  return -1;
}

function sameMask(a: readonly boolean[], b: readonly boolean[]): boolean {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function ringFromPoints(pts: PolyPoint[]): Ring {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { points: pts, curved: pts.map(() => false), minX, minY, maxX, maxY };
}

/**
 * Splits overlapping vector shapes into individual non-overlapping regions (like Illustrator's
 * Pathfinder Divide). Each returned piece has its own closed subpath(s) (including any interior
 * holes carved out by enclosed shapes) and the `sourceIndex` of the topmost shape covering it.
 */
export function divideSubpaths(shapes: readonly Subpath[][]): DividedPiece[] {
  const arr = buildArrangement(shapes);
  if (!arr) return [];

  const halfEdges: DirectedHalfEdge[] = [];
  for (const e of arr.edges) {
    // Only keep edges where the set of covering shapes actually changes across the edge
    if (sameMask(e.posInside, e.negInside)) continue;
    const posTop = topCoveringIndex(e.posInside);
    const negTop = topCoveringIndex(e.negInside);
    if (posTop >= 0) {
      halfEdges.push({ from: e.u, to: e.v, curved: e.curved, sourceIndex: posTop, used: false });
    }
    if (negTop >= 0) {
      halfEdges.push({ from: e.v, to: e.u, curved: e.curved, sourceIndex: negTop, used: false });
    }
  }

  const loops = stitchHalfEdges(arr.pool, halfEdges);
  if (loops.length === 0) return [];

  type OuterPiece = {
    ring: Ring;
    area: number;
    sourceIndex: number;
    subpaths: PathNode["subpaths"];
  };

  const outers: OuterPiece[] = [];
  const holes: { loop: TracedLoop; subpath: PathNode["subpaths"][number] }[] = [];

  for (const loop of loops) {
    const sub = simplifyAndConvertLoop(loop.pts, loop.curved);
    if (!sub) continue;
    if (loop.signedArea2 > 0) {
      outers.push({
        ring: ringFromPoints(loop.pts),
        area: loop.signedArea2 * 0.5,
        sourceIndex: loop.sourceIndex,
        subpaths: [sub],
      });
    } else {
      holes.push({ loop, subpath: sub });
    }
  }

  // Assign each hole loop to the smallest positive-area outer piece enclosing it
  for (const h of holes) {
    const probe = h.loop.pts[0]!;
    let parent: OuterPiece | null = null;
    for (const o of outers) {
      if (pointInsideRings([o.ring], probe)) {
        if (!parent || o.area < parent.area) parent = o;
      }
    }
    if (parent) parent.subpaths.push(h.subpath);
  }

  // Keep stacking order consistent: bottom-most source shapes first
  outers.sort((a, b) => a.sourceIndex - b.sourceIndex);
  return outers.map((o) => ({ subpaths: o.subpaths, sourceIndex: o.sourceIndex }));
}

// ---------- 6. Document-level Pathfinder commands ----------

const BOOLEAN_TYPES = new Set<SceneNode["type"]>(["rect", "ellipse", "path"]);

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

/** True when at least two editable vector shapes (`rect`, `ellipse`, `path`) are selected. */
export function canBoolean(doc: VectorDocument, ids: readonly string[]): boolean {
  let count = 0;
  for (const id of new Set(ids)) {
    if (!isEditable(doc, id)) continue;
    const node = findNode(doc, id)?.node;
    if (node && BOOLEAN_TYPES.has(node.type)) count++;
    if (count >= 2) return true;
  }
  return false;
}

function buildNormalizedPathNode(
  worldSubpaths: PathNode["subpaths"],
  toLocal: Matrix,
  sourceNode: RectNode | EllipseNode | PathNode,
): PathNode {
  const localSubpaths: PathNode["subpaths"] = worldSubpaths.map((sp) => ({
    closed: sp.closed,
    points: sp.points.map((p) => {
      const lp = applyToPoint(toLocal, p);
      return {
        x: lp.x,
        y: lp.y,
        in: p.in ? applyToPoint(toLocal, p.in) : null,
        out: p.out ? applyToPoint(toLocal, p.out) : null,
        kind: p.kind,
      };
    }),
  }));

  let minX = Infinity;
  let minY = Infinity;
  for (const sp of localSubpaths) {
    for (const p of sp.points) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
    }
  }
  if (!Number.isFinite(minX)) minX = 0;
  if (!Number.isFinite(minY)) minY = 0;

  const normalizedSubpaths: PathNode["subpaths"] = localSubpaths.map((sp) => ({
    closed: sp.closed,
    points: sp.points.map((p) => ({
      x: p.x - minX,
      y: p.y - minY,
      in: p.in ? { x: p.in.x - minX, y: p.in.y - minY } : null,
      out: p.out ? { x: p.out.x - minX, y: p.out.y - minY } : null,
      kind: p.kind,
    })),
  }));

  return {
    id: newId(),
    ...(sourceNode.name ? { name: sourceNode.name } : {}),
    type: "path",
    transform: { x: minX, y: minY, rotation: 0, scaleX: 1, scaleY: 1 },
    opacity: sourceNode.opacity,
    ...(sourceNode.blendMode ? { blendMode: sourceNode.blendMode } : {}),
    visible: sourceNode.visible,
    locked: false,
    style: JSON.parse(JSON.stringify(sourceNode.style)) as PathNode["style"],
    ...(sourceNode.effects
      ? { effects: JSON.parse(JSON.stringify(sourceNode.effects)) as NonNullable<PathNode["effects"]> }
      : {}),
    ...volumeOf(sourceNode),
    subpaths: normalizedSubpaths,
  };
}

/**
 * Builds undoable commands applying Pathfinder boolean `op` to the selected vector shapes.
 * Shapes are ordered by document stacking order (bottom-most = base target, shapes above = cutters
 * for `subtract`). `divide` creates a `GroupNode` containing one separate `PathNode` per region,
 * each inheriting the style of its topmost covering shape (like Illustrator's Pathfinder Divide).
 */
export function booleanCommands(
  doc: VectorDocument,
  ids: readonly string[],
  op: BooleanOp,
): { commands: Command[]; resultId: string | null } {
  const wanted = new Set<string>();
  for (const id of ids) {
    if (!isEditable(doc, id)) continue;
    const node = findNode(doc, id)?.node;
    if (node && BOOLEAN_TYPES.has(node.type)) wanted.add(id);
  }
  if (wanted.size < 2) return { commands: [], resultId: null };

  const orderedIds = collectDocumentOrder(doc, wanted);
  if (orderedIds.length < 2) return { commands: [], resultId: null };

  // Convert each shape into world-space subpaths
  const orderedNodes: (RectNode | EllipseNode | PathNode)[] = [];
  const shapesWorld: Subpath[][] = [];
  for (const id of orderedIds) {
    const f = findNode(doc, id);
    if (!f) continue;
    const node = f.node as RectNode | EllipseNode | PathNode;
    orderedNodes.push(node);
    const world = nodeWorldMatrix(doc, id);
    shapesWorld.push(transformSubpaths(nodeToSubpaths(node), world));
  }

  const baseFound = findNode(doc, orderedIds[0]!)!;
  const baseNode = orderedNodes[0]!;

  // Map result back into base parent's local coordinates
  let toLocal: Matrix = IDENTITY;
  if ("type" in baseFound.parent && baseFound.parent.type === "group") {
    const inv = invert(nodeWorldMatrix(doc, baseFound.parent.id));
    if (inv) toLocal = inv;
  }

  let createdNode: PathNode | GroupNode;
  if (op === "divide") {
    const pieces = divideSubpaths(shapesWorld);
    if (pieces.length === 0) return { commands: [], resultId: null };
    const children: PathNode[] = pieces.map((piece) => {
      const src = orderedNodes[piece.sourceIndex] ?? baseNode;
      return buildNormalizedPathNode(piece.subpaths, toLocal, src);
    });
    createdNode = createGroup(children, { name: "Dividir" });
  } else {
    const worldResult = booleanSubpaths(shapesWorld, op);
    if (worldResult.length === 0) return { commands: [], resultId: null };
    // Still the base shape, with a hole or a bite: it keeps its id, so linked views and dimensions follow it.
    createdNode = { ...buildNormalizedPathNode(worldResult, toLocal, baseNode), id: baseNode.id };
  }

  // Delete all source nodes in reverse order, then insert the created node at the base node's slot
  const commands: Command[] = [];
  for (let i = orderedIds.length - 1; i >= 0; i--) {
    commands.push({ type: "deleteNode", id: orderedIds[i]! });
  }
  // Adjust insert index if any deleted sibling sat before baseFound.index in the same parent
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
    node: createdNode,
  });

  return { commands, resultId: createdNode.id };
}

// ---------- 7. Vector Eraser (stroke boolean subtract & open-path trim) ----------

type BBox2D = { minX: number; minY: number; maxX: number; maxY: number };

function bboxOverlaps(a: BBox2D, b: BBox2D, pad = 0): boolean {
  return (
    a.minX - pad <= b.maxX &&
    a.maxX + pad >= b.minX &&
    a.minY - pad <= b.maxY &&
    a.maxY + pad >= b.minY
  );
}

function subpathsBBox(subs: readonly Subpath[]): BBox2D | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const include = (x: number, y: number) => {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  };
  for (const sub of subs) {
    for (const seg of sub) {
      if (seg.type === "M" || seg.type === "L") {
        include(seg.x, seg.y);
      } else if (seg.type === "C") {
        include(seg.x1, seg.y1);
        include(seg.x2, seg.y2);
        include(seg.x, seg.y);
      }
    }
  }
  if (!Number.isFinite(minX)) return null;
  return { minX, minY, maxX, maxY };
}

function simplifyEraserPolyline(points: readonly Point[], epsilon: number): Point[] {
  if (points.length <= 2 || epsilon <= 0) return points.map((p) => ({ x: p.x, y: p.y }));
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const eps2 = epsilon * epsilon;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length > 0) {
    const [start, end] = stack.pop()!;
    if (end - start <= 1) continue;
    const a = points[start]!;
    const b = points[end]!;
    let maxD2 = -1;
    let idx = -1;
    for (let i = start + 1; i < end; i++) {
      const d2 = pointToSegDistSq(points[i]!, a, b);
      if (d2 > maxD2) {
        maxD2 = d2;
        idx = i;
      }
    }
    if (maxD2 > eps2 && idx > start) {
      keep[idx] = 1;
      stack.push([start, idx], [idx, end]);
    }
  }
  const out: Point[] = [];
  for (let i = 0; i < points.length; i++) {
    if (keep[i]) out.push({ x: points[i]!.x, y: points[i]!.y });
  }
  return out;
}

function polygonToSubpath(pts: readonly Point[]): Subpath {
  const segs: Subpath = [];
  if (pts.length < 3) return segs;
  segs.push({ type: "M", x: pts[0]!.x, y: pts[0]!.y });
  for (let i = 1; i < pts.length; i++) {
    segs.push({ type: "L", x: pts[i]!.x, y: pts[i]!.y });
  }
  segs.push({ type: "Z" });
  return segs;
}

/**
 * Expands a freehand polyline into an array of convex rounded capsule subpaths (or a circle for a
 * single point) of radius `radiusMm`. Each returned element is a single-subpath closed shape.
 */
export function strokeToCapsuleSubpaths(points: readonly Point[], radiusMm: number): Subpath[][] {
  if (points.length === 0 || radiusMm <= 1e-4) return [];
  const simplified = simplifyEraserPolyline(points, Math.max(0.2, radiusMm * 0.12));

  const circleSubpath = (c: Point): Subpath[] => {
    const steps = 16;
    const pts: Point[] = [];
    for (let i = 0; i < steps; i++) {
      const a = (i / steps) * Math.PI * 2;
      pts.push({ x: c.x + Math.cos(a) * radiusMm, y: c.y + Math.sin(a) * radiusMm });
    }
    return [polygonToSubpath(pts)];
  };

  if (simplified.length === 1) return [circleSubpath(simplified[0]!)];

  const capsules: Subpath[][] = [];
  const capSteps = 10;
  for (let i = 0; i < simplified.length - 1; i++) {
    const a = simplified[i]!;
    const b = simplified[i + 1]!;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len < 1e-4) continue;
    const ang = Math.atan2(b.y - a.y, b.x - a.x);
    const pts: Point[] = [];
    for (let k = 0; k <= capSteps; k++) {
      const theta = ang - Math.PI / 2 + (k / capSteps) * Math.PI;
      pts.push({ x: b.x + Math.cos(theta) * radiusMm, y: b.y + Math.sin(theta) * radiusMm });
    }
    for (let k = 0; k <= capSteps; k++) {
      const theta = ang + Math.PI / 2 + (k / capSteps) * Math.PI;
      pts.push({ x: a.x + Math.cos(theta) * radiusMm, y: a.y + Math.sin(theta) * radiusMm });
    }
    capsules.push([polygonToSubpath(pts)]);
  }
  return capsules.length > 0 ? capsules : [circleSubpath(simplified[0]!)];
}

/**
 * Subtracts `cutters` from `base`, returning one `PathNode["subpaths"]` per disconnected solid
 * outer piece (with any interior holes grouped into their enclosing piece).
 */
function subtractIntoPieces(base: Subpath[], cutters: readonly Subpath[][]): PathNode["subpaths"][] {
  const arr = buildArrangement([base, ...cutters]);
  if (!arr) return [];

  const halfEdges: DirectedHalfEdge[] = [];
  for (const e of arr.edges) {
    const keepPos = evalPredicate("subtract", e.posInside);
    const keepNeg = evalPredicate("subtract", e.negInside);
    if (keepPos === keepNeg) continue;
    if (keepPos) {
      halfEdges.push({ from: e.u, to: e.v, curved: e.curved, sourceIndex: 0, used: false });
    } else {
      halfEdges.push({ from: e.v, to: e.u, curved: e.curved, sourceIndex: 0, used: false });
    }
  }

  const loops = stitchHalfEdges(arr.pool, halfEdges);
  if (loops.length === 0) return [];

  type Outer = { ring: Ring; area: number; subpaths: PathNode["subpaths"] };
  const outers: Outer[] = [];
  const holes: { loop: TracedLoop; subpath: PathNode["subpaths"][number] }[] = [];

  for (const loop of loops) {
    const sub = simplifyAndConvertLoop(loop.pts, loop.curved);
    if (!sub) continue;
    if (loop.signedArea2 > 0) {
      outers.push({ ring: ringFromPoints(loop.pts), area: loop.signedArea2 * 0.5, subpaths: [sub] });
    } else {
      holes.push({ loop, subpath: sub });
    }
  }

  for (const h of holes) {
    const probe = h.loop.pts[0]!;
    let parent: Outer | null = null;
    for (const o of outers) {
      if (pointInsideRings([o.ring], probe)) {
        if (!parent || o.area < parent.area) parent = o;
      }
    }
    if (parent) parent.subpaths.push(h.subpath);
  }

  return outers.map((o) => o.subpaths);
}

function distSqToPolyline(p: Point, poly: readonly Point[]): number {
  if (poly.length === 1) return (p.x - poly[0]!.x) ** 2 + (p.y - poly[0]!.y) ** 2;
  let best = Infinity;
  for (let i = 0; i < poly.length - 1; i++) {
    const d2 = pointToSegDistSq(p, poly[i]!, poly[i + 1]!);
    if (d2 < best) best = d2;
  }
  return best;
}

function openSubpathToPolyline(sub: Subpath): Point[] {
  const pts: Point[] = [];
  const curved: boolean[] = [];
  let cur: PolyPoint | null = null;
  for (const seg of sub) {
    if (seg.type === "M") {
      cur = { x: seg.x, y: seg.y };
      pts.push(cur);
    } else if (seg.type === "L" && cur) {
      const next = { x: seg.x, y: seg.y };
      const len = Math.hypot(next.x - cur.x, next.y - cur.y);
      const steps = Math.max(1, Math.ceil(len / 0.5));
      for (let k = 1; k <= steps; k++) {
        const t = k / steps;
        pts.push({ x: cur.x + (next.x - cur.x) * t, y: cur.y + (next.y - cur.y) * t });
      }
      cur = next;
    } else if (seg.type === "C" && cur) {
      flattenCubic(cur, { x: seg.x1, y: seg.y1 }, { x: seg.x2, y: seg.y2 }, { x: seg.x, y: seg.y }, pts, curved);
      cur = { x: seg.x, y: seg.y };
    }
  }
  return pts;
}

function fitOpenRun(pts: readonly Point[]): PathPoint[] {
  const simplified = simplifyEraserPolyline(pts, 0.15);
  return simplified.map((p) => ({ x: p.x, y: p.y, in: null, out: null, kind: "corner" as const }));
}

function eraseOpenPathWorld(
  worldSubs: readonly Subpath[],
  eraserPts: readonly Point[],
  radiusMm: number,
): { touched: boolean; pieces: PathNode["subpaths"][] } {
  const r2 = radiusMm * radiusMm;
  let touched = false;
  const pieces: PathNode["subpaths"][] = [];

  for (const sub of worldSubs) {
    const poly = openSubpathToPolyline(sub);
    if (poly.length < 2) continue;
    const inside = poly.map((p) => distSqToPolyline(p, eraserPts) <= r2);
    if (!inside.some(Boolean)) {
      const pts = fitOpenRun(poly);
      if (pts.length >= 2) pieces.push([{ closed: false, points: pts }]);
      continue;
    }
    touched = true;
    let run: Point[] = [];
    for (let i = 0; i < poly.length; i++) {
      if (!inside[i]) {
        run.push(poly[i]!);
      } else if (run.length >= 2) {
        const pts = fitOpenRun(run);
        if (pts.length >= 2) pieces.push([{ closed: false, points: pts }]);
        run = [];
      } else {
        run = [];
      }
    }
    if (run.length >= 2) {
      const pts = fitOpenRun(run);
      if (pts.length >= 2) pieces.push([{ closed: false, points: pts }]);
    }
  }

  return { touched, pieces };
}

/**
 * Erases along `points` with circular radius `radiusMm` across selected editable shapes
 * (or all editable shapes in visible unlocked layers when `targetIds` is empty).
 * Closed shapes (`rect`, `ellipse`, closed `path`) use exact boolean subtraction and split into
 * independent `PathNode`s if sliced apart; open `path` strokes are trimmed cleanly along the cut.
 */
export function eraseCommands(
  doc: VectorDocument,
  targetIds: readonly string[],
  points: readonly Point[],
  radiusMm: number,
): { commands: Command[]; createdIds: string[]; deletedIds: string[] } {
  if (points.length === 0 || radiusMm <= 1e-4) return { commands: [], createdIds: [], deletedIds: [] };

  const capsules = strokeToCapsuleSubpaths(points, radiusMm).map((subpaths) => ({
    subpaths,
    bbox: subpathsBBox(subpaths)!,
  }));
  if (capsules.length === 0) return { commands: [], createdIds: [], deletedIds: [] };

  const strokeBBox: BBox2D = {
    minX: Math.min(...capsules.map((c) => c.bbox.minX)),
    minY: Math.min(...capsules.map((c) => c.bbox.minY)),
    maxX: Math.max(...capsules.map((c) => c.bbox.maxX)),
    maxY: Math.max(...capsules.map((c) => c.bbox.maxY)),
  };

  // Collect candidate IDs (either the selection, or every editable shape in the document).
  const candidateSet = new Set<string>();
  const addTarget = (node: SceneNode) => {
    if (!isEditable(doc, node.id)) return;
    if (BOOLEAN_TYPES.has(node.type)) {
      candidateSet.add(node.id);
    } else if (node.type === "group") {
      for (const child of node.children) addTarget(child);
    }
  };

  if (targetIds.length > 0) {
    for (const id of targetIds) {
      const node = findNode(doc, id)?.node;
      if (node) addTarget(node);
    }
  } else {
    for (const layer of doc.layers) {
      if (!layer.visible || layer.locked) continue;
      for (const child of layer.children) addTarget(child);
    }
  }

  if (candidateSet.size === 0) return { commands: [], createdIds: [], deletedIds: [] };

  // Process in reverse document order so sibling indices stay valid after delete/insert.
  const orderedIds = collectDocumentOrder(doc, candidateSet).reverse();
  const commands: Command[] = [];
  const createdIds: string[] = [];
  const deletedIds: string[] = [];
  const simplifiedEraser = simplifyEraserPolyline(points, Math.max(0.2, radiusMm * 0.12));

  for (const id of orderedIds) {
    const found = findNode(doc, id);
    if (!found) continue;
    const node = found.node as RectNode | EllipseNode | PathNode;
    const world = nodeWorldMatrix(doc, id);
    const shapeWorld = transformSubpaths(nodeToSubpaths(node), world);
    const shapeBBox = subpathsBBox(shapeWorld);
    if (!shapeBBox || !bboxOverlaps(shapeBBox, strokeBBox)) continue;

    let toLocal: Matrix = IDENTITY;
    if ("type" in found.parent && found.parent.type === "group") {
      const inv = invert(nodeWorldMatrix(doc, found.parent.id));
      if (inv) toLocal = inv;
    }

    const isOpenPath = node.type === "path" && node.subpaths.length > 0 && node.subpaths.every((sp) => !sp.closed);
    if (isOpenPath) {
      const { touched, pieces } = eraseOpenPathWorld(shapeWorld, simplifiedEraser, radiusMm);
      if (!touched) continue;
      commands.push({ type: "deleteNode", id });
      deletedIds.push(id);
      for (let i = 0; i < pieces.length; i++) {
        const created = buildNormalizedPathNode(pieces[i]!, toLocal, node);
        commands.push({ type: "createNode", parentId: found.parent.id, index: found.index + i, node: created });
        createdIds.push(created.id);
      }
      continue;
    }

    const touchingCapsules = capsules
      .filter((cap) => bboxOverlaps(cap.bbox, shapeBBox))
      .filter((cap) => booleanSubpaths([shapeWorld, cap.subpaths], "intersect").length > 0)
      .map((cap) => cap.subpaths);

    if (touchingCapsules.length === 0) continue;

    const pieces = subtractIntoPieces(shapeWorld, touchingCapsules);
    commands.push({ type: "deleteNode", id });
    deletedIds.push(id);
    for (let i = 0; i < pieces.length; i++) {
      const created = buildNormalizedPathNode(pieces[i]!, toLocal, node);
      commands.push({ type: "createNode", parentId: found.parent.id, index: found.index + i, node: created });
      createdIds.push(created.id);
    }
  }

  return { commands, createdIds, deletedIds };
}
