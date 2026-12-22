// Corner-rounding widgets for rectangles in the Nodes tool: where the widget sits, and how a drag maps to a radius.
import { nodeWorldMatrix } from "../geometry/bounds";
import { applyToPoint } from "../geometry/matrix";
import { findNode } from "../model/tree";
import type { PathNode, PathPoint, Point, RectNode, VectorDocument } from "../model/types";
import type { Command } from "../commands/types";
import { pageDeltaIn } from "./common";
import { toPathNode, type NodeRef } from "./path";

/** tl, tr, br, bl: the same order as RectNode.radius. */
export type Corner = 0 | 1 | 2 | 3;

const INWARD: Record<Corner, readonly [number, number]> = { 0: [1, 1], 1: [-1, 1], 2: [-1, -1], 3: [1, -1] };

const asRect = (doc: VectorDocument, id: string): RectNode | null => {
  const n = findNode(doc, id)?.node;
  return n && n.type === "rect" ? n : null;
};
const radiusBound = (r: RectNode) => r.bindings.some((b) => b.property === "radius");
const maxRadius = (r: RectNode) => Math.min(r.width, r.height) / 2;

/** The box corner nearest to the node's local position in toPathNode(rect). */
export function rectCornerOf(rect: RectNode, ref: NodeRef): Corner {
  const p = toPathNode(rect).subpaths[ref.subpath]?.points[ref.point];
  if (!p) return 0;
  const right = p.x > rect.width / 2;
  const bottom = p.y > rect.height / 2;
  return (bottom ? (right ? 2 : 3) : right ? 1 : 0) as Corner;
}

export function effectiveRadius(rect: RectNode, c: Corner): number {
  return Math.max(0, Math.min(rect.radius[c], maxRadius(rect)));
}

/**
 * Page position of each requested corner's widget: inside the corner, along each local axis at
 * max(radius, minPage converted to local units along that axis). `minPage` is in page mm, so the
 * widget keeps its distance from the corner whatever the scale of the rect and its groups.
 */
export function cornerWidgets(
  doc: VectorDocument,
  id: string,
  corners: readonly Corner[],
  minPage: number,
): { corner: Corner; p: Point }[] {
  const rect = asRect(doc, id);
  if (!rect || radiusBound(rect)) return [];
  const m = nodeWorldMatrix(doc, id);
  const toLocal = (len: number) => (len > 0 ? minPage / len : 0);
  const minX = toLocal(Math.hypot(m[0], m[1]));
  const minY = toLocal(Math.hypot(m[2], m[3]));
  return corners.map((corner) => {
    const [sx, sy] = INWARD[corner];
    const r = effectiveRadius(rect, corner);
    const dx = Math.max(r, minX);
    const dy = Math.max(r, minY);
    const x = corner === 0 || corner === 3 ? 0 : rect.width;
    const y = corner === 0 || corner === 1 ? 0 : rect.height;
    return { corner, p: applyToPoint(m, { x: x + sx * dx, y: y + sy * dy }) };
  });
}

/** The radius after dragging the `grabbed` widget by `deltaPage` from a drag that started at radius `start`. */
export function dragRadius(doc: VectorDocument, id: string, grabbed: Corner, start: number, deltaPage: Point): number {
  const rect = asRect(doc, id);
  if (!rect) return start;
  const [a, b, c, d] = nodeWorldMatrix(doc, id);
  const local = pageDeltaIn([a, b, c, d, 0, 0], deltaPage.x, deltaPage.y);
  if (!local) return start;
  const [sx, sy] = INWARD[grabbed];
  const r = start + (local.x * sx + local.y * sy) / 2;
  return Math.max(0, Math.min(r, maxRadius(rect)));
}

/** One updateNode setting `r` on the given corners; [] when nothing changes or the radius is bound. */
export function cornerRadiusCommands(
  doc: VectorDocument,
  id: string,
  corners: readonly Corner[],
  r: number,
): Command[] {
  const rect = asRect(doc, id);
  if (!rect || radiusBound(rect)) return [];
  const radius = [...rect.radius] as RectNode["radius"];
  let changed = false;
  for (const c of corners) {
    if (radius[c] !== r) {
      radius[c] = r;
      changed = true;
    }
  }
  return changed ? [{ type: "updateNode", id, patch: { radius } }] : [];
}

