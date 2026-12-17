import { describe, it, expect } from "vitest";
import { createDocument, createEllipse, createGroup, createImage, createReference, createRect, createText } from "../src/model/factory";
import type { SceneNode, VectorDocument } from "../src/model/types";
import { hitTest, isEditable, isSelectable, nodesInBox } from "../src/edit/hit";

const tr = (o: Partial<{ x: number; y: number; rotation: number }>) => ({ x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1, ...o });
const stroke = { color: { mode: "rgb", r: 0, g: 0, b: 0 }, width: 1, cap: "butt", join: "miter", dash: [] } as never;

function docWith(...nodes: SceneNode[]): VectorDocument {
  const doc = createDocument();
  doc.layers[0]!.children = nodes;
  return doc;
}
const filled = (p = {}) => createRect({ style: { fill: { mode: "rgb", r: 1, g: 2, b: 3 } as never, stroke: null }, ...p });

describe("hitTest", () => {
  it("fill hits inside only", () => {
    const r = filled();
    const doc = docWith(r);
    expect(hitTest(doc, { x: 5, y: 5 }, 0)).toBe(r.id);
    expect(hitTest(doc, { x: 12, y: 5 }, 1)).toBeNull();
  });
  it("unfilled rect hits by stroke distance", () => {
    const r = createRect({ style: { fill: null, stroke } });
    const doc = docWith(r);
    expect(hitTest(doc, { x: 5, y: 5 }, 0)).toBeNull();
    expect(hitTest(doc, { x: 10.4, y: 5 }, 0)).toBe(r.id);
    expect(hitTest(doc, { x: 11, y: 5 }, 0)).toBeNull();
  });
  it("later sibling wins", () => {
    const a = filled();
    const b = filled();
    expect(hitTest(docWith(a, b), { x: 5, y: 5 }, 0)).toBe(b.id);
  });
  it("rotated rect", () => {
    const r = filled({ transform: tr({ rotation: 45 }) });
    const doc = docWith(r);
    expect(hitTest(doc, { x: 0, y: 7 }, 0)).toBe(r.id);
    expect(hitTest(doc, { x: 7, y: 1 }, 0)).toBeNull();
  });
  it("child of a group returns the group", () => {
    const r = filled();
    const g = createGroup([r], { transform: tr({ x: 20 }) });
    expect(hitTest(docWith(g), { x: 25, y: 5 }, 0)).toBe(g.id);
    expect(hitTest(docWith(g), { x: 5, y: 5 }, 0)).toBeNull();
  });
  it("hidden child in a group is skipped", () => {
    const g = createGroup([filled({ visible: false })]);
    expect(hitTest(docWith(g), { x: 5, y: 5 }, 0)).toBeNull();
  });
  it("clip group only inside the mask", () => {
    const mask = filled({ width: 5, height: 5 });
    const content = filled({ width: 20, height: 20 });
    const g = createGroup([mask, content], { clip: true });
    const doc = docWith(g);
    expect(hitTest(doc, { x: 2, y: 2 }, 0)).toBe(g.id);
    expect(hitTest(doc, { x: 10, y: 10 }, 0)).toBeNull();
  });
  it("ellipse follows the curve", () => {
    const e = createEllipse({ style: { fill: { mode: "rgb", r: 1, g: 2, b: 3 } as never, stroke: null } });
    const doc = docWith(e);
    expect(hitTest(doc, { x: 5, y: 5 }, 0)).toBe(e.id);
    expect(hitTest(doc, { x: 0.5, y: 0.5 }, 0)).toBeNull();
  });
  it("text hits by its box", () => {
    const t = { ...filled(), type: "text" } as unknown as SceneNode;
    const doc = docWith(t);
    const measure = () => ({ x: 0, y: 0, width: 30, height: 4 });
    expect(hitTest(doc, { x: 20, y: 2 }, 0, measure)).toBe(t.id);
    expect(hitTest(doc, { x: 20, y: 6 }, 0, measure)).toBeNull();
  });
  it("box text hits only inside its clipped container frame", () => {
    const t = createText({ mode: "box", width: 20, height: 10, overflow: "visible" });
    const doc = docWith(t);
    const measure = () => ({ x: 0, y: 0, width: 5, height: 25 });
    // Empty area inside the declared 20x10 frame hits
    expect(hitTest(doc, { x: 15, y: 8 }, 0, measure)).toBe(t.id);
    // Clipped overflowing area below the frame does NOT hit
    expect(hitTest(doc, { x: 2, y: 20 }, 0, measure)).toBeNull();
    // Outside both
    expect(hitTest(doc, { x: 25, y: 5 }, 0, measure)).toBeNull();
  });
});

