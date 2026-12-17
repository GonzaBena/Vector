import { describe, it, expect } from "vitest";
import { createDocument, createGroup, createLayer, createRect } from "../src/model/factory";
import type { GroupNode, SceneNode, VectorDocument } from "../src/model/types";
import { applyCommand } from "../src/commands/apply";
import type { Command } from "../src/commands/types";
import { findNode } from "../src/model/tree";
import { nodeBounds } from "../src/geometry/bounds";
import { cloneWithNewIds, deleteCommands, duplicateCommands, orderCommands, reparentCommands } from "../src/edit/structure";

const tr = (o: Partial<{ x: number; y: number; rotation: number }>) => ({ x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1, ...o });

function docWith(...nodes: SceneNode[]): VectorDocument {
  const doc = createDocument();
  doc.layers[0]!.children = nodes;
  return doc;
}
const run = (doc: VectorDocument, commands: Command[]) => applyCommand(doc, { type: "batch", commands }).doc;
const ids = (doc: VectorDocument) => doc.layers[0]!.children.map((n) => n.id);

function allIds(n: SceneNode): string[] {
  return n.type === "group" ? [n.id, ...n.children.flatMap(allIds)] : [n.id];
}

describe("cloneWithNewIds", () => {
  it("gives new ids at every depth and keeps the rest", () => {
    const g = createGroup([createRect(), createGroup([createRect()])]);
    const c = cloneWithNewIds(g);
    const before = allIds(g);
    const after = allIds(c);
    expect(after).toHaveLength(before.length);
    for (const id of after) expect(before).not.toContain(id);
    expect(new Set(after).size).toBe(after.length);
    expect({ ...c, id: g.id, children: [] }).toEqual({ ...g, children: [] });
  });
});

describe("duplicateCommands", () => {
  it("duplicates a group above the original, +5/+5 mm, with fresh ids", () => {
    const g = createGroup([createRect(), createRect({ transform: tr({ x: 20 }) })], { transform: tr({ x: 10, y: 10 }) });
    const other = createRect();
    const doc = docWith(g, other);
    const { commands, newIds } = duplicateCommands(doc, [g.id]);
    const out = run(doc, commands); // would throw DUPLICATE_ID / INVALID_VALUE
    expect(newIds).toHaveLength(1);
    expect(ids(out)).toEqual([g.id, newIds[0], other.id]);
    const copy = findNode(out, newIds[0]!)!.node as GroupNode;
    for (const id of allIds(copy)) expect(allIds(g)).not.toContain(id);
    const a = nodeBounds(doc, g.id)!;
    const b = nodeBounds(out, copy.id)!;
    expect(b.x).toBeCloseTo(a.x + 5, 9);
    expect(b.y).toBeCloseTo(a.y + 5, 9);
  });
  it("offset is in page space inside a rotated group", () => {
    const r = createRect();
    const g = createGroup([r], { transform: tr({ rotation: 90 }) });
    const doc = docWith(g);
    const { commands, newIds } = duplicateCommands(doc, [r.id]);
    const out = run(doc, commands);
    const a = nodeBounds(doc, r.id)!;
    const b = nodeBounds(out, newIds[0]!)!;
    expect(b.x).toBeCloseTo(a.x + 5, 9);
    expect(b.y).toBeCloseTo(a.y + 5, 9);
    expect((findNode(out, g.id)!.node as GroupNode).children.map((c) => c.id)).toEqual([r.id, newIds[0]]);
  });
  it("several siblings each land above their original", () => {
    const a = createRect();
    const b = createRect();
    const c = createRect();
    const doc = docWith(a, b, c);
    const { commands, newIds } = duplicateCommands(doc, [a.id, c.id]);
    expect(ids(run(doc, commands))).toEqual([a.id, newIds[0], b.id, c.id, newIds[1]]);
  });
});

describe("deleteCommands", () => {
  it("skips locked nodes", () => {
    const locked = createRect({ locked: true });
    const free = createRect();
    const doc = docWith(locked, free);
    const cmds = deleteCommands(doc, [locked.id, free.id]);
    expect(cmds).toEqual([{ type: "deleteNode", id: free.id }]);
    expect(ids(run(doc, cmds))).toEqual([locked.id]);
  });
  it("deletes a hidden node", () => {
    const hidden = createRect({ visible: false });
    const doc = docWith(hidden);
    expect(deleteCommands(doc, [hidden.id])).toEqual([{ type: "deleteNode", id: hidden.id }]);
  });
});

