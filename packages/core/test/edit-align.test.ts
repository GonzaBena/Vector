import { describe, it, expect } from "vitest";
import { createDocument, createGroup, createRect } from "../src/model/factory";
import type { RectNode, SceneNode, VectorDocument } from "../src/model/types";
import { applyCommand } from "../src/commands/apply";
import type { Command } from "../src/commands/types";
import { nodeBounds } from "../src/geometry/bounds";
import { alignCommands, distributeCommands } from "../src/edit/align";

const tr = (o: Partial<{ x: number; y: number; rotation: number }>) => ({ x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1, ...o });
const rect = (x: number, y: number, width: number, height: number, extra: Partial<RectNode> = {}) =>
  createRect({ width, height, transform: tr({ x, y }), ...extra });

function docWith(...nodes: SceneNode[]): VectorDocument {
  const doc = createDocument({ width: 200, height: 100 });
  doc.layers[0]!.children = nodes;
  return doc;
}
const run = (doc: VectorDocument, commands: Command[]) => applyCommand(doc, { type: "batch", commands }).doc;
const box = (doc: VectorDocument, id: string) => nodeBounds(doc, id)!;

describe("alignCommands", () => {
  const a = rect(10, 10, 20, 10);
  const b = rect(50, 30, 40, 20);
  const c = rect(100, 5, 10, 10);
  const ids = [a.id, b.id, c.id];

  it("left, hcenter and right line the boxes up on the selection's edges", () => {
    const doc = docWith(a, b, c);
    const left = run(doc, alignCommands(doc, ids, "left", "selection"));
    for (const id of ids) expect(box(left, id).x).toBeCloseTo(10, 9);
    const right = run(doc, alignCommands(doc, ids, "right", "selection"));
    for (const id of ids) expect(box(right, id).x + box(right, id).width).toBeCloseTo(110, 9);
    const mid = run(doc, alignCommands(doc, ids, "hcenter", "selection"));
    for (const id of ids) expect(box(mid, id).x + box(mid, id).width / 2).toBeCloseTo(60, 9);
  });

  it("top, vcenter and bottom do the same on the vertical axis", () => {
    const doc = docWith(a, b, c);
    const top = run(doc, alignCommands(doc, ids, "top", "selection"));
    for (const id of ids) expect(box(top, id).y).toBeCloseTo(5, 9);
    const bottom = run(doc, alignCommands(doc, ids, "bottom", "selection"));
    for (const id of ids) expect(box(bottom, id).y + box(bottom, id).height).toBeCloseTo(50, 9);
    const mid = run(doc, alignCommands(doc, ids, "vcenter", "selection"));
    for (const id of ids) expect(box(mid, id).y + box(mid, id).height / 2).toBeCloseTo(27.5, 9);
  });

  it("to the page aligns even a single object, to the page's edges and center", () => {
    const doc = docWith(a);
    expect(box(run(doc, alignCommands(doc, [a.id], "right", "page")), a.id).x).toBeCloseTo(180, 9);
    expect(box(run(doc, alignCommands(doc, [a.id], "hcenter", "page")), a.id).x).toBeCloseTo(90, 9);
    expect(box(run(doc, alignCommands(doc, [a.id], "bottom", "page")), a.id).y).toBeCloseTo(90, 9);
  });

  it("one object against the selection has nothing to align to", () => {
    const doc = docWith(a, b);
    expect(alignCommands(doc, [a.id], "left", "selection")).toEqual([]);
  });

  it("a group moves as one piece, and its children are not moved on their own", () => {
    const inner = rect(0, 0, 10, 10);
    const g = createGroup([inner], { transform: tr({ x: 70, y: 40 }) });
    const doc = docWith(a, g);
    const out = run(doc, alignCommands(doc, [a.id, g.id, inner.id], "left", "selection"));
    expect(box(out, g.id).x).toBeCloseTo(10, 9);
    expect(box(out, inner.id).x).toBeCloseTo(10, 9);
  });

  it("moves in page space even inside a rotated group", () => {
    const inner = rect(0, 0, 10, 10);
    const g = createGroup([inner], { transform: tr({ x: 80, y: 0, rotation: 90 }) });
    const doc = docWith(a, g);
    const out = run(doc, alignCommands(doc, [a.id, inner.id], "left", "selection"));
    expect(box(out, inner.id).x).toBeCloseTo(box(out, a.id).x, 9);
    expect(box(out, inner.id).y).toBeCloseTo(box(doc, inner.id).y, 9);
  });

  it("leaves locked and hidden objects where they are", () => {
    const locked = rect(60, 60, 10, 10, { locked: true });
    const hidden = rect(70, 70, 10, 10, { visible: false });
    const doc = docWith(a, b, locked, hidden);
    const out = run(doc, alignCommands(doc, [a.id, b.id, locked.id, hidden.id], "left", "selection"));
    expect(box(out, locked.id).x).toBe(60);
    expect(box(out, hidden.id).x).toBe(70);
    expect(box(out, b.id).x).toBeCloseTo(10, 9);
  });

  it("ignores ids that no longer exist", () => {
    const doc = docWith(a, b);
    expect(() => alignCommands(doc, [a.id, b.id, "gone"], "left", "selection")).not.toThrow();
  });
});