// ---------- Path corner rounding (option B: geometric filleting of sharp straight vertices) ----------

const CORNER_EPS = 1e-6;

type PathCornerGeom = {
  ref: NodeRef;
  p: Point;
  /** Unit vector from corner toward previous vertex (local space). */
  uPrev: Point;
  /** Unit vector from corner toward next vertex (local space). */
  uNext: Point;
  /** Inward unit bisector (local space). */
  bisector: Point;
  /** Half interior angle in radians (0 < alpha < pi/2). */
  alpha: number;
  lenPrev: number;
  lenNext: number;
  /** Maximum tangent distance along either adjacent edge (half of shorter edge). */
  maxTangent: number;
  /** Maximum fillet radius in local mm. */
  maxRadius: number;
};

function pathCornerGeom(sp: PathNode["subpaths"][number], subpath: number, point: number): PathCornerGeom | null {
  const pts = sp.points;
  const n = pts.length;
  if (n < 3) return null;
  if (!sp.closed && (point === 0 || point === n - 1)) return null;
  const prev = pts[(point - 1 + n) % n]!;
  const cur = pts[point]!;
  const next = pts[(point + 1) % n]!;
  // Only sharp straight corners (no curve handles on either incident segment)
  if (prev.out !== null || cur.in !== null || cur.out !== null || next.in !== null) return null;

  const dx1 = prev.x - cur.x;
  const dy1 = prev.y - cur.y;
  const dx2 = next.x - cur.x;
  const dy2 = next.y - cur.y;
  const lenPrev = Math.hypot(dx1, dy1);
  const lenNext = Math.hypot(dx2, dy2);
  if (lenPrev < CORNER_EPS || lenNext < CORNER_EPS) return null;

  const uPrev = { x: dx1 / lenPrev, y: dy1 / lenPrev };
  const uNext = { x: dx2 / lenNext, y: dy2 / lenNext };
  const dot = Math.max(-1, Math.min(1, uPrev.x * uNext.x + uPrev.y * uNext.y));
  const bx = uPrev.x + uNext.x;
  const by = uPrev.y + uNext.y;
  const bLen = Math.hypot(bx, by);
  // Nearly collinear (~180 deg) or 0-deg spike
  if (bLen < 0.08 || dot > 0.996) return null;

  const bisector = { x: bx / bLen, y: by / bLen };
  const alpha = Math.acos(dot) * 0.5;
  const tanAlpha = Math.tan(alpha);
  if (!Number.isFinite(tanAlpha) || tanAlpha < CORNER_EPS) return null;

  const maxTangent = Math.min(lenPrev, lenNext) * 0.5;
  const maxRadius = maxTangent * tanAlpha;
  return {
    ref: { subpath, point },
    p: { x: cur.x, y: cur.y },
    uPrev,
    uNext,
    bisector,
    alpha,
    lenPrev,
    lenNext,
    maxTangent,
    maxRadius,
  };
}

function asPath(doc: VectorDocument, id: string): PathNode | null {
  const n = findNode(doc, id)?.node;
  return n && n.type === "path" ? n : null;
}

/**
 * Page positions of corner-rounding widgets for sharp straight corners of a `PathNode`.
 * When `refs` is provided and non-empty, only widgets for those vertices are returned; otherwise all
 * roundable sharp corners of the path are returned.
 */
export function pathCornerWidgets(
  doc: VectorDocument,
  id: string,
  minPage: number,
  refs?: readonly NodeRef[],
): { ref: NodeRef; p: Point; maxRadius: number }[] {
  const path = asPath(doc, id);
  if (!path) return [];
  const m = nodeWorldMatrix(doc, id);
  const filter = refs && refs.length > 0 ? new Set(refs.map((r) => `${r.subpath}:${r.point}`)) : null;
  const out: { ref: NodeRef; p: Point; maxRadius: number }[] = [];

  path.subpaths.forEach((sp, subpath) => {
    sp.points.forEach((_, point) => {
      if (filter && !filter.has(`${subpath}:${point}`)) return;
      const g = pathCornerGeom(sp, subpath, point);
      if (!g) return;
      // Convert minPage (page mm) along the bisector direction into local units
      const bxPage = m[0] * g.bisector.x + m[2] * g.bisector.y;
      const byPage = m[1] * g.bisector.x + m[3] * g.bisector.y;
      const scaleAlongBis = Math.hypot(bxPage, byPage);
      const localDist = scaleAlongBis > CORNER_EPS ? minPage / scaleAlongBis : 0;
      const maxBis = g.maxRadius / Math.max(Math.sin(g.alpha), CORNER_EPS);
      if (maxBis < localDist * 0.4) return; // corner too tiny on screen
      const dist = Math.min(localDist, maxBis);
      const localPt = {
        x: g.p.x + g.bisector.x * dist,
        y: g.p.y + g.bisector.y * dist,
      };
      out.push({ ref: g.ref, p: applyToPoint(m, localPt), maxRadius: g.maxRadius });
    });
  });

  return out;
}