describe("orderCommands", () => {
  const three = () => {
    const [a, b, c] = [createRect(), createRect(), createRect()];
    return { a, b, c, doc: docWith(a, b, c) };
  };
  it("front moves to the end", () => {
    const { a, b, c, doc } = three();
    expect(ids(run(doc, orderCommands(doc, [a.id], "front")))).toEqual([b.id, c.id, a.id]);
  });
  it("forward of the last does nothing", () => {
    const { c, doc } = three();
    expect(orderCommands(doc, [c.id], "forward")).toEqual([]);
  });
  it("forward / backward / back", () => {
    const { a, b, c, doc } = three();
    expect(ids(run(doc, orderCommands(doc, [a.id], "forward")))).toEqual([b.id, a.id, c.id]);
    expect(ids(run(doc, orderCommands(doc, [c.id], "backward")))).toEqual([a.id, c.id, b.id]);
    expect(ids(run(doc, orderCommands(doc, [c.id], "back")))).toEqual([c.id, a.id, b.id]);
    expect(orderCommands(doc, [a.id], "back")).toEqual([]);
  });
  it("a selected block moves together", () => {
    const { a, b, c, doc } = three();
    expect(ids(run(doc, orderCommands(doc, [a.id, b.id], "forward")))).toEqual([c.id, a.id, b.id]);
    expect(ids(run(doc, orderCommands(doc, [b.id, c.id], "back")))).toEqual([b.id, c.id, a.id]);
  });
});

describe("clipping masks and nodeInPage", () => {
  it("clipCommands makes the topmost sibling the mask, keeps image size by default, and fits when fit is fill", async () => {
    const { createImage } = await import("../src/model/factory");
    const { resolveDocument } = await import("../src/variables/resolve");
    const { clipCommands } = await import("../src/edit/structure");
    const img = createImage("a1", { width: 12, height: 8, transform: tr({ x: 3, y: 4 }) });
    const mask = createRect({ width: 20, height: 10 });
    const doc = docWith(img, mask);
    doc.assets = { a1: { width: 100, height: 100 } } as never;
    const { command, groupId } = clipCommands(doc, [img.id, mask.id]);
    const next = applyCommand(doc, command).doc;
    const g = findNode(next, groupId)!.node as GroupNode;
    expect(g.clip).toBe(true);
    expect(g.children.map((c) => c.id)).toEqual([mask.id, img.id]);
    // Default fit is "keep": image preserves its own size and position inside the mask.
    const rKeep = resolveDocument(next).doc;
    const riKeep = (findNode(rKeep, groupId)!.node as GroupNode).children[1] as { width: number; height: number; transform: { x: number; y: number } };
    expect(riKeep.width).toBeCloseTo(12);
    expect(riKeep.height).toBeCloseTo(8);
    expect(riKeep.transform.x).toBeCloseTo(3);
    expect(riKeep.transform.y).toBeCloseTo(4);
    // Explicit fit: "fill" scales the image to cover the mask.
    const filled = applyCommand(next, { type: "updateNode", id: img.id, patch: { fit: "fill" } }).doc;
    const rFill = resolveDocument(filled).doc;
    const riFill = (findNode(rFill, groupId)!.node as GroupNode).children[1] as { width: number; height: number };
    expect(riFill.width).toBeCloseTo(20);
    expect(riFill.height).toBeCloseTo(20);
  });
  it("clipCommands rejects non-siblings and single ids", async () => {
    const { clipCommands } = await import("../src/edit/structure");
    const a = createRect();
    const b = createRect();
    const doc = docWith(a, createGroup([b]));
    expect(() => clipCommands(doc, [a.id, b.id])).toThrow(/share a parent/);
    expect(() => clipCommands(doc, [a.id])).toThrow();
  });
  it("releaseClipCommands ungroups a clip group only", async () => {
    const { clipCommands, releaseClipCommands } = await import("../src/edit/structure");
    const a = createRect();
    const b = createRect();
    const doc = docWith(a, b);
    const { command, groupId } = clipCommands(doc, [a.id, b.id]);
    const clipped = applyCommand(doc, command).doc;
    const released = applyCommand(clipped, releaseClipCommands(clipped, groupId)).doc;
    expect(ids(released).sort()).toEqual([a.id, b.id].sort());
    const plain = docWith(createGroup([createRect()]));
    expect(() => releaseClipCommands(plain, plain.layers[0]!.children[0]!.id)).toThrow(expect.objectContaining({ code: "INVALID_VALUE" }));
  });
  it("nodeInPage keeps the node's bounds through rotated, translated groups", async () => {
    const { nodeInPage } = await import("../src/edit/structure");
    const r = createRect({ width: 10, height: 4, transform: tr({ x: 3, y: 2 }) });
    const inner = createGroup([r], { transform: tr({ x: 7, rotation: 30 }) });
    const g = createGroup([inner], { transform: tr({ x: 40, y: 10, rotation: 90 }) });
    const doc = docWith(g);
    const before = nodeBounds(doc, r.id)!;
    const placed = nodeInPage(doc, r.id)!;
    const after = nodeBounds(docWith(placed), placed.id)!;
    for (const k of ["x", "y", "width", "height"] as const) expect(after[k]).toBeCloseTo(before[k]);
    expect(nodeInPage(doc, "nope")).toBeNull();
    expect(nodeInPage(docWith(r), r.id)).toEqual(r);
  });
});

