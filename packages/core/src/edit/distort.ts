import { findNode } from "../model/tree";
import type {
  EllipseNode,
  LineNode,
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

/** Four corners in clockwise order: `[nw, ne, se, sw]`. */
export type Quad = [Point, Point, Point, Point];

/** Row-major 3×3 projective homography matrix `[h0..h8]` with `h8 = 1`. */
export type Homography = [number, number, number, number, number, number, number, number, number];

const DISTORT_TYPES = new Set<SceneNode["type"]>(["rect", "ellipse", "line", "path"]);

function cross2(a: Point, b: Point, c: Point): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

/** True when `q` is a non-degenerate convex quad (prevents self-intersecting butterfly homographies). */
export function isConvexQuad(q: Quad): boolean {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const c = cross2(q[i]!, q[(i + 1) % 4]!, q[(i + 2) % 4]!);
    if (Math.abs(c) < 1e-5) return false;
    const s = c > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (sign !== s) return false;
  }
  return true;
}

/**
 * Solves the 3×3 projective homography mapping `src` quad corners to `dst` quad corners
 * via Gaussian elimination with partial pivoting. Returns `null` for singular/degenerate quads.
 */
export function solveHomography(src: Quad, dst: Quad): Homography | null {
  // 8 linear equations in 8 unknowns [h0, h1, h2, h3, h4, h5, h6, h7], with h8 = 1.
  const A: number[][] = [];
  const b: number[] = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = src[i]!;
    const { x: u, y: v } = dst[i]!;
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }

  const n = 8;
  for (let col = 0; col < n; col++) {
    let pivot = col;
    let best = Math.abs(A[col]![col]!);
    for (let row = col + 1; row < n; row++) {
      const val = Math.abs(A[row]![col]!);
      if (val > best) {
        best = val;
        pivot = row;
      }
    }
    if (best < 1e-10) return null;
    if (pivot !== col) {
      [A[col], A[pivot]] = [A[pivot]!, A[col]!];
      [b[col], b[pivot]] = [b[pivot]!, b[col]!];
    }
    const diag = A[col]![col]!;
    for (let row = col + 1; row < n; row++) {
      const factor = A[row]![col]! / diag;
      if (Math.abs(factor) < 1e-15) continue;
      for (let k = col; k < n; k++) {
        A[row]![k] = A[row]![k]! - factor * A[col]![k]!;
      }
      b[row] = b[row]! - factor * b[col]!;
    }
  }

  const h = new Array<number>(8).fill(0);
  for (let row = n - 1; row >= 0; row--) {
    let sum = b[row]!;
    for (let k = row + 1; k < n; k++) {
      sum -= A[row]![k]! * h[k]!;
    }
    h[row] = sum / A[row]![row]!;
    if (!Number.isFinite(h[row])) return null;
  }

  return [h[0]!, h[1]!, h[2]!, h[3]!, h[4]!, h[5]!, h[6]!, h[7]!, 1];
}

/** Projects `p` through homography `h`. Returns `null` if `p` falls on/behind the vanishing line. */
export function applyHomography(h: Homography, p: Point): Point | null {
  const w = h[6] * p.x + h[7] * p.y + h[8];
  if (Math.abs(w) < 1e-6) return null;
  const x = (h[0] * p.x + h[1] * p.y + h[2]) / w;
  const y = (h[3] * p.x + h[4] * p.y + h[5]) / w;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x, y };
}

/**
 * Computes Illustrator-style symmetric perspective quad when dragging `cornerIndex` (0=nw, 1=ne,
 * 2=se, 3=sw) by `delta`: moves the adjacent corner on the dominant axis symmetrically opposite.
 */
