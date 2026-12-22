import { findNode, nodePositions, type Point, type Segment, type Subpath, type VectorDocument } from "@vector/core";
import type { Overlay } from "./types";

/** `"id:subpath:point"`: how a node selection is keyed. */
export const nodeKey = (id: string, ref: { subpath: number; point: number }) => `${id}:${ref.subpath}:${ref.point}`;

type Placed = ReturnType<typeof nodePositions>[number];

/** The page-space segment between two consecutive nodes: a line, or a cubic when a handle is out. */
function segment(a: Placed, b: Placed): Segment {
  if (!a.out && !b.in) return { type: "L", x: b.p.x, y: b.p.y };
  const c1 = a.out ?? a.p;
  const c2 = b.in ?? b.p;
  return { type: "C", x1: c1.x, y1: c1.y, x2: c2.x, y2: c2.y, x: b.p.x, y: b.p.y };
}

/** The path's outline in page mm, one subpath per subpath of the object. */
function outlineOf(doc: VectorDocument, id: string, placed: Placed[]): Subpath[] {
  const node = findNode(doc, id)?.node;
  const subs = new Map<number, Placed[]>();
  for (const n of placed) subs.set(n.ref.subpath, [...(subs.get(n.ref.subpath) ?? []), n]);
  return [...subs].map(([i, pts]) => {
    const closed = node?.type === "rect" || node?.type === "ellipse" || (node?.type === "path" && node.subpaths[i]?.closed === true);
    const out: Subpath = [{ type: "M", x: pts[0]!.p.x, y: pts[0]!.p.y }];
    for (let k = 1; k < pts.length; k++) out.push(segment(pts[k - 1]!, pts[k]!));
    if (closed && pts.length > 1) out.push(segment(pts[pts.length - 1]!, pts[0]!), { type: "Z" });
    return out;
  });
}

/**
 * The outline and the nodes of the paths and lines `ids` in `doc`; the handles of the nodes in
 * `selected` (keys by `nodeKey`) are included.
 */
export function nodesOverlay(doc: VectorDocument, ids: readonly string[], selected: ReadonlySet<string>): Pick<Overlay, "outline" | "nodes"> {
  const outline: Subpath[] = [];
  const nodes: NonNullable<Overlay["nodes"]> = [];
  for (const id of ids) {
    const placed = nodePositions(doc, id);
    outline.push(...outlineOf(doc, id, placed));
    for (const n of placed) {
      const on = selected.has(nodeKey(id, n.ref));
      const handles: Point[] = on ? [n.in, n.out].filter((h): h is Point => h !== null) : [];
      nodes.push({ p: n.p, selected: on, handles });
    }
  }
  return { outline, nodes };
}
