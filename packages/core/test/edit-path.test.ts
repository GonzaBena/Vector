import { describe, it, expect } from "vitest";
import { createDocument, createEllipse, createGroup, createLine, createPath, createRect } from "../src/model/factory";
import type { Binding, PathNode, PathPoint, Point, SceneNode, VectorDocument } from "../src/model/types";
import { applyCommand } from "../src/commands/apply";
import type { Command } from "../src/commands/types";
import { findNode } from "../src/model/tree";
import { nodeToSubpaths, type Segment } from "../src/geometry/shapes";
import {
  deleteNodesCommands,
  editsAsPath,
  insertNodeCommands,
  moveHandleCommands,
  moveNodesCommands,
  nodePositions,
  pathHit,
  setNodeKindCommands,
  toPathCommands,
  toPathNode,
} from "../src/edit/path";

const tr = (o: Partial<{ x: number; y: number; rotation: number; scaleX: number; scaleY: number }>) => ({
  x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1, ...o,
});
function docWith(...nodes: SceneNode[]): VectorDocument {
  const doc = createDocument();
  doc.layers[0]!.children = nodes;
  return doc;
}
const run = (doc: VectorDocument, commands: Command[]) => applyCommand(doc, { type: "batch", commands }).doc;
const pathOf = (doc: VectorDocument, id: string) => findNode(doc, id)!.node as PathNode;
const pt = (x: number, y: number, extra: Partial<PathPoint> = {}): PathPoint => ({
  x, y, in: null, out: null, kind: "corner", ...extra,
});

function expectSegmentsEqual(a: Segment[], b: Segment[]) {
  expect(b.length).toBe(a.length);
  a.forEach((s, i) => {
    const o = b[i]!;
    expect(o.type).toBe(s.type);
    const want = s as unknown as Record<string, number>;
    const got = o as unknown as Record<string, number>;
    for (const k of Object.keys(want)) if (k !== "type") expect(got[k]).toBeCloseTo(want[k]!, 9);
  });
}

describe("toPathNode", () => {
  it("a rect without radius → one closed subpath of 4 corners without handles", () => {
    const r = createRect({ width: 10, height: 10, name: "R" });
    const p = toPathNode(r);
    expect(p.type).toBe("path");
    expect(p.id).toBe(r.id);
    expect(p.name).toBe("R");
    expect(p.subpaths).toHaveLength(1);
    expect(p.subpaths[0]!.closed).toBe(true);
    expect(p.subpaths[0]!.points).toHaveLength(4);
    for (const q of p.subpaths[0]!.points) expect(q).toMatchObject({ in: null, out: null, kind: "corner" });
  });
  it("a rect with radius 2 → 8 points and the same outline", () => {
    const r = createRect({ width: 10, height: 10, radius: [2, 2, 2, 2] });
    const p = toPathNode(r);
    expect(p.subpaths[0]!.points).toHaveLength(8);
    const a = nodeToSubpaths(r)[0]!;
    const b = nodeToSubpaths(p)[0]!;
    expectSegmentsEqual(a, b);
  });
  it("keeps style, transform and the bindings that are not size bindings", () => {
    const r = createRect({
      transform: tr({ x: 3, rotation: 10 }),
      opacity: 0.5,
      visible: false,
      locked: true,
      bindings: [
        { property: "width", variable: "w" },
        { property: "radius", variable: "r" },
        { property: "style.fill", variable: "c" },
      ],
    });
    const p = toPathNode(r);
    expect(p.transform).toEqual(r.transform);
    expect(p.style).toEqual(r.style);
    expect([p.opacity, p.visible, p.locked]).toEqual([0.5, false, true]);
    expect(p.bindings).toEqual([{ property: "style.fill", variable: "c" }]);
  });
  it("an ellipse → 4 symmetric points, same outline", () => {
    const e = createEllipse({ width: 20, height: 10 });
    const p = toPathNode(e);
    expect(p.subpaths[0]!.points).toHaveLength(4);
    for (const q of p.subpaths[0]!.points) expect(q.kind).toBe("symmetric");
    expectSegmentsEqual(nodeToSubpaths(e)[0]!, nodeToSubpaths(p)[0]!);
  });
  it("a line → one open subpath of 2 corners", () => {
    const p = toPathNode(createLine());
    expect(p.subpaths).toEqual([{ closed: false, points: [pt(0, 0), pt(10, 0)] }]);
  });
});

