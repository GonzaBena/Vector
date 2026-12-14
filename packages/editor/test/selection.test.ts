import { describe, expect, it, vi } from "vitest";
import { createDocument, createLayer, createRect, type VectorDocument } from "@vector/core";
import { Selection } from "../src/edit/selection";

function twoLayers() {
  const doc = createDocument();
  const a = createRect({ name: "a" });
  const b = createRect({ name: "b" });
  const c = createRect({ name: "c" });
  doc.layers[0]!.children = [a, b];
  const top = createLayer("Arriba");
  top.children = [c];
  doc.layers.push(top);
  return { doc, a, b, c, bottom: doc.layers[0]!, top };
}

const without = (doc: VectorDocument, id: string): VectorDocument => ({
  ...doc,
  layers: doc.layers.map((l) => ({ ...l, children: l.children.filter((n) => n.id !== id) })),
});

describe("Selection.prune", () => {
  it("drops an id that was deleted, keeping the rest and their order", () => {
    const { doc, a, b, c } = twoLayers();
    const s = new Selection();
    s.set([c.id, a.id, b.id]);
    const fn = vi.fn();
    s.onChange(fn);
    s.prune(without(doc, a.id));
    expect(s.ids).toEqual([c.id, b.id]);
    expect(fn).toHaveBeenCalledTimes(1);
    s.prune(without(doc, a.id)); // nothing left to drop: no news
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("drops ids that got locked (or in a locked layer); hidden ones stay", () => {
    const { doc, a, b, c, top } = twoLayers();
    const s = new Selection();
    s.set([a.id, b.id, c.id]);
    a.locked = true;
    b.visible = false;
    top.visible = false;
    s.prune(doc);
    expect(s.ids).toEqual([b.id, c.id]);
    top.locked = true;
    s.prune(doc);
    expect(s.ids).toEqual([b.id]);
  });
});

describe("Selection.activeLayer", () => {
  it("is the layer of the last selected object; else the one chosen; else the top layer", () => {
    const { doc, a, c, bottom, top } = twoLayers();
    const s = new Selection();
    expect(s.activeLayer(doc)).toBe(top.id);
    s.chooseLayer(bottom.id);
    expect(s.activeLayer(doc)).toBe(bottom.id);
    s.set([a.id, c.id]);
    expect(s.activeLayer(doc)).toBe(top.id);
    s.set([c.id, a.id]);
    expect(s.activeLayer(doc)).toBe(bottom.id);
  });
});
