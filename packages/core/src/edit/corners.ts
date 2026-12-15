// Corner-rounding widgets for rectangles in the Nodes tool: where the widget sits, and how a drag maps to a radius.
import { nodeWorldMatrix } from "../geometry/bounds";
import { applyToPoint } from "../geometry/matrix";
import { findNode } from "../model/tree";
import type { Point, RectNode, VectorDocument } from "../model/types";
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