describe("reparentCommands", () => {
  const trFull = (o: Partial<{ x: number; y: number; rotation: number; scaleX: number; scaleY: number }>) => ({
    x: 0,
    y: 0,
    rotation: 0,
    scaleX: 1,
    scaleY: 1,
    ...o,
  });

  it("reorders multiple siblings inside the same parent cleanly", () => {
    const [a, b, c, d] = [createRect(), createRect(), createRect(), createRect()];
    const doc = docWith(a, b, c, d);
    const layerId = doc.layers[0]!.id;
    expect(ids(run(doc, reparentCommands(doc, [a.id, c.id], layerId, 4)))).toEqual([b.id, d.id, a.id, c.id]);
    expect(ids(run(doc, reparentCommands(doc, [a.id, c.id], layerId, 2)))).toEqual([b.id, a.id, c.id, d.id]);
    expect(ids(run(doc, reparentCommands(doc, [c.id, d.id], layerId, 0)))).toEqual([c.id, d.id, a.id, b.id]);
    expect(reparentCommands(doc, [a.id], layerId, 0)).toEqual([]);
  });

  it("preserves page bounds when moving out of and into rotated, scaled groups and roundtrips undo", () => {
    const r = createRect({ width: 12, height: 6, transform: trFull({ x: 5, y: 4, rotation: 15 }) });
    const g1 = createGroup([r], { transform: trFull({ x: 30, y: 20, rotation: 30, scaleX: 2, scaleY: 2 }) });
    const g2 = createGroup([], { transform: trFull({ x: 10, y: 50, rotation: -45, scaleX: 1.5, scaleY: 1.5 }) });
    const l2 = createLayer("Capa 2");
    const doc = docWith(g1, g2);
    doc.layers.push(l2);

    const before = nodeBounds(doc, r.id)!;

    // Group g1 -> Layer l2
    const outCmds = reparentCommands(doc, [r.id], l2.id, 0);
    const outRes = applyCommand(doc, { type: "batch", commands: outCmds });
    expect(outRes.doc.layers[1]!.children.map((n) => n.id)).toEqual([r.id]);
    const afterOut = nodeBounds(outRes.doc, r.id)!;
    for (const k of ["x", "y", "width", "height"] as const) expect(afterOut[k]).toBeCloseTo(before[k], 6);
    expect(applyCommand(outRes.doc, outRes.inverse).doc).toEqual(doc);

    // Layer l2 -> Group g2
    const inCmds = reparentCommands(outRes.doc, [r.id], g2.id, 0);
    const inRes = applyCommand(outRes.doc, { type: "batch", commands: inCmds });
    expect((findNode(inRes.doc, g2.id)!.node as GroupNode).children.map((n) => n.id)).toEqual([r.id]);
    const afterIn = nodeBounds(inRes.doc, r.id)!;
    for (const k of ["x", "y", "width", "height"] as const) expect(afterIn[k]).toBeCloseTo(before[k], 6);
    expect(applyCommand(inRes.doc, inRes.inverse).doc).toEqual(outRes.doc);
  });

  it("rejects cycles, locked targets, and unexpressible skew", () => {
    const inner = createGroup([createRect()]);
    const outer = createGroup([inner]);
    const lockedLayer = { ...createLayer("Bloqueada"), locked: true };
    const lockedGroup = createGroup([], { locked: true });
    const stretched = createGroup([createRect({ transform: trFull({ rotation: 45 }) })], {
      transform: trFull({ scaleX: 2, scaleY: 1 }),
    });
    const doc = docWith(outer, lockedGroup, stretched);
    doc.layers.push(lockedLayer);

    expect(() => reparentCommands(doc, [outer.id], inner.id, 0)).toThrow(
      expect.objectContaining({ code: "INVALID_PARENT" }),
    );
    expect(() => reparentCommands(doc, [outer.id], outer.id, 0)).toThrow(
      expect.objectContaining({ code: "INVALID_PARENT" }),
    );
    expect(() => reparentCommands(doc, [outer.id], lockedLayer.id, 0)).toThrow(
      expect.objectContaining({ code: "INVALID_PARENT" }),
    );
    expect(() => reparentCommands(doc, [outer.id], lockedGroup.id, 0)).toThrow(
      expect.objectContaining({ code: "INVALID_PARENT" }),
    );
    expect(() => reparentCommands(doc, [stretched.children[0]!.id], doc.layers[0]!.id, 0)).toThrow(
      expect.objectContaining({ code: "INVALID_VALUE" }),
    );
  });
});