export function perspectiveQuad(
  src: Quad,
  cornerIndex: 0 | 1 | 2 | 3,
  delta: Point,
  axis?: "x" | "y",
): Quad {
  const out: Quad = [
    { ...src[0] },
    { ...src[1] },
    { ...src[2] },
    { ...src[3] },
  ];
  const dominant: "x" | "y" = axis ?? (Math.abs(delta.x) >= Math.abs(delta.y) ? "x" : "y");
  if (dominant === "x") {
    // Horizontal trapezoid: pair (0,1) on top edge or (3,2) on bottom edge.
    const pair: Record<0 | 1 | 2 | 3, 0 | 1 | 2 | 3> = { 0: 1, 1: 0, 2: 3, 3: 2 };
    const mate = pair[cornerIndex];
    out[cornerIndex] = { x: src[cornerIndex].x + delta.x, y: src[cornerIndex].y };
    out[mate] = { x: src[mate].x - delta.x, y: src[mate].y };
  } else {
    // Vertical trapezoid: pair (0,3) on left edge or (1,2) on right edge.
    const pair: Record<0 | 1 | 2 | 3, 0 | 1 | 2 | 3> = { 0: 3, 3: 0, 1: 2, 2: 1 };
    const mate = pair[cornerIndex];
    out[cornerIndex] = { x: src[cornerIndex].x, y: src[cornerIndex].y + delta.y };
    out[mate] = { x: src[mate].x, y: src[mate].y - delta.y };
  }
  return out;
}

/**
 * Computes a sheared quad when dragging edge `edgeIndex` (0=top, 1=right, 2=bottom, 3=left)
 * parallel to itself by `delta`.
 */
export function shearQuad(src: Quad, edgeIndex: 0 | 1 | 2 | 3, delta: Point): Quad {
  const out: Quad = [
    { ...src[0] },
    { ...src[1] },
    { ...src[2] },
    { ...src[3] },
  ];
  if (edgeIndex === 0) {
    out[0] = { x: src[0].x + delta.x, y: src[0].y };
    out[1] = { x: src[1].x + delta.x, y: src[1].y };
  } else if (edgeIndex === 2) {
    out[2] = { x: src[2].x + delta.x, y: src[2].y };
    out[3] = { x: src[3].x + delta.x, y: src[3].y };
  } else if (edgeIndex === 1) {
    out[1] = { x: src[1].x, y: src[1].y + delta.y };
    out[2] = { x: src[2].x, y: src[2].y + delta.y };
  } else {
    out[0] = { x: src[0].x, y: src[0].y + delta.y };
    out[3] = { x: src[3].x, y: src[3].y + delta.y };
  }
  return out;
}

function projectSubpathToPathSubpath(
  sub: Subpath,
  h: Homography,
  toLocal: Matrix,
): PathNode["subpaths"][number] | null {
  const proj = (pt: Point): Point | null => {
    const w = applyHomography(h, pt);
    return w ? applyToPoint(toLocal, w) : null;
  };

  const pts: PathPoint[] = [];
  let closed = false;

  for (const seg of sub) {
    if (seg.type === "M") {
      const p = proj({ x: seg.x, y: seg.y });
      if (!p) return null;
      pts.push({ x: p.x, y: p.y, in: null, out: null, kind: "corner" });
    } else if (seg.type === "L") {
      const p = proj({ x: seg.x, y: seg.y });
      if (!p) return null;
      const last = pts[pts.length - 1];
      if (last && Math.hypot(p.x - last.x, p.y - last.y) < 1e-6) continue;
      pts.push({ x: p.x, y: p.y, in: null, out: null, kind: "corner" });
    } else if (seg.type === "C") {
      const c1 = proj({ x: seg.x1, y: seg.y1 });
      const c2 = proj({ x: seg.x2, y: seg.y2 });
      const p = proj({ x: seg.x, y: seg.y });
      if (!c1 || !c2 || !p) return null;
      const prev = pts[pts.length - 1];
      if (prev) prev.out = c1;
      pts.push({ x: p.x, y: p.y, in: c2, out: null, kind: "corner" });
    } else if (seg.type === "Z") {
      closed = true;
    }
  }

  if (closed && pts.length >= 2) {
    const first = pts[0]!;
    const last = pts[pts.length - 1]!;
    if (Math.hypot(first.x - last.x, first.y - last.y) < 1e-4) {
      if (last.in) first.in = last.in;
      pts.pop();
    }
  }

  if (pts.length < 2) return null;
  return { closed, points: pts };
}

function collectDistortableIds(doc: VectorDocument, ids: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const visit = (id: string) => {
    if (seen.has(id) || !isEditable(doc, id)) return;
    const node = findNode(doc, id)?.node;
    if (!node) return;
    if (DISTORT_TYPES.has(node.type)) {
      seen.add(id);
      out.push(id);
    } else if (node.type === "group" && !node.dimension) {
      for (const ch of node.children) visit(ch.id);
    }
  };
  for (const id of ids) visit(id);
  return out;
}