describe("selectability", () => {
  it("locked layer, locked/hidden node, locked reference", () => {
    const lockedNode = filled({ locked: true });
    const hidden = filled({ visible: false });
    const ref = createReference("a", { locked: true });
    const inLocked = filled();
    const doc = docWith(lockedNode, hidden, ref);
    const layer2 = { ...doc.layers[0]!, id: "L2", locked: true, children: [inLocked] };
    doc.layers.push(layer2);
    for (const id of [lockedNode.id, hidden.id, ref.id, inLocked.id]) {
      expect(isSelectable(doc, id)).toBe(false);
    }
    expect(hitTest(doc, { x: 5, y: 5 }, 0)).toBeNull();
    expect(nodesInBox(doc, { x: -1, y: -1, width: 50, height: 50 })).toEqual([]);
  });
  it("ordinary node is selectable; group ancestor locked is not", () => {
    const r = filled();
    const g = createGroup([r], { locked: true });
    const ok = filled();
    const doc = docWith(g, ok);
    expect(isSelectable(doc, ok.id)).toBe(true);
    expect(isSelectable(doc, r.id)).toBe(false);
  });
});

describe("isEditable", () => {
  it("true for hidden nodes (self, group ancestor, layer); false for locked ones (self, ancestor, layer)", () => {
    const hidden = filled({ visible: false });
    const inHiddenGroup = filled();
    const hiddenGroup = createGroup([inHiddenGroup], { visible: false });
    const locked = filled({ locked: true });
    const inLockedGroup = filled();
    const lockedGroup = createGroup([inLockedGroup], { locked: true });
    const doc = docWith(hidden, hiddenGroup, locked, lockedGroup);
    const inHiddenLayer = filled();
    const inLockedLayer = filled();
    doc.layers.push({ ...doc.layers[0]!, id: "H", visible: false, children: [inHiddenLayer] });
    doc.layers.push({ ...doc.layers[0]!, id: "K", locked: true, children: [inLockedLayer] });
    for (const id of [hidden.id, inHiddenGroup.id, hiddenGroup.id, inHiddenLayer.id]) expect(isEditable(doc, id)).toBe(true);
    for (const id of [locked.id, inLockedGroup.id, lockedGroup.id, inLockedLayer.id, "nope"]) expect(isEditable(doc, id)).toBe(false);
    // canvas picking still skips the hidden ones
    for (const id of [hidden.id, inHiddenGroup.id, inHiddenLayer.id]) expect(isSelectable(doc, id)).toBe(false);
  });
});

describe("nodesInBox", () => {
  it("only fully contained, in document order", () => {
    const a = filled();
    const b = filled({ transform: tr({ x: 12 }) });
    const c = filled({ transform: tr({ x: 30 }) });
    const doc = docWith(a, b, c);
    expect(nodesInBox(doc, { x: -1, y: -1, width: 18, height: 12 })).toEqual([a.id]);
    expect(nodesInBox(doc, { x: -1, y: -1, width: 42, height: 12 })).toEqual([a.id, b.id, c.id]);
  });
});

describe("hitTest and nodesInBox with scope", () => {
  const setup = () => {
    const a = filled({ width: 10, height: 10 });
    const b = filled({ width: 10, height: 10, transform: tr({ x: 20 }) });
    const g = createGroup([a, b], { transform: tr({ x: 100, y: 50 }) });
    const other = filled({ width: 10, height: 10, transform: tr({ x: 0, y: 0 }) });
    return { a, b, g, other, doc: docWith(other, g) };
  };
  it("returns the direct child of the scope group", () => {
    const { b, g, doc } = setup();
    expect(hitTest(doc, { x: 125, y: 55 }, 0)).toBe(g.id);
    expect(hitTest(doc, { x: 125, y: 55 }, 0, undefined, { scope: g.id })).toBe(b.id);
  });
  it("ignores what lies outside the group", () => {
    const { g, doc } = setup();
    expect(hitTest(doc, { x: 5, y: 5 }, 0, undefined, { scope: g.id })).toBeNull();
  });
  it("yields nothing for a locked or hidden scope group", () => {
    const { g, doc } = setup();
    g.locked = true;
    expect(hitTest(doc, { x: 125, y: 55 }, 0, undefined, { scope: g.id })).toBeNull();
    g.locked = false;
    g.visible = false;
    expect(hitTest(doc, { x: 125, y: 55 }, 0, undefined, { scope: g.id })).toBeNull();
  });
  it("nodesInBox lists the group's children only", () => {
    const { a, b, g, doc } = setup();
    const all = { x: -1000, y: -1000, width: 3000, height: 3000 };
    expect(nodesInBox(doc, all, undefined, { scope: g.id })).toEqual([a.id, b.id]);
    g.visible = false;
    expect(nodesInBox(doc, all, undefined, { scope: g.id })).toEqual([]);
  });
});

