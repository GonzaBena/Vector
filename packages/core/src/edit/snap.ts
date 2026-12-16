import { nodeBounds, type Box } from "../geometry/bounds";
import { findNode } from "../model/tree";
import type { Point, SceneNode, TextNode, VectorDocument } from "../model/types";

export type SnapLines = { x: number[]; y: number[] };
export type Guide = { axis: "x" | "y"; at: number };

/**
 * Lines objects can snap to: page edges and center, plus the edges and centers of the bounds of every
 * visible first-level object (direct children of visible layers). Locked objects and references count.
 * With a `scope` (the id of a group being edited) the objects are that group's children instead
 * (the group itself contains what moves, so it is no target); an unknown scope falls back to first level.
 */
export function snapTargets(doc: VectorDocument, exclude: string[], measureText?: (n: TextNode) => Box, scope?: string | null): SnapLines {
  const x = [0, doc.page.width / 2, doc.page.width];
  const y = [0, doc.page.height / 2, doc.page.height];
  // The ruler guides saved with the document are lines too.
  for (const g of doc.guides ?? []) (g.axis === "x" ? x : y).push(g.at);
  const skip = new Set(exclude);
  const add = (node: SceneNode) => {
    if (!node.visible || skip.has(node.id)) return;
    const b = nodeBounds(doc, node.id, measureText);
    if (!b) return;
    x.push(b.x, b.x + b.width / 2, b.x + b.width);
    y.push(b.y, b.y + b.height / 2, b.y + b.height);
  };
  const group = scope ? findNode(doc, scope)?.node : undefined;
  if (group?.type === "group") {
    group.children.forEach(add);
    return { x, y };
  }
  for (const layer of doc.layers) {
    if (!layer.visible) continue;
    layer.children.forEach(add);
  }
  return { x, y };
}

/** Signed shift that moves v onto the nearest line within tol (lines and grid multiples), or null. */
function pull(v: number, lines: number[], tol: number, grid?: number): { d: number; at: number; guide: boolean } | null {
  let best: { d: number; at: number; guide: boolean } | null = null;
  const consider = (at: number, guide: boolean) => {
    const d = at - v;
    if (Math.abs(d) <= tol && (!best || Math.abs(d) < Math.abs(best.d))) best = { d, at, guide };
  };
  if (grid && grid > 0) consider(Math.round(v / grid) * grid, false);
  for (const l of lines) consider(l, true);
  return best;
}

export function snapPoint(p: Point, t: SnapLines, tol: number, grid?: number): { p: Point; guides: Guide[] } {
  const guides: Guide[] = [];
  const out = { ...p };
  const px = pull(p.x, t.x, tol, grid);
  if (px) {
    out.x = px.at;
    if (px.guide) guides.push({ axis: "x", at: px.at });
  }
  const py = pull(p.y, t.y, tol, grid);
  if (py) {
    out.y = py.at;
    if (py.guide) guides.push({ axis: "y", at: py.at });
  }
  return { p: out, guides };
}

export function snapBox(b: Box, t: SnapLines, tol: number, grid?: number): { dx: number; dy: number; guides: Guide[] } {
  const axis = (start: number, size: number, lines: number[], name: "x" | "y") => {
    let best: { d: number; at: number; guide: boolean } | null = null;
    for (const v of [start, start + size / 2, start + size]) {
      const r = pull(v, lines, tol, grid);
      if (r && (!best || Math.abs(r.d) < Math.abs(best.d))) best = r;
    }
    return { d: best ? best.d : 0, guide: best && best.guide ? ({ axis: name, at: best.at } as Guide) : null };
  };
  const gx = axis(b.x, b.width, t.x, "x");
  const gy = axis(b.y, b.height, t.y, "y");
  return { dx: gx.d, dy: gy.d, guides: [gx.guide, gy.guide].filter((g): g is Guide => g !== null) };
}