/** True when at least one editable vector shape (`rect`, `ellipse`, `line`, `path`) can be distorted. */
export function canDistort(doc: VectorDocument, ids: readonly string[]): boolean {
  return collectDistortableIds(doc, ids).length > 0;
}

/**
 * Applies a 2D projective distortion (Free Transform / Perspective / Shear) defined by mapping
 * `srcQuad` -> `dstQuad` to all editable vector shapes in `ids`.
 * `PathNode`s are updated in place (preserving IDs); `RectNode`/`EllipseNode`/`LineNode` are
 * converted into normalized `PathNode`s at their exact stacking slot preserving style/effects/blendMode.
 */
export function distortCommands(
  doc: VectorDocument,
  ids: readonly string[],
  srcQuad: Quad,
  dstQuad: Quad,
): { commands: Command[]; resultIds: string[] } {
  if (!isConvexQuad(dstQuad)) return { commands: [], resultIds: [] };
  const h = solveHomography(srcQuad, dstQuad);
  if (!h) return { commands: [], resultIds: [] };

  const targetIds = collectDistortableIds(doc, ids);
  if (targetIds.length === 0) return { commands: [], resultIds: [] };

  // Process in reverse order so delete+create indices remain valid.
  const commands: Command[] = [];
  const idMap = new Map<string, string>();

  for (let i = targetIds.length - 1; i >= 0; i--) {
    const id = targetIds[i]!;
    const found = findNode(doc, id);
    if (!found) continue;
    const node = found.node as RectNode | EllipseNode | LineNode | PathNode;
    const world = nodeWorldMatrix(doc, id);
    const worldSubs = transformSubpaths(nodeToSubpaths(node), world);

    let toLocal: Matrix = IDENTITY;
    if ("type" in found.parent && found.parent.type === "group") {
      const inv = invert(nodeWorldMatrix(doc, found.parent.id));
      if (inv) toLocal = inv;
    }

    const projected: PathNode["subpaths"] = [];
    for (const sub of worldSubs) {
      const sp = projectSubpathToPathSubpath(sub, h, toLocal);
      if (sp) projected.push(sp);
    }
    if (projected.length === 0) continue;

    let minX = Infinity;
    let minY = Infinity;
    for (const sp of projected) {
      for (const p of sp.points) {
        if (p.x < minX) minX = p.x;
        if (p.y < minY) minY = p.y;
      }
    }
    if (!Number.isFinite(minX)) minX = 0;
    if (!Number.isFinite(minY)) minY = 0;

    const normalized: PathNode["subpaths"] = projected.map((sp) => ({
      closed: sp.closed,
      points: sp.points.map((p) => ({
        x: p.x - minX,
        y: p.y - minY,
        in: p.in ? { x: p.in.x - minX, y: p.in.y - minY } : null,
        out: p.out ? { x: p.out.x - minX, y: p.out.y - minY } : null,
        kind: p.kind,
      })),
    }));

    if (node.type === "path") {
      commands.push({
        type: "updateNode",
        id: node.id,
        patch: {
          transform: { x: minX, y: minY, rotation: 0, scaleX: 1, scaleY: 1 },
          subpaths: normalized,
        },
      });
      idMap.set(node.id, node.id);
    } else {
      const pathNode: PathNode = {
        id: node.id,
        ...(node.name ? { name: node.name } : {}),
        type: "path",
        transform: { x: minX, y: minY, rotation: 0, scaleX: 1, scaleY: 1 },
        opacity: node.opacity,
        ...(node.blendMode ? { blendMode: node.blendMode } : {}),
        visible: node.visible,
        locked: false,
        style: JSON.parse(JSON.stringify(node.style)) as PathNode["style"],
        ...(node.effects
          ? { effects: JSON.parse(JSON.stringify(node.effects)) as NonNullable<PathNode["effects"]> }
          : {}),
        ...volumeOf(node),
        subpaths: normalized,
      };
      commands.push({ type: "deleteNode", id: node.id });
      commands.push({
        type: "createNode",
        parentId: found.parent.id,
        index: found.index,
        node: pathNode,
      });
      idMap.set(node.id, pathNode.id);
    }
  }

  const resultIds = ids.map((id) => idMap.get(id) ?? id);
  return { commands, resultIds };
}