/** Computes the fillet radius (in local mm) from dragging a path corner widget by `deltaPage`. */
export function dragPathCornerRadius(doc: VectorDocument, id: string, grabbed: NodeRef, deltaPage: Point): number {
  const path = asPath(doc, id);
  if (!path) return 0;
  const sp = path.subpaths[grabbed.subpath];
  if (!sp) return 0;
  const g = pathCornerGeom(sp, grabbed.subpath, grabbed.point);
  if (!g) return 0;
  const [a, b, c, d] = nodeWorldMatrix(doc, id);
  const local = pageDeltaIn([a, b, c, d, 0, 0], deltaPage.x, deltaPage.y);
  if (!local) return 0;
  const proj = local.x * g.bisector.x + local.y * g.bisector.y;
  const r = proj * Math.sin(g.alpha);
  return Math.max(0, Math.min(r, g.maxRadius));
}

/**
 * Rounds the specified sharp straight corners of a `PathNode` with circular-arc cubic Bézier
 * fillets of radius `radius` (clamped per corner so adjacent edges never overlap).
 * Returns one `updateNode` command (or `[]` if `radius <= 0` or no corner changes).
 */
export function roundPathCornersCommands(
  doc: VectorDocument,
  id: string,
  refs: readonly NodeRef[],
  radius: number,
): Command[] {
  if (radius <= CORNER_EPS || refs.length === 0) return [];
  const path = asPath(doc, id);
  if (!path) return [];
  const targetKeys = new Set(refs.map((r) => `${r.subpath}:${r.point}`));

  let changed = false;
  const nextSubpaths = path.subpaths.map((sp, subpath) => {
    const nextPoints: PathPoint[] = [];
    for (let i = 0; i < sp.points.length; i++) {
      const orig = sp.points[i]!;
      const clone: PathPoint = {
        x: orig.x,
        y: orig.y,
        in: orig.in ? { ...orig.in } : null,
        out: orig.out ? { ...orig.out } : null,
        kind: orig.kind,
      };
      if (!targetKeys.has(`${subpath}:${i}`)) {
        nextPoints.push(clone);
        continue;
      }
      const g = pathCornerGeom(sp, subpath, i);
      if (!g) {
        nextPoints.push(clone);
        continue;
      }
      const rEff = Math.min(radius, g.maxRadius);
      if (rEff <= CORNER_EPS) {
        nextPoints.push(clone);
        continue;
      }
      const tDist = rEff / Math.tan(g.alpha);
      // Circular arc cubic handle length for sweep angle beta = pi - 2*alpha
      const beta = Math.PI - 2 * g.alpha;
      const hLen = (4 / 3) * Math.tan(beta / 4) * rEff;

      const t1 = { x: g.p.x + g.uPrev.x * tDist, y: g.p.y + g.uPrev.y * tDist };
      const t2 = { x: g.p.x + g.uNext.x * tDist, y: g.p.y + g.uNext.y * tDist };
      const c1 = { x: t1.x - g.uPrev.x * hLen, y: t1.y - g.uPrev.y * hLen };
      const c2 = { x: t2.x - g.uNext.x * hLen, y: t2.y - g.uNext.y * hLen };

      nextPoints.push(
        { x: t1.x, y: t1.y, in: null, out: c1, kind: "corner" },
        { x: t2.x, y: t2.y, in: c2, out: null, kind: "corner" },
      );
      changed = true;
    }
    return { closed: sp.closed, points: nextPoints };
  });

  return changed ? [{ type: "updateNode", id, patch: { subpaths: nextSubpaths } }] : [];
}