describe("toPathCommands", () => {
  it("keeps id and index; the batch applies; other types are ignored", () => {
    const a = createRect();
    const b = createEllipse();
    const c = createLine();
    const g = createGroup([createRect()]);
    const doc = docWith(a, b, c, g);
    const cmds = toPathCommands(doc, [b.id, c.id, g.id, "missing"]);
    const out = run(doc, cmds);
    const kids = out.layers[0]!.children;
    expect(kids.map((n) => n.id)).toEqual([a.id, b.id, c.id, g.id]);
    expect(kids.map((n) => n.type)).toEqual(["rect", "path", "path", "group"]);
  });
});

describe("nodePositions and moveNodesCommands", () => {
  const mk = (t: ReturnType<typeof tr>) => {
    const p = createPath({
      transform: tr({ x: 4, y: 1, rotation: 15 }),
      subpaths: [{ closed: false, points: [pt(0, 0, { out: { x: 2, y: 0 } }), pt(5, 5, { in: { x: 4, y: 5 } })] }],
    });
    const g = createGroup([p], { transform: t });
    return { doc: docWith(g), id: p.id };
  };
  for (const [label, t] of [
    ["rotated 30° and scaled x2", tr({ x: 7, y: -2, rotation: 30, scaleX: 2, scaleY: 2 })],
    ["mirrored with scaleX -1", tr({ x: 7, y: -2, scaleX: -1 })],
  ] as const) {
    it(`moves a node 3/4 mm in page space inside a group ${label}`, () => {
      const { doc, id } = mk(t);
      const before = nodePositions(doc, id);
      const out = run(doc, moveNodesCommands(doc, id, [{ subpath: 0, point: 1 }], 3, 4));
      const after = nodePositions(out, id);
      expect(after[1]!.p.x - before[1]!.p.x).toBeCloseTo(3, 9);
      expect(after[1]!.p.y - before[1]!.p.y).toBeCloseTo(4, 9);
      expect(after[1]!.in!.x - before[1]!.in!.x).toBeCloseTo(3, 9);
      expect(after[1]!.in!.y - before[1]!.in!.y).toBeCloseTo(4, 9);
      expect(after[0]!.p).toEqual(before[0]!.p);
    });
  }
  it("moves a line's end", () => {
    const l = createLine();
    const doc = docWith(l);
    const out = run(doc, moveNodesCommands(doc, l.id, [{ subpath: 0, point: 1 }], 1, 2));
    expect((findNode(out, l.id)!.node as typeof l).points[1]).toEqual({ x: 11, y: 2 });
    expect(nodePositions(doc, l.id).map((n) => n.ref)).toEqual([
      { subpath: 0, point: 0 },
      { subpath: 0, point: 1 },
    ]);
  });
});

describe("moveHandleCommands", () => {
  const sym = (kind: PathPoint["kind"]) =>
    createPath({
      subpaths: [
        {
          closed: false,
          points: [pt(0, 0), pt(10, 0, { in: { x: 8, y: 0 }, out: { x: 12, y: 0 }, kind }), pt(20, 0)],
        },
      ],
    });
  const move = (kind: PathPoint["kind"], to: Point, breakSymmetry?: boolean) => {
    const p = sym(kind);
    const doc = docWith(p);
    const out = run(doc, moveHandleCommands(doc, p.id, { subpath: 0, point: 1, side: "out" }, to, { breakSymmetry }));
    return pathOf(out, p.id).subpaths[0]!.points[1]!;
  };
  it("symmetric mirrors the opposite handle", () => {
    const q = move("symmetric", { x: 10, y: 4 });
    expect(q.out).toEqual({ x: 10, y: 4 });
    expect(q.in!.x).toBeCloseTo(10, 9);
    expect(q.in!.y).toBeCloseTo(-4, 9);
    expect(q.kind).toBe("symmetric");
  });
  it("smooth keeps the opposite length, collinear", () => {
    const q = move("smooth", { x: 10, y: 8 });
    expect(q.out).toEqual({ x: 10, y: 8 });
    expect(q.in!.x).toBeCloseTo(10, 9);
    expect(q.in!.y).toBeCloseTo(-2, 9);
    expect(q.kind).toBe("smooth");
  });
  it("breakSymmetry moves only that handle and turns the node into a corner", () => {
    const q = move("symmetric", { x: 10, y: 4 }, true);
    expect(q.in).toEqual({ x: 8, y: 0 });
    expect(q.out).toEqual({ x: 10, y: 4 });
    expect(q.kind).toBe("corner");
  });
  it("corner moves only that handle", () => {
    const q = move("corner", { x: 13, y: 1 });
    expect(q.in).toEqual({ x: 8, y: 0 });
    expect(q.kind).toBe("corner");
  });
  it("takes the target in page space", () => {
    const p = sym("corner");
    p.transform = tr({ x: 100, y: 50, scaleX: 2 });
    const doc = docWith(p);
    const out = run(doc, moveHandleCommands(doc, p.id, { subpath: 0, point: 1, side: "out" }, { x: 130, y: 60 }));
    expect(pathOf(out, p.id).subpaths[0]!.points[1]!.out).toEqual({ x: 15, y: 10 });
  });
});

