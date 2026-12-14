import { describe, it, expect } from "vitest";
import { createDocument, createEllipse, createGroup, createReference, createRect } from "../src/model/factory";
import type { SceneNode, VectorDocument } from "../src/model/types";
import { hitTest, isSelectable, nodesInBox } from "../src/edit/hit";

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
