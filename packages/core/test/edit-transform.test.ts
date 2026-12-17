import { describe, it, expect } from "vitest";
import { createDocument, createGroup, createImage, createLine, createPath, createRect, createText } from "../src/model/factory";
import type { ImageNode, LineNode, RectNode, SceneNode, TextNode, VectorDocument } from "../src/model/types";
import { applyCommand } from "../src/commands/apply";
import type { Command } from "../src/commands/types";
import { findNode } from "../src/model/tree";
import { nodeBounds, nodeWorldMatrix, type Box } from "../src/geometry/bounds";
import { applyToPoint, IDENTITY } from "../src/geometry/matrix";
import { moveCommands, resizeCommands, resizeToSizeCommands, rotateCommands, selectionBox } from "../src/edit/transform";

const tr = (o: Partial<{ x: number; y: number; rotation: number; scaleX: number; scaleY: number }>) => ({
  x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1, ...o,
});

function docWith(...nodes: SceneNode[]): VectorDocument {
  const doc = createDocument();
  doc.layers[0]!.children = nodes;
  return doc;
}
const run = (doc: VectorDocument, commands: Command[]) => applyCommand(doc, { type: "batch", commands }).doc;
const node = <T extends SceneNode>(doc: VectorDocument, id: string) => findNode(doc, id)!.node as T;
const bounds = (doc: VectorDocument, id: string) => nodeBounds(doc, id)!;

function expectBox(b: Box, x: number, y: number, w: number, h: number) {
  expect(b.x).toBeCloseTo(x, 9);
  expect(b.y).toBeCloseTo(y, 9);
  expect(b.width).toBeCloseTo(w, 9);
  expect(b.height).toBeCloseTo(h, 9);
}

describe("selectionBox", () => {
  it("one node: local box, rotation and world matrix", () => {
    const r = createRect({ width: 20, height: 10, transform: tr({ x: 5, y: 7, rotation: 30 }) });
    const doc = docWith(r);
    const s = selectionBox(doc, [r.id])!;
    expect(s.box).toEqual({ x: 0, y: 0, width: 20, height: 10 });
    expect(s.rotation).toBeCloseTo(30, 9);
    expect(s.matrix).toEqual(nodeWorldMatrix(doc, r.id));
  });
  it("several nodes: union of page bounds", () => {
    const a = createRect();
    const b = createRect({ transform: tr({ x: 20, y: 5 }) });
    const s = selectionBox(docWith(a, b), [a.id, b.id])!;
    expectBox(s.box, 0, 0, 30, 15);
    expect(s.rotation).toBe(0);
    expect(s.matrix).toEqual(IDENTITY);
  });
  it("nothing selected → null", () => {
    expect(selectionBox(docWith(), [])).toBeNull();
    expect(selectionBox(docWith(), ["missing"])).toBeNull();
  });
});

describe("moveCommands", () => {
  it("moves in page space through a translated and rotated group", () => {
    const r = createRect({ transform: tr({ x: 3, y: 4 }) });
    const g = createGroup([r], { transform: tr({ x: 50, y: 30, rotation: 90 }) });
    const doc = docWith(g);
    const before = bounds(doc, r.id);
    const after = bounds(run(doc, moveCommands(doc, [r.id], 10, 0)), r.id);
    expectBox(after, before.x + 10, before.y, before.width, before.height);
  });
  it("one updateNode of transform x/y per id", () => {
    const r = createRect({ transform: tr({ x: 1, y: 2 }) });
    const cmds = moveCommands(docWith(r), [r.id], 3, 4);
    expect(cmds).toEqual([{ type: "updateNode", id: r.id, patch: { transform: { x: 4, y: 6 } } }]);
  });
});