describe("insertNodeCommands", () => {
  it("splitting a curve at 0.5 keeps the outline", () => {
    const p = createPath({
      subpaths: [
        {
          closed: false,
          points: [pt(0, 0, { out: { x: 0, y: 10 } }), pt(10, 10, { in: { x: 0, y: 10 } }), pt(20, 0)],
        },
      ],
    });
    const doc = docWith(p);
    const { commands, ref } = insertNodeCommands(doc, p.id, 0, 0, 0.5);
    expect(ref).toEqual({ subpath: 0, point: 1 });
    const out = run(doc, commands);
    const pts = pathOf(out, p.id).subpaths[0]!.points;
    expect(pts).toHaveLength(4);
    expect(pts[1]!.kind).toBe("smooth");
    const before = nodeToSubpaths(p)[0]!;
    const after = nodeToSubpaths(pathOf(out, p.id))[0]!;
    const cubic = (from: Point, s: Segment, t: number): Point => {
      if (s.type !== "C") throw new Error("expected C");
      const u = 1 - t;
      return {
        x: u ** 3 * from.x + 3 * u * u * t * s.x1 + 3 * u * t * t * s.x2 + t ** 3 * s.x,
        y: u ** 3 * from.y + 3 * u * u * t * s.y1 + 3 * u * t * t * s.y2 + t ** 3 * s.y,
      };
    };
    const m = before[0] as Segment & { x: number; y: number };
    const orig = before[1]!;
    const first = after[1]!;
    const second = after[2]!;
    const mid = { x: (first as { x: number }).x, y: (first as { y: number }).y };
    for (let i = 0; i <= 20; i++) {
      const u = i / 20;
      const want = cubic({ x: m.x, y: m.y }, orig, u);
      const got = u <= 0.5 ? cubic({ x: m.x, y: m.y }, first, 2 * u) : cubic(mid, second, 2 * u - 1);
      expect(got.x).toBeCloseTo(want.x, 9);
      expect(got.y).toBeCloseTo(want.y, 9);
    }
  });
  it("on a straight segment the new node is a corner at the midpoint; closing segment appends", () => {
    const p = createPath({
      subpaths: [{ closed: true, points: [pt(0, 0), pt(10, 0), pt(10, 10)] }],
    });
    const doc = docWith(p);
    const { commands, ref } = insertNodeCommands(doc, p.id, 0, 2, 0.5);
    expect(ref).toEqual({ subpath: 0, point: 3 });
    const q = pathOf(run(doc, commands), p.id).subpaths[0]!.points[3]!;
    expect(q).toEqual(pt(5, 5));
  });
  it("on a line it turns the line into a path", () => {
    const l = createLine();
    const doc = docWith(l);
    const { commands, ref } = insertNodeCommands(doc, l.id, 0, 0, 0.5);
    const out = run(doc, commands);
    expect(ref).toEqual({ subpath: 0, point: 1 });
    expect(pathOf(out, l.id).subpaths[0]!.points.map((q) => q.x)).toEqual([0, 5, 10]);
  });
});