describe("hitTest with scope on a clipping group", () => {
  const setup = () => {
    const mask = filled({ width: 20, height: 10 });
    const img = { ...createRect({ width: 100, height: 100, style: { fill: { mode: "rgb", r: 9, g: 9, b: 9 } as never, stroke: null } }), id: "img" };
    const g = createGroup([mask, img], { clip: true });
    return { mask, img, g, doc: docWith(g) };
  };
  it("returns the topmost child in the middle of the mask", () => {
    const { img, g, doc } = setup();
    expect(hitTest(doc, { x: 10, y: 5 }, 1, undefined, { scope: g.id })).toBe(img.id);
  });
  it("returns the mask on its outline, inside or outside", () => {
    const { mask, g, doc } = setup();
    expect(hitTest(doc, { x: 19.5, y: 5 }, 1, undefined, { scope: g.id })).toBe(mask.id);
    expect(hitTest(doc, { x: 20.5, y: 5 }, 1, undefined, { scope: g.id })).toBe(mask.id);
  });
  it("returns null outside the mask where the image is clipped", () => {
    const { g, doc } = setup();
    expect(hitTest(doc, { x: 50, y: 50 }, 1, undefined, { scope: g.id })).toBeNull();
  });
  it("returns the mask when no child covers the point", () => {
    const { mask, img, g, doc } = setup();
    img.transform = tr({ x: 500 });
    expect(hitTest(doc, { x: 10, y: 5 }, 1, undefined, { scope: g.id })).toBe(mask.id);
  });
  it("a locked mask still clips and is never returned", () => {
    const { mask, img, g, doc } = setup();
    mask.locked = true;
    expect(hitTest(doc, { x: 50, y: 50 }, 1, undefined, { scope: g.id })).toBeNull();
    expect(hitTest(doc, { x: 10, y: 5 }, 1, undefined, { scope: g.id })).toBe(img.id);
    expect(hitTest(doc, { x: 19.5, y: 5 }, 1, undefined, { scope: g.id })).not.toBe(mask.id);
    img.transform = tr({ x: 500 });
    expect(hitTest(doc, { x: 10, y: 5 }, 1, undefined, { scope: g.id })).toBeNull();
  });
  it("hits a clip group on its mask outline even when content does not cover that edge", () => {
    const mask = filled({ width: 20, height: 10 });
    const img = createImage("a1", { width: 4, height: 4, transform: tr({ x: 0, y: 0 }), fit: "keep" });
    const g = createGroup([mask, img], { clip: true });
    const doc = docWith(g);
    // Right edge of mask (x=20) has no image behind it, yet clicking the mask outline selects the clip group.
    expect(hitTest(doc, { x: 20, y: 5 }, 1)).toBe(g.id);
    // Far outside the mask still misses.
    expect(hitTest(doc, { x: 30, y: 5 }, 1)).toBeNull();
  });
  it("uses fitted geometry for hitTest when a clipped image has fit fill or fit", () => {
    const mask = filled({ width: 20, height: 10, transform: tr({ x: 50, y: 50 }) });
    // Stored raw position is far away at (0, 0), 5x5, yet fit: "fill" visually covers the entire mask (50..70, 50..60).
    const img = createImage("a1", { width: 5, height: 5, transform: tr({ x: 0, y: 0 }), fit: "fill" });
    const g = createGroup([mask, img], { clip: true });
    const doc = docWith(g);
    doc.assets = { a1: { id: "a1", kind: "image", mime: "image/png", path: "a.png", name: "a.png", width: 200, height: 100 } };
    expect(hitTest(doc, { x: 60, y: 55 }, 1)).toBe(g.id);
    expect(hitTest(doc, { x: 60, y: 55 }, 1, undefined, { scope: g.id })).toBe(img.id);
    expect(hitTest(doc, { x: 70, y: 55 }, 1, undefined, { scope: g.id })).toBe(mask.id);
  });
});