describe("resizeCommands, one node", () => {
  const sq = () => createRect({ width: 10, height: 10 });

  it("se handle resizes width/height", () => {
    const r = sq();
    const doc = docWith(r);
    const out = run(doc, resizeCommands(doc, [r.id], "se", { x: 10, y: 10 }, { x: 20, y: 15 }, {}));
    expect(node<RectNode>(out, r.id)).toMatchObject({ width: 20, height: 15, transform: { x: 0, y: 0 } });
  });
  it("keepRatio", () => {
    const r = sq();
    const doc = docWith(r);
    const out = run(doc, resizeCommands(doc, [r.id], "se", { x: 10, y: 10 }, { x: 20, y: 15 }, { keepRatio: true }));
    expect(node<RectNode>(out, r.id)).toMatchObject({ width: 20, height: 20 });
    expectBox(bounds(out, r.id), 0, 0, 20, 20);
  });
  it("fromCenter keeps the center", () => {
    const r = sq();
    const doc = docWith(r);
    const out = run(doc, resizeCommands(doc, [r.id], "se", { x: 10, y: 10 }, { x: 20, y: 15 }, { fromCenter: true }));
    expect(node<RectNode>(out, r.id)).toMatchObject({ width: 30, height: 20 });
    expectBox(bounds(out, r.id), -10, -5, 30, 20);
  });
  it("rotated rect: se handle keeps the nw corner fixed in page space", () => {
    const r = createRect({ width: 20, height: 10, transform: tr({ x: 40, y: 25, rotation: 30 }) });
    const doc = docWith(r);
    const W = nodeWorldMatrix(doc, r.id);
    const nw = applyToPoint(W, { x: 0, y: 0 });
    const out = run(doc, resizeCommands(doc, [r.id], "se", applyToPoint(W, { x: 20, y: 10 }), { x: 70, y: 60 }, {}));
    const p = applyToPoint(nodeWorldMatrix(out, r.id), { x: 0, y: 0 });
    expect(Math.abs(p.x - nw.x)).toBeLessThan(1e-9);
    expect(Math.abs(p.y - nw.y)).toBeLessThan(1e-9);
    expect(node<RectNode>(out, r.id).transform.rotation).toBe(30);
  });
  it("rotated rect: nw handle keeps the se corner fixed in page space", () => {
    const r = createRect({ width: 20, height: 10, transform: tr({ x: 40, y: 25, rotation: 30 }) });
    const doc = docWith(r);
    const W = nodeWorldMatrix(doc, r.id);
    const se = applyToPoint(W, { x: 20, y: 10 });
    const out = run(doc, resizeCommands(doc, [r.id], "nw", applyToPoint(W, { x: 0, y: 0 }), { x: 30, y: 20 }, {}));
    const n = node<RectNode>(out, r.id);
    const p = applyToPoint(nodeWorldMatrix(out, r.id), { x: n.width, y: n.height });
    expect(Math.abs(p.x - se.x)).toBeLessThan(1e-9);
    expect(Math.abs(p.y - se.y)).toBeLessThan(1e-9);
  });
  const near = (p: { x: number; y: number }, q: { x: number; y: number }) => {
    expect(Math.abs(p.x - q.x)).toBeLessThan(1e-9);
    expect(Math.abs(p.y - q.y)).toBeLessThan(1e-9);
  };
  // Dragged corner lands exactly on `to`, opposite corner stays put, rotation untouched.
  function checkCorners(doc: VectorDocument, r: RectNode, to: { x: number; y: number }) {
    const W = nodeWorldMatrix(doc, r.id);
    const nw = applyToPoint(W, { x: 0, y: 0 });
    const se = applyToPoint(W, { x: r.width, y: r.height });
    const bySe = run(doc, resizeCommands(doc, [r.id], "se", se, to, {}));
    const a = node<RectNode>(bySe, r.id);
    near(applyToPoint(nodeWorldMatrix(bySe, r.id), { x: 0, y: 0 }), nw);
    near(applyToPoint(nodeWorldMatrix(bySe, r.id), { x: a.width, y: a.height }), to);
    expect(a.transform.rotation).toBe(r.transform.rotation);
    const byNw = run(doc, resizeCommands(doc, [r.id], "nw", nw, to, {}));
    const b = node<RectNode>(byNw, r.id);
    near(applyToPoint(nodeWorldMatrix(byNw, r.id), { x: 0, y: 0 }), to);
    near(applyToPoint(nodeWorldMatrix(byNw, r.id), { x: b.width, y: b.height }), se);
  }
  it("rotated rect: dragged corner lands on the pointer", () => {
    const r = createRect({ width: 20, height: 10, transform: tr({ x: 40, y: 25, rotation: 30 }) });
    checkCorners(docWith(r), r, { x: 47, y: 36 });
  });
  it("rotated rect inside a translated and rotated group: dragged corner lands on the pointer", () => {
    const r = createRect({ width: 20, height: 10, transform: tr({ x: 5, y: 3, rotation: 30 }) });
    const g = createGroup([r], { transform: tr({ x: 50, y: 30, rotation: 90 }) });
    // page: rect origin ≈ (47, 35), its local x axis points to 120°
    checkCorners(docWith(g), r, { x: 30, y: 45 });
  });
  it("width 0 grows back from the dragged distance", () => {
    const r = sq();
    const doc = docWith(r);
    const flat = run(doc, resizeCommands(doc, [r.id], "w", { x: 0, y: 5 }, { x: 25, y: 5 }, {}));
    expect(node<RectNode>(flat, r.id)).toMatchObject({ width: 0, transform: { x: 10 } });
    const back = run(flat, resizeCommands(flat, [r.id], "e", { x: 10, y: 5 }, { x: 17, y: 5 }, {}));
    expect(node<RectNode>(back, r.id)).toMatchObject({ width: 7, height: 10, transform: { x: 10, y: 0 } });
    const left = run(flat, resizeCommands(flat, [r.id], "w", { x: 10, y: 5 }, { x: 4, y: 5 }, {}));
    expect(node<RectNode>(left, r.id)).toMatchObject({ width: 6, transform: { x: 4 } });
  });
  it("w handle dragged past the right edge → width 0", () => {
    const r = sq();
    const doc = docWith(r);
    const out = run(doc, resizeCommands(doc, [r.id], "w", { x: 0, y: 5 }, { x: 25, y: 5 }, {}));
    expect(node<RectNode>(out, r.id)).toMatchObject({ width: 0, height: 10, transform: { x: 10, y: 0 } });
  });
  it("line moves its points", () => {
    const l = createLine();
    const doc = docWith(l);
    const out = run(doc, resizeCommands(doc, [l.id], "e", { x: 10, y: 0 }, { x: 20, y: 0 }, {}));
    expect(node<LineNode>(out, l.id).points).toEqual([{ x: 0, y: 0 }, { x: 20, y: 0 }]);
  });
  it("group and path change scaleX/scaleY", () => {
    const g = createGroup([createRect({ transform: tr({ x: 10, y: 10 }) })]);
    const doc = docWith(g);
    const out = run(doc, resizeCommands(doc, [g.id], "nw", { x: 10, y: 10 }, { x: 0, y: 0 }, {}));
    expect(node(out, g.id).transform).toMatchObject({ scaleX: 2, scaleY: 2 });
    expectBox(bounds(out, g.id), 0, 0, 20, 20);

    const p = createPath({
      subpaths: [{ closed: true, points: [
        { x: 0, y: 0, in: null, out: null, kind: "corner" },
        { x: 10, y: 0, in: null, out: null, kind: "corner" },
        { x: 10, y: 5, in: null, out: null, kind: "corner" },
      ] }],
    });
    const doc2 = docWith(p);
    const out2 = run(doc2, resizeCommands(doc2, [p.id], "s", { x: 5, y: 5 }, { x: 5, y: 10 }, {}));
    expect(node(out2, p.id).transform).toMatchObject({ scaleX: 1, scaleY: 2 });
    expectBox(bounds(out2, p.id), 0, 0, 10, 10);
  });
  it("box text selectionBox uses its declared frame even when measureText overflows", () => {
    const t = createText({ mode: "box", width: 20, height: 10, transform: tr({ x: 5, y: 7 }) });
    const doc = docWith(t);
    const bigGlyphs = () => ({ x: -10, y: 0, width: 40, height: 30 });
    const s = selectionBox(doc, [t.id], bigGlyphs)!;
    expect(s.box).toEqual({ x: 0, y: 0, width: 20, height: 10 });
  });
  it("box text resizes width/height (preserving scaleX/scaleY), and scaleBoxText scales transform instead", () => {
    const t = createText({ mode: "box", width: 20, height: 10, transform: tr({ x: 10, y: 10, rotation: 30 }) });
    const doc = docWith(t);
    const W = nodeWorldMatrix(doc, t.id);
    const nw = applyToPoint(W, { x: 0, y: 0 });
    const se = applyToPoint(W, { x: 20, y: 10 });
    const target = { x: se.x + 15, y: se.y + 8 };

    const resized = run(doc, resizeCommands(doc, [t.id], "se", se, target, {}));
    const nResized = node<TextNode>(resized, t.id);
    expect(nResized.transform.scaleX).toBe(1);
    expect(nResized.transform.scaleY).toBe(1);
    expect(nResized.width).not.toBeCloseTo(20, 3);
    near(applyToPoint(nodeWorldMatrix(resized, t.id), { x: 0, y: 0 }), nw);
    near(applyToPoint(nodeWorldMatrix(resized, t.id), { x: nResized.width, y: nResized.height }), target);

    const scaled = run(doc, resizeCommands(doc, [t.id], "se", se, target, { scaleBoxText: true }));
    const nScaled = node<TextNode>(scaled, t.id);
    expect(nScaled.width).toBe(20);
    expect(nScaled.height).toBe(10);
    expect(nScaled.transform.scaleX).not.toBeCloseTo(1, 3);
  });
  it("point text scales transform.scaleX/scaleY", () => {
    const t = createText({ mode: "point", content: "Hi" });
    const doc = docWith(t);
    const measure = () => ({ x: 0, y: 0, width: 10, height: 5 });
    const out = run(doc, resizeCommands(doc, [t.id], "se", { x: 10, y: 5 }, { x: 20, y: 15 }, { measureText: measure }));
    expect(node<TextNode>(out, t.id).transform).toMatchObject({ scaleX: 2, scaleY: 3 });
  });
});