describe("deleteNodesCommands", () => {
  const open3 = () => createPath({ subpaths: [{ closed: false, points: [pt(0, 0), pt(5, 0), pt(10, 0)] }] });
  it("deleting 1 point keeps the rest", () => {
    const p = open3();
    const doc = docWith(p);
    const out = run(doc, deleteNodesCommands(doc, p.id, [{ subpath: 0, point: 1 }]));
    expect(pathOf(out, p.id).subpaths[0]!.points.map((q) => q.x)).toEqual([0, 10]);
  });
  it("deleting 2 of 3 points of an open subpath removes the subpath", () => {
    const p = createPath({
      subpaths: [
        { closed: false, points: [pt(0, 0), pt(5, 0), pt(10, 0)] },
        { closed: false, points: [pt(0, 5), pt(5, 5)] },
      ],
    });
    const doc = docWith(p);
    const out = run(doc, deleteNodesCommands(doc, p.id, [{ subpath: 0, point: 0 }, { subpath: 0, point: 2 }]));
    expect(pathOf(out, p.id).subpaths).toHaveLength(1);
    expect(pathOf(out, p.id).subpaths[0]!.points[0]!.y).toBe(5);
  });
  it("deleting every point deletes the node", () => {
    const p = open3();
    const doc = docWith(p);
    const refs = [0, 1, 2].map((point) => ({ subpath: 0, point }));
    const out = run(doc, deleteNodesCommands(doc, p.id, refs));
    expect(findNode(out, p.id)).toBeNull();
  });
  it("a closed subpath left with 2 points becomes open", () => {
    const p = createPath({ subpaths: [{ closed: true, points: [pt(0, 0), pt(5, 0), pt(5, 5)] }] });
    const doc = docWith(p);
    const out = run(doc, deleteNodesCommands(doc, p.id, [{ subpath: 0, point: 1 }]));
    const sp = pathOf(out, p.id).subpaths[0]!;
    expect(sp.closed).toBe(false);
    expect(sp.points).toHaveLength(2);
  });
  it("on a line it does nothing", () => {
    const l = createLine();
    expect(deleteNodesCommands(docWith(l), l.id, [{ subpath: 0, point: 0 }])).toEqual([]);
  });
});

describe("setNodeKindCommands", () => {
  it("corner removes the handles", () => {
    const p = createPath({
      subpaths: [{ closed: false, points: [pt(0, 0), pt(5, 0, { in: { x: 4, y: 0 }, out: { x: 6, y: 0 }, kind: "smooth" }), pt(10, 0)] }],
    });
    const doc = docWith(p);
    const out = run(doc, setNodeKindCommands(doc, p.id, [{ subpath: 0, point: 1 }], "corner"));
    expect(pathOf(out, p.id).subpaths[0]!.points[1]).toEqual(pt(5, 0));
  });
  it("smooth puts handles on the tangent, 1/3 of the distance to each neighbour", () => {
    const p = createPath({ subpaths: [{ closed: false, points: [pt(0, 0), pt(6, 6), pt(18, 0)] }] });
    const doc = docWith(p);
    const out = run(doc, setNodeKindCommands(doc, p.id, [{ subpath: 0, point: 1 }], "smooth"));
    const q = pathOf(out, p.id).subpaths[0]!.points[1]!;
    expect(q.kind).toBe("smooth");
    const dPrev = Math.hypot(6, 6);
    const dNext = Math.hypot(12, 6);
    expect(Math.hypot(q.in!.x - 6, q.in!.y - 6)).toBeCloseTo(dPrev / 3, 9);
    expect(Math.hypot(q.out!.x - 6, q.out!.y - 6)).toBeCloseTo(dNext / 3, 9);
    // collinear, opposite sides
    const cross = (q.in!.x - 6) * (q.out!.y - 6) - (q.in!.y - 6) * (q.out!.x - 6);
    expect(cross).toBeCloseTo(0, 9);
    expect((q.in!.x - 6) * (q.out!.x - 6) + (q.in!.y - 6) * (q.out!.y - 6)).toBeLessThan(0);
  });
});

