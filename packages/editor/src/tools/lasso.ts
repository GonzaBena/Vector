import { findNode, isSelectable, nodeBounds, type Box, type Point, type SceneNode, type VectorDocument } from "@vector/core";
import type { MeasureText, Tool, ToolContext, ToolPointer } from "./types";

const MIN_STEP_MM = 0.5;

/** Ray-casting point-in-polygon test. */
export function pointInPolygon(p: Point, poly: readonly Point[]): boolean {
  if (poly.length < 3) return false;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!;
    const b = poly[j]!;
    const intersects = a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x;
    if (intersects) inside = !inside;
  }
  return inside;
}

function segmentsIntersect(a: Point, b: Point, c: Point, d: Point): boolean {
  const cross = (p: Point, q: Point, r: Point) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const d1 = cross(c, d, a);
  const d2 = cross(c, d, b);
  const d3 = cross(a, b, c);
  const d4 = cross(a, b, d);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

/** True when `box` intersects the closed polygon `poly` (containment or edge crossing). */
export function boxIntersectsPolygon(box: Box, poly: readonly Point[]): boolean {
  if (poly.length < 3) return false;
  const corners: Point[] = [
    { x: box.x, y: box.y },
    { x: box.x + box.width, y: box.y },
    { x: box.x + box.width, y: box.y + box.height },
    { x: box.x, y: box.y + box.height },
  ];
  const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  if (pointInPolygon(center, poly)) return true;
  if (corners.some((c) => pointInPolygon(c, poly))) return true;
  if (
    poly.some(
      (p) => p.x >= box.x && p.x <= box.x + box.width && p.y >= box.y && p.y <= box.y + box.height,
    )
  ) {
    return true;
  }
  const boxEdges: [Point, Point][] = [
    [corners[0]!, corners[1]!],
    [corners[1]!, corners[2]!],
    [corners[2]!, corners[3]!],
    [corners[3]!, corners[0]!],
  ];
  for (let i = 0; i < poly.length; i++) {
    const p1 = poly[i]!;
    const p2 = poly[(i + 1) % poly.length]!;
    for (const [e1, e2] of boxEdges) {
      if (segmentsIntersect(p1, p2, e1, e2)) return true;
    }
  }
  return false;
}

/** Finds all selectable nodes in `doc` (within `scope` if entered) touched by the lasso polygon. */
export function hitNodesInLasso(
  doc: VectorDocument,
  poly: readonly Point[],
  measureText: MeasureText,
  scope: string | null = null,
): string[] {
  if (poly.length < 3) return [];
  let candidates: readonly SceneNode[];
  if (scope !== null) {
    const g = findNode(doc, scope)?.node;
    candidates = g?.type === "group" ? g.children : [];
  } else {
    candidates = doc.layers.flatMap((l) => (l.visible && !l.locked ? l.children : []));
  }
  const hits: string[] = [];
  for (const node of candidates) {
    if (!isSelectable(doc, node.id)) continue;
    const box = nodeBounds(doc, node.id, measureText);
    if (box && boxIntersectsPolygon(box, poly)) hits.push(node.id);
  }
  return hits;
}

/**
 * Selección por Lazo (Q): freehand polygon selection of editable objects.
 * - Plain drag: replaces selection with touched objects.
 * - Shift+drag: adds touched objects to existing selection.
 * - Alt+drag: subtracts touched objects from existing selection.
 */
export function lassoTool(): Tool {
  let points: Point[] = [];
  let active = false;

  const cancel = (ctx: ToolContext) => {
    points = [];
    active = false;
    ctx.setOverlay(null);
  };

  return {
    id: "lasso",
    cursor: "crosshair",

    onPointerDown(e: ToolPointer, ctx: ToolContext) {
      if (e.button !== 0) return;
      if (ctx.store.getSnapshot().document === null) return;
      active = true;
      points = [e.page];
      ctx.setOverlay({ lasso: points });
    },

    onPointerMove(e: ToolPointer, ctx: ToolContext) {
      if (!active) return;
      const last = points[points.length - 1];
      if (!last || Math.hypot(e.page.x - last.x, e.page.y - last.y) >= MIN_STEP_MM) {
        points = [...points, e.page];
        ctx.setOverlay({ lasso: points });
      }
    },

    onPointerUp(e: ToolPointer, ctx: ToolContext) {
      if (!active) return;
      const poly = points.length >= 3 ? [...points, e.page] : [];
      cancel(ctx);
      const doc = ctx.store.getSnapshot().document;
      if (!doc) return;
      const hits = hitNodesInLasso(doc, poly, ctx.measureText, ctx.selection.scope);
      if (e.alt) {
        const drop = new Set(hits);
        ctx.selection.set(ctx.selection.ids.filter((id) => !drop.has(id)));
      } else if (e.shift) {
        const merged = [...ctx.selection.ids];
        for (const id of hits) if (!merged.includes(id)) merged.push(id);
        ctx.selection.set(merged);
      } else {
        ctx.selection.set(hits);
      }
    },

    onPointerCancel(ctx) {
      if (active) cancel(ctx);
    },

    onDeactivate(ctx) {
      if (active) cancel(ctx);
    },

    onKey(e, ctx) {
      if (e.key === "Escape" && active) {
        cancel(ctx);
        return true;
      }
      return false;
    },
  };
}