describe("resizeCommands, several nodes", () => {
  it("doubling the common box from nw doubles sizes and distances", () => {
    const a = createRect({ transform: tr({ x: 10, y: 10 }) });
    const b = createRect({ transform: tr({ x: 30, y: 20 }) });
    const doc = docWith(a, b);
    // common box (10,10)-(40,30); drag nw to double it around the fixed se corner (40,30)
    const out = run(doc, resizeCommands(doc, [a.id, b.id], "nw", { x: 10, y: 10 }, { x: -20, y: -10 }, {}));
    const box = selectionBox(out, [a.id, b.id])!.box;
    expectBox(box, -20, -10, 60, 40);
    expectBox(bounds(out, a.id), -20, -10, 20, 20);
    expectBox(bounds(out, b.id), 20, 10, 20, 20);
  });
  it("rotated members keep their rotation", () => {
    const a = createRect();
    const b = createRect({ transform: tr({ x: 30, y: 0, rotation: 45 }) });
    const doc = docWith(a, b);
    const s = selectionBox(doc, [a.id, b.id])!.box;
    const out = run(doc, resizeCommands(doc, [a.id, b.id], "se",
      { x: s.x + s.width, y: s.y + s.height }, { x: s.x + 2 * s.width, y: s.y + 2 * s.height }, {}));
    expect(node(out, b.id).transform.rotation).toBe(45);
    expectBox(bounds(out, b.id), 2 * bounds(doc, b.id).x - s.x, 2 * bounds(doc, b.id).y - s.y,
      2 * bounds(doc, b.id).width, 2 * bounds(doc, b.id).height);
  });
});