describe("edge cases", () => {
  it("smooth at an open end has one handle, so it is stored as corner", () => {
    const p = createPath({ subpaths: [{ closed: false, points: [pt(0, 0), pt(6, 0), pt(6, 6)] }] });
    const doc = docWith(p);
    const out = run(doc, setNodeKindCommands(doc, p.id, [{ subpath: 0, point: 0 }], "smooth"));
    const q = pathOf(out, p.id).subpaths[0]!.points[0]!;
    expect(q.in).toBeNull();
    expect(q.out).toEqual({ x: 2, y: 0 });
    expect(q.kind).toBe("corner");
  });
  it("opening a closed subpath clears the stale closing handles", () => {
    const p = createPath({
      subpaths: [
        {
          closed: true,
          points: [pt(0, 0, { in: { x: -1, y: 1 } }), pt(5, 0), pt(5, 5, { out: { x: 6, y: 6 } })],
        },
      ],
    });
    const doc = docWith(p);
    const out = run(doc, deleteNodesCommands(doc, p.id, [{ subpath: 0, point: 1 }]));
    const [a, b] = pathOf(out, p.id).subpaths[0]!.points;
    expect(a!.in).toBeNull();
    expect(b!.out).toBeNull();
    expect(pathOf(doc, p.id).subpaths[0]!.points[0]!.in).toEqual({ x: -1, y: 1 });
  });
  it("inserting at t=0 stores handles equal to their anchor as null", () => {
    const p = createPath({
      subpaths: [{ closed: false, points: [pt(0, 0, { out: { x: 0, y: 10 } }), pt(10, 0, { in: { x: 10, y: 10 } })] }],
    });
    const doc = docWith(p);
    const out = run(doc, insertNodeCommands(doc, p.id, 0, 0, 0).commands);
    const [a, n, b] = pathOf(out, p.id).subpaths[0]!.points;
    expect(a!.out).toBeNull();
    expect(n).toMatchObject({ x: 0, y: 0, in: null, kind: "corner" });
    expect(n!.out).toEqual({ x: 0, y: 10 });
    expect(b!.in).toEqual({ x: 10, y: 10 });
  });
  it("moveHandle does nothing for a missing handle or a line", () => {
    const p = createPath({ subpaths: [{ closed: false, points: [pt(0, 0), pt(5, 0, { out: { x: 6, y: 0 } })] }] });
    const doc = docWith(p);
    expect(moveHandleCommands(doc, p.id, { subpath: 0, point: 0, side: "out" }, { x: 1, y: 1 })).toEqual([]);
    expect(moveHandleCommands(doc, p.id, { subpath: 0, point: 1, side: "in" }, { x: 1, y: 1 })).toEqual([]);
    const l = createLine();
    expect(moveHandleCommands(docWith(l), l.id, { subpath: 0, point: 0, side: "out" }, { x: 1, y: 1 })).toEqual([]);
  });
});

describe("pathHit on a transformed path", () => {
  for (const [label, t] of [
    ["rotated and scaled group", tr({ x: 7, y: -2, rotation: 30, scaleX: 2, scaleY: 2 })],
    ["scaleX -1", tr({ x: 7, y: -2, scaleX: -1 })],
  ] as const) {
    it(`hits nodes and segments through a ${label}`, () => {
      const p = createPath({
        transform: tr({ x: 1, y: 2 }),
        subpaths: [{ closed: false, points: [pt(0, 0), pt(10, 0)] }],
      });
      const doc = docWith(createGroup([p], { transform: t }));
      const pos = nodePositions(doc, p.id);
      const a = pos[0]!.p;
      const b = pos[1]!.p;
      expect(pathHit(doc, p.id, { x: b.x + 0.1, y: b.y }, 0.5)).toEqual({ kind: "node", ref: { subpath: 0, point: 1 } });
      const mid = { x: a.x + (b.x - a.x) * 0.25, y: a.y + (b.y - a.y) * 0.25 };
      const h = pathHit(doc, p.id, mid, 0.5) as { kind: string; t: number; segment: number };
      expect(h).toMatchObject({ kind: "segment", segment: 0 });
      expect(h.t).toBeCloseTo(0.25, 9);
    });
  }
});

describe("pathHit", () => {
  it("a handle covering a node wins", () => {
    const p = createPath({
      subpaths: [
        {
          closed: false,
          points: [pt(0, 0, { out: { x: 5, y: 5.05 } }), pt(5, 5), pt(10, 0)],
        },
      ],
    });
    const doc = docWith(p);
    expect(pathHit(doc, p.id, { x: 5, y: 5 }, 0.5)).toEqual({ kind: "handle", ref: { subpath: 0, point: 0, side: "out" } });
    expect(pathHit(doc, p.id, { x: 10.1, y: 0 }, 0.5)).toEqual({ kind: "node", ref: { subpath: 0, point: 2 } });
  });
  it("0.1 mm from a segment → segment with t", () => {
    const p = createPath({ subpaths: [{ closed: false, points: [pt(0, 0), pt(10, 0)] }] });
    const doc = docWith(p);
    const h = pathHit(doc, p.id, { x: 3, y: 0.1 }, 0.5);
    expect(h).toMatchObject({ kind: "segment", subpath: 0, segment: 0 });
    expect((h as { t: number }).t).toBeCloseTo(0.3, 9);
    expect(pathHit(doc, p.id, { x: 3, y: 2 }, 0.5)).toBeNull();
  });
  it("t on a curve evaluates back near the hit point", () => {
    const p = createPath({
      subpaths: [{ closed: false, points: [pt(0, 0, { out: { x: 0, y: 10 } }), pt(10, 0, { in: { x: 10, y: 10 } })] }],
    });
    const doc = docWith(p);
    const h = pathHit(doc, p.id, { x: 5, y: 7.6 }, 0.5) as { kind: string; t: number };
    expect(h.kind).toBe("segment");
    expect(h.t).toBeCloseTo(0.5, 1);
  });
});

