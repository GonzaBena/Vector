import { describe, it, expect } from "vitest";
import { createDocument, createEllipse, createGroup, createImage, createRect, createText, createPath } from "../src/model/factory";
import { applyToPoint, fromTransform, invert, multiply, IDENTITY } from "../src/geometry/matrix";
import { nodeToSubpaths, transformSubpaths } from "../src/geometry/shapes";
import { toSvgPathData } from "../src/geometry/svgpath";
import { nodeBounds, nodeWorldMatrix, subpathsBounds } from "../src/geometry/bounds";

const tr = (o: Partial<{ x: number; y: number; rotation: number; scaleX: number; scaleY: number }>) => ({
  x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1, ...o,
});

describe("matrix", () => {
  it("transform order", () => {
    const p = applyToPoint(fromTransform({ x: 10, y: 0, rotation: 90, scaleX: 2, scaleY: 1 }), { x: 1, y: 0 });
    expect(p.x).toBeCloseTo(10);
    expect(p.y).toBeCloseTo(2);
  });
  it("invert", () => {
    const m = fromTransform({ x: 3, y: -4, rotation: 33, scaleX: 2, scaleY: 0.5 });
    const p = applyToPoint(invert(m), applyToPoint(m, { x: 7, y: 9 }));
    expect(p.x).toBeCloseTo(7);
    expect(p.y).toBeCloseTo(9);
  });
  it("multiply applies n first", () => {
    const m = multiply(fromTransform(tr({ x: 10 })), fromTransform(tr({ scaleX: 2 })));
    expect(applyToPoint(m, { x: 1, y: 0 })).toEqual({ x: 12, y: 0 });
    expect(multiply(IDENTITY, m).map((v) => v + 0)).toEqual(m.map((v) => v + 0));
  });
});

describe("shapes", () => {
  it("rect no radius", () =>
    expect(toSvgPathData(nodeToSubpaths(createRect({ width: 10, height: 5 })))).toBe("M0 0L10 0L10 5L0 5Z"));
  it("radius clamped", () =>
    expect(subpathsBounds(nodeToSubpaths(createRect({ width: 10, height: 4, radius: [50, 50, 50, 50] })))).toEqual({
      x: 0, y: 0, width: 10, height: 4,
    }));
  it("ellipse bounds exact", () => {
    const b = subpathsBounds(nodeToSubpaths(createEllipse({ width: 20, height: 10 })))!;
    expect(b.x).toBeCloseTo(0, 6);
    expect(b.y).toBeCloseTo(0, 6);
    expect(b.width).toBeCloseTo(20, 6);
    expect(b.height).toBeCloseTo(10, 6);
  });
  it("ellipse starts at (w,h/2) and closes", () => {
    const d = toSvgPathData(nodeToSubpaths(createEllipse({ width: 20, height: 10 })));
    expect(d.startsWith("M20 5C20 7.7614 15.5228 10 10 10")).toBe(true);
    expect(d.endsWith("Z")).toBe(true);
  });
  it("cubic extrema bounds", () => {
    const n = createPath({
      subpaths: [{ closed: false, points: [
        { x: 0, y: 0, in: null, out: { x: 0, y: 10 }, kind: "corner" },
        { x: 10, y: 0, in: { x: 10, y: 10 }, out: null, kind: "corner" },
      ] }],
    });
    const s = nodeToSubpaths(n);
    expect(toSvgPathData(s)).toBe("M0 0C0 10 10 10 10 0");
    expect(subpathsBounds(s)!.height).toBeCloseTo(7.5);
  });
  it("path line segments and empty cases", () => {
    const n = createPath({
      subpaths: [
        { closed: true, points: [
          { x: 0, y: 0, in: null, out: null, kind: "corner" },
          { x: 4, y: 0, in: null, out: null, kind: "corner" },
          { x: 4, y: 4, in: null, out: null, kind: "corner" },
        ] },
        { closed: false, points: [{ x: 1, y: 1, in: null, out: null, kind: "corner" }] },
      ],
    });
    expect(toSvgPathData(nodeToSubpaths(n))).toBe("M0 0L4 0L4 4ZM1 1");
    expect(nodeToSubpaths(createPath())).toEqual([]);
    expect(subpathsBounds([])).toBeNull();
  });
  it("number formatting", () => {
    const s = transformSubpaths(nodeToSubpaths(createRect({ width: 1, height: 1 })), [1, 0, 0, 1, -0.123456, 0]);
    expect(toSvgPathData(s)).toBe("M-0.1235 0L0.8765 0L0.8765 1L-0.1235 1Z");
    expect(toSvgPathData([[{ type: "M", x: -0, y: 0 }]])).toBe("M0 0");
  });
});

describe("bounds", () => {
  it("nested world bounds", () => {
    const r = createRect({ width: 10, height: 10 });
    const g = createGroup([r], { transform: tr({ x: 5 }) });
    const doc = createDocument();
    doc.layers[0]!.children.push(g);
    expect(nodeBounds(doc, r.id)).toEqual({ x: 5, y: 0, width: 10, height: 10 });
    expect(nodeWorldMatrix(doc, r.id)).toEqual([1, 0, 0, 1, 5, 0]);
    expect(() => nodeWorldMatrix(doc, "nope")).toThrow("NODE_NOT_FOUND");
  });
  it("rotated bounds", () => {
    const r = createRect({ width: 10, height: 10, transform: tr({ rotation: 45 }) });
    const doc = createDocument();
    doc.layers[0]!.children.push(r);
    expect(nodeBounds(doc, r.id)!.width).toBeCloseTo(14.142, 3);
  });
  it("clip group bounds = mask", () => {
    const mask = createRect({ width: 10, height: 10 });
    const img = createImage("a", { width: 100, height: 100 });
    const g = createGroup([mask, img], { clip: true });
    const doc = createDocument();
    doc.layers[0]!.children.push(g);
    expect(nodeBounds(doc, g.id)).toEqual({ x: 0, y: 0, width: 10, height: 10 });
  });
  it("group skips hidden children; empty group null", () => {
    const a = createRect({ width: 10, height: 10 });
    const b = createRect({ width: 10, height: 10, visible: false, transform: tr({ x: 100 }) });
    const g = createGroup([a, b]);
    const e = createGroup([]);
    const doc = createDocument();
    doc.layers[0]!.children.push(g, e);
    expect(nodeBounds(doc, g.id)).toEqual({ x: 0, y: 0, width: 10, height: 10 });
    expect(nodeBounds(doc, e.id)).toBeNull();
  });
  it("text uses measureText", () => {
    const t = createText({ transform: tr({ x: 5, y: 5 }) });
    const doc = createDocument();
    doc.layers[0]!.children.push(t);
    expect(nodeBounds(doc, t.id)).toBeNull();
    expect(nodeBounds(doc, t.id, () => ({ x: 0, y: 0, width: 20, height: 8 }))).toEqual({ x: 5, y: 5, width: 20, height: 8 });
  });
});
