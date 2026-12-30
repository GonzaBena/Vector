import { newId } from "../model/id";
import { findNode } from "../model/tree";
import type {
  EllipseNode,
  PathNode,
  Point,
  RectNode,
  SceneNode,
  Style,
  VectorDocument,
} from "../model/types";
import type { Command } from "../commands/types";
import { nodeWorldMatrix, type Box } from "../geometry/bounds";
import { applyToPoint, IDENTITY, invert, type Matrix } from "../geometry/matrix";
import { nodeToSubpaths, transformSubpaths, type Subpath } from "../geometry/shapes";
import { booleanSubpaths, divideSubpaths } from "./boolean";
import { volumeOf } from "./common";
import { isEditable } from "./hit";

const SHAPE_BUILDER_TYPES = new Set<SceneNode["type"]>(["rect", "ellipse", "path"]);

export type ShapeBuilderRegion = {
  index: number;
  /** World-space PathNode subpaths (outer + any holes). */
  subpaths: PathNode["subpaths"];
  /** World-space drawable Subpath[] for overlay rendering and boolean merging. */
  drawSubpaths: Subpath[];
  /** Flattened polygon rings (world space) for accurate hit-testing including holes. */
  hitRings: Point[][];
  bbox: Box;
  /** Index into the ordered input shapes of the topmost source covering this region. */
  sourceIndex: number;
  sourceNodeId: string;
};

export type ShapeBuilderSession = {
  regions: ShapeBuilderRegion[];
  orderedIds: string[];
  orderedNodes: (RectNode | EllipseNode | PathNode)[];
  baseParentId: string;
  baseIndex: number;
  toLocal: Matrix;
};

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

function cubicAt(p0: Point, p1: Point, p2: Point, p3: Point, t: number): Point {
  const u = 1 - t;
  const u2 = u * u;
  const t2 = t * t;
  return {
    x: u2 * u * p0.x + 3 * u2 * t * p1.x + 3 * u * t2 * p2.x + t2 * t * p3.x,
    y: u2 * u * p0.y + 3 * u2 * t * p1.y + 3 * u * t2 * p2.y + t2 * t * p3.y,
  };
}

function flattenSubpathToRing(sub: Subpath): Point[] {
  const pts: Point[] = [];
  let cur: Point | null = null;
  for (const seg of sub) {
    if (seg.type === "M") {
      cur = { x: seg.x, y: seg.y };
      pts.push(cur);
    } else if (seg.type === "L" && cur) {
      cur = { x: seg.x, y: seg.y };
      pts.push(cur);
    } else if (seg.type === "C" && cur) {
      const p1 = { x: seg.x1, y: seg.y1 };
      const p2 = { x: seg.x2, y: seg.y2 };
      const p3 = { x: seg.x, y: seg.y };
      const steps = 10;
      for (let k = 1; k <= steps; k++) {
        pts.push(cubicAt(cur, p1, p2, p3, k / steps));
      }
      cur = p3;
    }
  }
  return pts;
}

function bboxOfRings(rings: readonly Point[][]): Box {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const ring of rings) {
    for (const p of ring) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
  }
  if (!Number.isFinite(minX)) return { x: 0, y: 0, width: 0, height: 0 };
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

function pointInRing(p: Point, ring: readonly Point[]): boolean {
  if (ring.length < 3) return false;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]!;
    const b = ring[j]!;
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) {
      inside = !inside;
    }
  }
  return inside;
}

function pointInRingsEvenOdd(p: Point, rings: readonly Point[][]): boolean {
  let inside = false;
  for (const r of rings) {
    if (pointInRing(p, r)) inside = !inside;
  }
  return inside;
}

function buildNormalizedPathNode(
  worldSubpaths: PathNode["subpaths"],
  toLocal: Matrix,
  sourceNode: RectNode | EllipseNode | PathNode,
  overrideStyle?: Style,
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

  const styleSrc = overrideStyle ?? sourceNode.style;
  return {
    id: newId(),
    type: "path",
    transform: { x: minX, y: minY, rotation: 0, scaleX: 1, scaleY: 1 },
    opacity: sourceNode.opacity,
    ...(sourceNode.blendMode ? { blendMode: sourceNode.blendMode } : {}),
    visible: sourceNode.visible,
    locked: false,
    style: JSON.parse(JSON.stringify(styleSrc)) as Style,
    ...(sourceNode.effects
      ? { effects: JSON.parse(JSON.stringify(sourceNode.effects)) as NonNullable<PathNode["effects"]> }
      : {}),
    ...volumeOf(sourceNode),
    subpaths: normalizedSubpaths,
  };
}

