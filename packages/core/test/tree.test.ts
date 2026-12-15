import { describe, it, expect } from "vitest";
import { createDocument, createGroup, createLayer, createRect } from "../src/model/factory";
import { findContainer, findNode, insertNodeIn, removeNodeIn, updateNodeIn, walkNodes, walkVisibleNodes } from "../src/model/tree";
import type { SceneNode, VectorDocument } from "../src/model/types";

function deepFreeze<T>(o: T): T {
  if (o && typeof o === "object" && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o as object)) deepFreeze(v);
  }
  return o;
}

function setup() {
  const a = createRect();
  const b = createRect();
  const c = createRect();
  const inner = createRect();
  const group = createGroup([a, inner, b]);
  const doc = createDocument();
  doc.layers[0]!.children.push(group, c);
  const layer2 = createLayer("Capa 2");
  const d = createRect();
  layer2.children.push(d);
  doc.layers.push(layer2);
  return { doc, a, b, c, d, inner, group };
}

describe("tree", () => {
  it("findNode finds nested node with index and parent", () => {
    const { doc, inner, group } = setup();
    const f = findNode(doc, inner.id)!;
    expect(f.node).toBe(inner);
    expect(f.parent).toBe(group);
    expect(f.index).toBe(1);
    expect(findNode(doc, "nope")).toBeNull();
    expect(findNode(doc, doc.layers[0]!.id)).toBeNull();
  });
  it("findContainer returns layer or group", () => {
    const { doc, group } = setup();
    expect(findContainer(doc, doc.layers[1]!.id)).toBe(doc.layers[1]);
    expect(findContainer(doc, group.id)).toBe(group);
    expect(findContainer(doc, "nope")).toBeNull();
  });
  it("walkNodes is pre-order", () => {
    const { doc, a, b, c, d, inner, group } = setup();
    const seen: string[] = [];
    walkNodes(doc, (n) => seen.push(n.id));
    expect(seen).toEqual([group, a, inner, b, c, d].map((n) => n.id));
  });
  it("insertNodeIn at 0 and clamped 99", () => {
    const { doc, group, a, inner, b } = setup();
    const n0 = createRect();
    const n99 = createRect();
    const r1 = insertNodeIn(doc, group.id, 0, n0);
    const r2 = insertNodeIn(r1, group.id, 99, n99);
    const g = findContainer(r2, group.id)!.children;
    expect(g.map((n) => n.id)).toEqual([n0, a, inner, b, n99].map((n) => n.id));
    expect(findContainer(insertNodeIn(doc, group.id, -5, n0), group.id)!.children[0]).toBe(n0);
    const l = insertNodeIn(doc, doc.layers[1]!.id, 99, n99);
    expect(l.layers[1]!.children.at(-1)).toBe(n99);
  });
  it("removeNodeIn removes", () => {
    const { doc, inner } = setup();
    const r = removeNodeIn(doc, inner.id);
    expect(findNode(r, inner.id)).toBeNull();
    expect(findNode(doc, inner.id)).not.toBeNull();
  });
  it("updateNodeIn replaces node", () => {
    const { doc, inner } = setup();
    const r = updateNodeIn(doc, inner.id, (n) => ({ ...n, opacity: 0.5 }));
    expect(findNode(r, inner.id)!.node.opacity).toBe(0.5);
    expect(inner.opacity).toBe(1);
  });
  it("errors", () => {
    const { doc, a } = setup();
    expect(() => updateNodeIn(doc, "nope", (n) => n)).toThrow("NODE_NOT_FOUND");
    expect(() => removeNodeIn(doc, "nope")).toThrow("NODE_NOT_FOUND");
    expect(() => insertNodeIn(doc, "nope", 0, createRect())).toThrow("NODE_NOT_FOUND");
    expect(() => insertNodeIn(doc, a.id, 0, createRect())).toThrow("INVALID_PARENT");
  });
  it("preserves identity of untouched siblings", () => {
    const { doc, a, b, c, inner, group } = setup();
    const r = updateNodeIn(doc, inner.id, (n) => ({ ...n, opacity: 0.3 }));
    const g = findContainer(r, group.id)!;
    expect(g).not.toBe(group);
    expect(g.children[0]).toBe(a);
    expect(g.children[2]).toBe(b);
    expect(r.layers[0]!.children[1]).toBe(c);
    expect(r.layers[1]).toBe(doc.layers[1]);
    expect(r).not.toBe(doc);
    const r2 = removeNodeIn(doc, c.id);
    expect(r2.layers[0]!.children[0]).toBe(group);
    expect(r2.layers[1]).toBe(doc.layers[1]);
  });
  it("never mutates a deeply frozen input", () => {
    const { doc, inner, group, c } = setup();
    const snapshot = JSON.parse(JSON.stringify(doc)) as VectorDocument; // no structuredClone in the lib typings
    deepFreeze(doc);
    const extra: SceneNode = createRect();
    const run = (d: VectorDocument) => {
      findNode(d, inner.id);
      findContainer(d, group.id);
      walkNodes(d, () => {});
      updateNodeIn(d, inner.id, (n) => ({ ...n, visible: false }));
      insertNodeIn(d, group.id, 1, extra);
      insertNodeIn(d, d.layers[0]!.id, 0, extra);
      removeNodeIn(d, inner.id);
      removeNodeIn(d, c.id);
    };
    expect(() => run(doc)).not.toThrow();
    expect(doc).toEqual(snapshot);
  });
  it("walkVisibleNodes skips hidden layers, hidden nodes, and optionally clip masks", () => {
    const mask = createRect();
    const img = createRect();
    const hidden = createRect({ visible: false });
    const clipGroup = createGroup([mask, img], { clip: true });
    const doc = createDocument();
    doc.layers[0]!.children = [clipGroup, hidden];
    const hiddenLayer = createLayer("Oculta");
    hiddenLayer.visible = false;
    hiddenLayer.children = [createRect()];
    doc.layers.push(hiddenLayer);

    const allVis: string[] = [];
    walkVisibleNodes(doc, (n) => allVis.push(n.id));
    expect(allVis).toEqual([clipGroup.id, mask.id, img.id]);

    const noMasks: string[] = [];
    walkVisibleNodes(doc, (n) => noMasks.push(n.id), { skipClipMasks: true });
    expect(noMasks).toEqual([clipGroup.id, img.id]);
  });
});