describe("distributeCommands", () => {
  it("hspace leaves equal gaps and keeps the outer objects", () => {
    const a = rect(0, 0, 10, 10);
    const b = rect(15, 20, 30, 10);
    const c = rect(100, 0, 20, 10);
    const doc = docWith(a, b, c);
    const out = run(doc, distributeCommands(doc, [c.id, a.id, b.id], "hspace"));
    expect(box(out, a.id).x).toBe(0);
    expect(box(out, c.id).x).toBe(100);
    const gap1 = box(out, b.id).x - (box(out, a.id).x + box(out, a.id).width);
    const gap2 = box(out, c.id).x - (box(out, b.id).x + box(out, b.id).width);
    expect(gap1).toBeCloseTo(gap2, 9);
    expect(gap1).toBeCloseTo(30, 9);
  });

  it("vspace works on the vertical axis", () => {
    const a = rect(0, 0, 10, 10);
    const b = rect(0, 15, 10, 20);
    const c = rect(0, 70, 10, 10);
    const doc = docWith(a, b, c);
    const out = run(doc, distributeCommands(doc, [a.id, b.id, c.id], "vspace"));
    expect(box(out, b.id).y).toBeCloseTo(30, 9);
  });

  it("needs three objects when distributing to selection", () => {
    const a = rect(0, 0, 10, 10);
    const b = rect(50, 0, 10, 10);
    const doc = docWith(a, b);
    expect(distributeCommands(doc, [a.id, b.id], "hspace")).toEqual([]);
  });

  it("distributes evenly across the page with equal margins for 1, 2 or more objects", () => {
    const a = rect(0, 0, 20, 10);
    const b = rect(30, 0, 20, 10);
    const c = rect(70, 0, 20, 10);
    const doc = docWith(a, b, c); // page is 200x100

    const single = run(doc, distributeCommands(doc, [a.id], "hspace", "page"));
    expect(box(single, a.id).x).toBeCloseTo(90, 9);

    const pair = run(doc, distributeCommands(doc, [a.id, b.id], "hspace", "page"));
    expect(box(pair, a.id).x).toBeCloseTo(160 / 3, 9);
    expect(box(pair, b.id).x).toBeCloseTo(160 / 3 + 20 + 160 / 3, 9);

    const triple = run(doc, distributeCommands(doc, [c.id, a.id, b.id], "hspace", "page"));
    expect(box(triple, a.id).x).toBeCloseTo(35, 9);
    expect(box(triple, b.id).x).toBeCloseTo(90, 9);
    expect(box(triple, c.id).x).toBeCloseTo(145, 9);

    const vertical = run(doc, distributeCommands(doc, [a.id, b.id], "vspace", "page"));
    expect(box(vertical, a.id).y).toBeCloseTo(80 / 3, 9);
    expect(box(vertical, b.id).y).toBeCloseTo(80 / 3 + 10 + 80 / 3, 9);
  });

  it("does not move locked objects, and counts only the ones it can move", () => {
    const a = rect(0, 0, 10, 10);
    const b = rect(15, 0, 10, 10);
    const c = rect(100, 0, 10, 10);
    const locked = rect(40, 0, 10, 10, { locked: true });
    const doc = docWith(a, b, c, locked);
    const out = run(doc, distributeCommands(doc, [a.id, b.id, c.id, locked.id], "hspace"));
    expect(box(out, locked.id).x).toBe(40);
    expect(box(out, b.id).x).toBeCloseTo(50, 9);
  });
});