/**
 * Decomposes the selected closed vector shapes (`rect`, `ellipse`, `path`) into atomic
 * non-overlapping closed regions for interactive Shape Builder merging and erasing.
 */
export function buildShapeBuilderRegions(
  doc: VectorDocument,
  ids: readonly string[],
): ShapeBuilderSession | null {
  const wanted = new Set<string>();
  const collect = (id: string) => {
    if (!isEditable(doc, id)) return;
    const node = findNode(doc, id)?.node;
    if (!node) return;
    if (SHAPE_BUILDER_TYPES.has(node.type)) {
      if (node.type === "path" && !node.subpaths.some((sp) => sp.closed)) return;
      wanted.add(node.id);
    } else if (node.type === "group" && !node.clip && !node.dimension) {
      for (const ch of node.children) collect(ch.id);
    }
  };
  for (const id of ids) collect(id);
  if (wanted.size === 0) return null;

  const orderedIds = collectDocumentOrder(doc, wanted);
  if (orderedIds.length === 0) return null;

  const orderedNodes: (RectNode | EllipseNode | PathNode)[] = [];
  const shapesWorld: Subpath[][] = [];
  for (const id of orderedIds) {
    const f = findNode(doc, id);
    if (!f) continue;
    const node = f.node as RectNode | EllipseNode | PathNode;
    orderedNodes.push(node);
    shapesWorld.push(transformSubpaths(nodeToSubpaths(node), nodeWorldMatrix(doc, id)));
  }

  const baseFound = findNode(doc, orderedIds[0]!)!;
  let toLocal: Matrix = IDENTITY;
  if ("type" in baseFound.parent && baseFound.parent.type === "group") {
    const inv = invert(nodeWorldMatrix(doc, baseFound.parent.id));
    if (inv) toLocal = inv;
  }

  let pieces: { subpaths: PathNode["subpaths"]; sourceIndex: number }[];
  if (shapesWorld.length === 1) {
    // Single shape: extract its closed subpaths directly as one region so Alt-click can still remove it.
    const node = orderedNodes[0]!;
    const worldM = nodeWorldMatrix(doc, node.id);
    const closedSubpaths: PathNode["subpaths"] =
      node.type === "path"
        ? node.subpaths
            .filter((sp) => sp.closed)
            .map((sp) => ({
              closed: true,
              points: sp.points.map((p) => ({
                ...applyToPoint(worldM, p),
                in: p.in ? applyToPoint(worldM, p.in) : null,
                out: p.out ? applyToPoint(worldM, p.out) : null,
                kind: p.kind,
              })),
            }))
        : divideSubpaths([shapesWorld[0]!, shapesWorld[0]!]).map((d) => d.subpaths).flat();
    pieces = closedSubpaths.length > 0 ? [{ subpaths: closedSubpaths, sourceIndex: 0 }] : [];
  } else {
    pieces = divideSubpaths(shapesWorld);
  }

  if (pieces.length === 0) return null;

function subpathsToDrawable(subpaths: PathNode["subpaths"]): Subpath[] {
  const out: Subpath[] = [];
  for (const sp of subpaths) {
    const pts = sp.points;
    if (pts.length === 0) continue;
    const segs: Subpath = [{ type: "M", x: pts[0]!.x, y: pts[0]!.y }];
    const count = sp.closed ? pts.length : pts.length - 1;
    for (let i = 0; i < count; i++) {
      const a = pts[i]!;
      const b = pts[(i + 1) % pts.length]!;
      if (a.out || b.in) {
        const c1 = a.out ?? a;
        const c2 = b.in ?? b;
        segs.push({ type: "C", x1: c1.x, y1: c1.y, x2: c2.x, y2: c2.y, x: b.x, y: b.y });
      } else {
        segs.push({ type: "L", x: b.x, y: b.y });
      }
    }
    if (sp.closed) segs.push({ type: "Z" });
    out.push(segs);
  }
  return out;
}

  const regions: ShapeBuilderRegion[] = pieces.map((piece, index) => {
    const drawSubpaths = subpathsToDrawable(piece.subpaths);
    const hitRings = drawSubpaths.map(flattenSubpathToRing);
    return {
      index,
      subpaths: piece.subpaths,
      drawSubpaths,
      hitRings,
      bbox: bboxOfRings(hitRings),
      sourceIndex: piece.sourceIndex,
      sourceNodeId: orderedIds[piece.sourceIndex] ?? orderedIds[0]!,
    };
  });

  return {
    regions,
    orderedIds,
    orderedNodes,
    baseParentId: baseFound.parent.id,
    baseIndex: baseFound.index,
    toLocal,
  };
}