describe("rotateCommands", () => {
  it("rotates around a center and normalizes the angle", () => {
    const r = createRect();
    const doc = docWith(r);
    const once = run(doc, rotateCommands(doc, [r.id], { x: 5, y: 5 }, 90));
    expectBox(bounds(once, r.id), 0, 0, 10, 10);
    expect(node(once, r.id).transform.rotation).toBe(90);
    const twice = run(once, rotateCommands(once, [r.id], { x: 5, y: 5 }, 270));
    expect(node(twice, r.id).transform.rotation).toBe(0);
    expectBox(bounds(twice, r.id), 0, 0, 10, 10);
  });
  it("normalizes to (-180, 180]", () => {
    const r = createRect({ transform: tr({ rotation: 170 }) });
    const doc = docWith(r);
    expect(node(run(doc, rotateCommands(doc, [r.id], { x: 0, y: 0 }, 20)), r.id).transform.rotation).toBe(-170);
    expect(node(run(doc, rotateCommands(doc, [r.id], { x: 0, y: 0 }, 10)), r.id).transform.rotation).toBe(180);
  });
  it("inside a transformed group rotates around the page-space center", () => {
    const r = createRect({ transform: tr({ x: 5, y: 0 }) });
    const g = createGroup([r], { transform: tr({ x: 20, y: 10, rotation: 30 }) });
    const doc = docWith(g);
    const before = applyToPoint(nodeWorldMatrix(doc, r.id), { x: 5, y: 5 }); // rect center in page
    const out = run(doc, rotateCommands(doc, [r.id], before, 60));
    const after = applyToPoint(nodeWorldMatrix(out, r.id), { x: 5, y: 5 });
    expect(after.x).toBeCloseTo(before.x, 9);
    expect(after.y).toBeCloseTo(before.y, 9);
    expect(node(out, r.id).transform.rotation).toBe(60);
  });
});

