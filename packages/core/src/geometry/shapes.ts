import type { EllipseNode, ImageNode, LineNode, PathNode, RectNode, ReferenceNode } from "../model/types";
import { applyToPoint, type Matrix } from "./matrix";

export type Segment =
  | { type: "M" | "L"; x: number; y: number }
  | { type: "C"; x1: number; y1: number; x2: number; y2: number; x: number; y: number }
  | { type: "Z" };
export type Subpath = Segment[];

const K = 0.5522847498;

function rectSubpath(w: number, h: number, radius: [number, number, number, number]): Subpath {
  const max = Math.min(w, h) / 2;
  const [tl, tr, br, bl] = radius.map((r) => Math.max(0, Math.min(r, max))) as [number, number, number, number];
  const s: Subpath = [{ type: "M", x: tl, y: 0 }];
  let cx = tl;
  let cy = 0;
  const line = (x: number, y: number, closing = false) => {
    if (x === cx && y === cy) return;
    if (x === tl && y === 0 && closing) return; // Z closes back to the start
    s.push({ type: "L", x, y });
    cx = x;
    cy = y;
  };
  const corner = (r: number, x1: number, y1: number, x2: number, y2: number, x: number, y: number) => {
    if (r === 0) return;
    s.push({ type: "C", x1, y1, x2, y2, x, y });
    cx = x;
    cy = y;
  };
  line(w - tr, 0);
  corner(tr, w - tr + K * tr, 0, w, tr - K * tr, w, tr);
  line(w, h - br);
  corner(br, w, h - br + K * br, w - br + K * br, h, w - br, h);
  line(bl, h);
  corner(bl, bl - K * bl, h, 0, h - bl + K * bl, 0, h - bl);
  line(0, tl, true);
  corner(tl, 0, tl - K * tl, tl - K * tl, 0, tl, 0);
  s.push({ type: "Z" });
  return s;
}

function ellipseSubpath(w: number, h: number): Subpath {
  const cx = w / 2;
  const cy = h / 2;
  const kx = K * cx;
  const ky = K * cy;
  return [
    { type: "M", x: w, y: cy },
    { type: "C", x1: w, y1: cy + ky, x2: cx + kx, y2: h, x: cx, y: h },
    { type: "C", x1: cx - kx, y1: h, x2: 0, y2: cy + ky, x: 0, y: cy },
    { type: "C", x1: 0, y1: cy - ky, x2: cx - kx, y2: 0, x: cx, y: 0 },
    { type: "C", x1: cx + kx, y1: 0, x2: w, y2: cy - ky, x: w, y: cy },
    { type: "Z" },
  ];
}

function pathSubpaths(node: PathNode): Subpath[] {
  const out: Subpath[] = [];
  for (const sp of node.subpaths) {
    const pts = sp.points;
    const first = pts[0];
    if (!first) continue;
    const s: Subpath = [{ type: "M", x: first.x, y: first.y }];
    const link = (a: (typeof pts)[number], b: (typeof pts)[number], closing: boolean) => {
      if (!a.out && !b.in) {
        if (!closing && (a.x !== b.x || a.y !== b.y)) s.push({ type: "L", x: b.x, y: b.y });
        return;
      }
      const o = a.out ?? a;
      const i = b.in ?? b;
      s.push({ type: "C", x1: o.x, y1: o.y, x2: i.x, y2: i.y, x: b.x, y: b.y });
    };
    for (let i = 1; i < pts.length; i++) link(pts[i - 1]!, pts[i]!, false);
    if (sp.closed && pts.length > 1) {
      link(pts[pts.length - 1]!, first, true);
    }
    if (sp.closed && pts.length > 1) s.push({ type: "Z" });
    out.push(s);
  }
  return out;
}

/** Local-coordinate outlines. */
export function nodeToSubpaths(node: RectNode | EllipseNode | LineNode | PathNode | ImageNode | ReferenceNode): Subpath[] {
  switch (node.type) {
    case "rect":
      return [rectSubpath(node.width, node.height, node.radius)];
    case "ellipse":
      return [ellipseSubpath(node.width, node.height)];
    case "line": {
      const [a, b] = node.points;
      return [[{ type: "M", x: a.x, y: a.y }, { type: "L", x: b.x, y: b.y }]];
    }
    case "path":
      return pathSubpaths(node);
    case "image":
    case "reference":
      return [rectSubpath(node.width, node.height, [0, 0, 0, 0])];
  }
}

export function transformSubpaths(s: Subpath[], m: Matrix): Subpath[] {
  return s.map((sub) =>
    sub.map((seg): Segment => {
      if (seg.type === "Z") return seg;
      if (seg.type === "C") {
        const p1 = applyToPoint(m, { x: seg.x1, y: seg.y1 });
        const p2 = applyToPoint(m, { x: seg.x2, y: seg.y2 });
        const p = applyToPoint(m, seg);
        return { type: "C", x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y, x: p.x, y: p.y };
      }
      const p = applyToPoint(m, seg);
      return { type: seg.type, x: p.x, y: p.y };
    }),
  );
}