/** Returns the index of the Shape Builder region containing `pagePoint`, or `-1`. */
export function hitShapeBuilderRegion(regions: readonly ShapeBuilderRegion[], pagePoint: Point): number {
  for (let i = regions.length - 1; i >= 0; i--) {
    const r = regions[i]!;
    if (
      pagePoint.x < r.bbox.x ||
      pagePoint.x > r.bbox.x + r.bbox.width ||
      pagePoint.y < r.bbox.y ||
      pagePoint.y > r.bbox.y + r.bbox.height
    ) {
      continue;
    }
    if (pointInRingsEvenOdd(pagePoint, r.hitRings)) return r.index;
  }
  return -1;
}

/**
 * Applies a Shape Builder gesture (`merge` unites `regionIndices` into one shape; `erase` removes
 * them) and converts the remaining untouched regions into standalone editable `PathNode`s in one
 * atomic undoable batch.
 */
export function shapeBuilderCommands(
  doc: VectorDocument,
  ids: readonly string[],
  regionIndices: readonly number[],
  action: "merge" | "erase",
  overrideStyle?: Style,
): { commands: Command[]; createdIds: string[] } {
  const session = buildShapeBuilderRegions(doc, ids);
  if (!session) return { commands: [], createdIds: [] };

  const uniquePicked: number[] = [];
  for (const idx of regionIndices) {
    if (idx >= 0 && idx < session.regions.length && !uniquePicked.includes(idx)) {
      uniquePicked.push(idx);
    }
  }
  if (uniquePicked.length === 0) return { commands: [], createdIds: [] };
  // Clicking a single region in merge mode when there's only 1 region total is a no-op.
  if (action === "merge" && session.regions.length === 1 && !overrideStyle) {
    return { commands: [], createdIds: [] };
  }

  const pickedSet = new Set(uniquePicked);
  const createdNodes: PathNode[] = [];

  // Keep untouched regions as individual paths preserving their topmost source style.
  for (const r of session.regions) {
    if (pickedSet.has(r.index)) continue;
    const src = session.orderedNodes[r.sourceIndex] ?? session.orderedNodes[0]!;
    createdNodes.push(buildNormalizedPathNode(r.subpaths, session.toLocal, src));
  }

  if (action === "merge") {
    const firstPicked = session.regions[uniquePicked[0]!]!;
    const src = session.orderedNodes[firstPicked.sourceIndex] ?? session.orderedNodes[0]!;
    let mergedSubpaths: PathNode["subpaths"];
    if (uniquePicked.length === 1) {
      mergedSubpaths = firstPicked.subpaths;
    } else {
      const shapes = uniquePicked.map((idx) => session.regions[idx]!.drawSubpaths);
      mergedSubpaths = booleanSubpaths(shapes, "unite");
      if (mergedSubpaths.length === 0) {
        mergedSubpaths = uniquePicked.flatMap((idx) => session.regions[idx]!.subpaths);
      }
    }
    if (mergedSubpaths.length > 0) {
      createdNodes.push(buildNormalizedPathNode(mergedSubpaths, session.toLocal, src, overrideStyle));
    }
  }

  // Delete all source shapes in reverse document order, then insert resulting paths at the base slot.
  const commands: Command[] = [];
  for (let i = session.orderedIds.length - 1; i >= 0; i--) {
    commands.push({ type: "deleteNode", id: session.orderedIds[i]! });
  }
  let insertIndex = session.baseIndex;
  for (const id of session.orderedIds.slice(1)) {
    const f = findNode(doc, id);
    if (f && f.parent.id === session.baseParentId && f.index < session.baseIndex) {
      insertIndex--;
    }
  }
  const baseSlot = Math.max(0, insertIndex);
  const createdIds: string[] = [];
  for (let i = 0; i < createdNodes.length; i++) {
    const node = createdNodes[i]!;
    commands.push({ type: "createNode", parentId: session.baseParentId, index: baseSlot + i, node });
    createdIds.push(node.id);
  }

  return { commands, createdIds };
}