describe("resizeToSizeCommands", () => {
  it("resizes keeping center, se, and edge anchors fixed", () => {
    const r = createRect({ width: 20, height: 10, transform: tr({ x: 10, y: 20 }) });
    const doc = docWith(r);

    // Center anchor: center (20, 25) stays fixed when widening to 40
    const byCenter = run(doc, resizeToSizeCommands(doc, [r.id], { width: 40 }, { anchor: "center" }));
    expectBox(bounds(byCenter, r.id), 0, 20, 40, 10);

    // Bottom-right anchor: (30, 30) stays fixed when changing height to 20 with keepRatio
    const bySe = run(doc, resizeToSizeCommands(doc, [r.id], { height: 20 }, { anchor: "se", keepRatio: true }));
    expectBox(bounds(bySe, r.id), -10, 10, 40, 20);

    // Top-center anchor: (20, 20) stays fixed when changing width to 10 with keepRatio
    const byN = run(doc, resizeToSizeCommands(doc, [r.id], { width: 10 }, { anchor: "n", keepRatio: true }));
    expectBox(bounds(byN, r.id), 15, 20, 10, 5);
  });

  it("keeps rotated node center fixed when resized from center", () => {
    const r = createRect({ width: 20, height: 10, transform: tr({ x: 10, y: 20, rotation: 45 }) });
    const doc = docWith(r);
    const before = applyToPoint(nodeWorldMatrix(doc, r.id), { x: 10, y: 5 });
    const out = run(doc, resizeToSizeCommands(doc, [r.id], { width: 40 }, { anchor: "center", keepRatio: true }));
    const n = node(out, r.id) as typeof r;
    expect(n.width).toBeCloseTo(40, 9);
    expect(n.height).toBeCloseTo(20, 9);
    const after = applyToPoint(nodeWorldMatrix(out, r.id), { x: 20, y: 10 });
    expect(after.x).toBeCloseTo(before.x, 9);
    expect(after.y).toBeCloseTo(before.y, 9);
  });

  it("resizes multiple nodes proportionally around chosen anchor", () => {
    const a = createRect({ width: 10, height: 10, transform: tr({ x: 0, y: 0 }) });
    const b = createRect({ width: 10, height: 10, transform: tr({ x: 10, y: 10 }) });
    const doc = docWith(a, b);
    // Common box is (0, 0, 20, 20); center is (10, 10). Scaling width to 40 with keepRatio -> (-10, -10, 40, 40)
    const out = run(doc, resizeToSizeCommands(doc, [a.id, b.id], { width: 40 }, { anchor: "center", keepRatio: true }));
    expectBox(selectionBox(out, [a.id, b.id])!.box, -10, -10, 40, 40);
  });
});