describe("rects edited as paths", () => {
  const setup = (bindings: Binding[] = []) => {
    const doc = createDocument();
    const rect = createRect({ name: "r", width: 40, height: 20, transform: tr({ x: 10, y: 10 }), bindings });
    doc.layers[0]!.children = [createRect({ name: "before" }), rect];
    return { doc, rect };
  };
  it("editsAsPath: rect (even with size bindings) and ellipse are directly node-editable", () => {
    const { doc, rect } = setup();
    expect(editsAsPath(doc, rect.id)).toBe(true);
    for (const property of ["width", "height", "radius"] as const) {
      const b = setup([{ property, variable: "v" }, { property: "style.fill", variable: "c" }]);
      expect(editsAsPath(b.doc, b.rect.id)).toBe(true);
      const after = run(b.doc, moveNodesCommands(b.doc, b.rect.id, [{ subpath: 0, point: 0 }], 5, 0));
      const converted = findNode(after, b.rect.id)!.node;
      expect(converted.type).toBe("path");
      // Size bindings are dropped on conversion, non-size bindings survive
      expect(converted.bindings).toEqual([{ property: "style.fill", variable: "c" }]);
    }
    const e = createEllipse({ width: 40, height: 20, transform: tr({ x: 10, y: 10 }) });
    doc.layers[0]!.children.push(e);
    expect(editsAsPath(doc, e.id)).toBe(true);
    expect(nodePositions(doc, e.id)).toHaveLength(4);
    const afterEllipse = run(doc, moveNodesCommands(doc, e.id, [{ subpath: 0, point: 0 }], 5, 0));
    expect(findNode(afterEllipse, e.id)!.node.type).toBe("path");
  });
  it("nodePositions of a square-cornered rect: four corners tl,tr,br,bl in page mm", () => {
    const { doc, rect } = setup();
    expect(nodePositions(doc, rect.id).map((n) => n.p)).toEqual([{ x: 10, y: 10 }, { x: 50, y: 10 }, { x: 50, y: 30 }, { x: 10, y: 30 }]);
  });
  it("moving a node replaces the rect with a path: same id, same index, one deleteNode + one createNode", () => {
    const { doc, rect } = setup();
    const cmds = moveNodesCommands(doc, rect.id, [{ subpath: 0, point: 1 }], 5, 0);
    expect(cmds.map((c) => c.type)).toEqual(["deleteNode", "createNode"]);
    const after = run(doc, cmds);
    const f = findNode(after, rect.id)!;
    expect(f.node.type).toBe("path");
    expect(f.index).toBe(1);
    expect(nodePositions(after, rect.id)[1]!.p).toEqual({ x: 55, y: 10 });
  });
  it("insert, delete, handle and kind commands also convert a rect", () => {
    const { doc, rect } = setup();
    expect(insertNodeCommands(doc, rect.id, 0, 0, 0.5).commands[0]!.type).toBe("deleteNode");
    expect(deleteNodesCommands(doc, rect.id, [{ subpath: 0, point: 0 }])[0]!.type).toBe("deleteNode");
    expect(setNodeKindCommands(doc, rect.id, [{ subpath: 0, point: 0 }], "smooth")[0]!.type).toBe("deleteNode");
  });
  it("a command that changes nothing on a rect returns [] (no conversion)", () => {
    const { doc, rect } = setup();
    expect(moveNodesCommands(doc, rect.id, [{ subpath: 0, point: 0 }], 0, 0)).toEqual([]);
  });
});