describe("clipped image fit synchronization", () => {
  function fittedClipDoc(fit: ImageNode["fit"]) {
    const mask = createRect({ width: 20, height: 10, transform: tr({ x: 50, y: 30 }) });
    // Raw stored frame is deliberately distant/small; asset is 100x100 square.
    const img = createImage("a1", { width: 5, height: 5, transform: tr({ x: 0, y: 0, rotation: 35 }), fit });
    const g = createGroup([mask, img], { clip: true });
    const doc = docWith(g);
    doc.assets = { a1: { id: "a1", kind: "image", mime: "image/png", path: "a.png", name: "a.png", width: 100, height: 100 } };
    return { doc, mask, img, g };
  }

  it("selectionBox and nodeBounds match the fitted visual frame for fill and fit modes", () => {
    const { doc, img } = fittedClipDoc("fill");
    // 100x100 covering 20x10 at (50, 30) => 20x20 centered at (60, 35) => (50, 25, 20, 20), rot 0.
    expectBox(bounds(doc, img.id), 50, 25, 20, 20);
    const sel = selectionBox(doc, [img.id])!;
    expect(sel.rotation).toBeCloseTo(0, 9);
    expectBox(sel.box, 0, 0, 20, 20);
    expect(applyToPoint(sel.matrix, { x: 0, y: 0 })).toEqual({ x: 50, y: 25 });

    const fitCase = fittedClipDoc("fit");
    // 100x100 contained in 20x10 at (50, 30) => 10x10 centered => (55, 30, 10, 10).
    expectBox(bounds(fitCase.doc, fitCase.img.id), 55, 30, 10, 10);
  });

  it("moving, resizing, and rotating a fitted clipped image bakes its visual geometry and switches to fit keep", () => {
    const { doc, img } = fittedClipDoc("fill");

    const moved = run(doc, moveCommands(doc, [img.id], 4, -2));
    const movedImg = node<ImageNode>(moved, img.id);
    expect(movedImg.fit).toBe("keep");
    expectBox(bounds(moved, img.id), 54, 23, 20, 20);

    const resized = run(doc, resizeCommands(doc, [img.id], "se", { x: 70, y: 45 }, { x: 80, y: 55 }));
    const resizedImg = node<ImageNode>(resized, img.id);
    expect(resizedImg.fit).toBe("keep");
    expectBox(bounds(resized, img.id), 50, 25, 30, 30);

    const sized = run(doc, resizeToSizeCommands(doc, [img.id], { width: 40 }, { anchor: "center", keepRatio: true }));
    const sizedImg = node<ImageNode>(sized, img.id);
    expect(sizedImg.fit).toBe("keep");
    expectBox(bounds(sized, img.id), 40, 15, 40, 40);

    const rotated = run(doc, rotateCommands(doc, [img.id], { x: 60, y: 35 }, 90));
    const rotatedImg = node<ImageNode>(rotated, img.id);
    expect(rotatedImg.fit).toBe("keep");
    expect(rotatedImg.transform.rotation).toBeCloseTo(90, 9);
    expectBox(bounds(rotated, img.id), 50, 25, 20, 20);
  });
});
