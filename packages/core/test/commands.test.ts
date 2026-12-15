import { describe, it, expect } from "vitest";
import { cmyk, rgb } from "../src/color";
import { createDocument, createGroup, createImage, createLayer, createRect } from "../src/model/factory";
import { findNode } from "../src/model/tree";
import type { Asset, SceneNode, VectorDocument } from "../src/model/types";
import { CommandError, type Command } from "../src/commands/types";
import { applyCommand } from "../src/commands/apply";
import { History } from "../src/commands/history";
import { colorModeCommands, groupCommands, ungroupCommands } from "../src/commands/helpers";

function deepFreeze<T>(o: T): T {
  if (o && typeof o === "object" && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o as object)) deepFreeze(v);
  }
  return o;
}

function setup() {
  const a = createRect({ name: "a" });
  const r = createRect({ name: "r" });
  const c = createRect({ name: "c" });
  const d = createDocument();
  d.layers[0]!.children.push(a, r, c);
  return { d, a, r, c, layerId: d.layers[0]!.id };
}

const asset: Asset = { id: "img1", kind: "image", mime: "image/png", path: "assets/img1.png", name: "img1.png" };

const ids = (doc: VectorDocument) => doc.layers[0]!.children.map((n) => n.id);
const code = (c: string) => expect.objectContaining({ code: c });

describe("commands", () => {
  it("create + undo restores", () => {
    const { d, layerId } = setup();
    const h = new History(d);
    const n = createRect();
    h.execute({ type: "createNode", parentId: layerId, node: n });
    expect(ids(h.doc).at(-1)).toBe(n.id);
    expect(h.undo()).toEqual(d);
    expect(h.doc).toEqual(d);
  });

  it("createNode honours index", () => {
    const { d, layerId, a } = setup();
    const n = createRect();
    const { doc } = applyCommand(d, { type: "createNode", parentId: layerId, index: 0, node: n });
    expect(ids(doc).slice(0, 2)).toEqual([n.id, a.id]);
  });

  it("delete + undo restores at same index", () => {
    const { d, r } = setup();
    const h = new History(d);
    h.execute({ type: "deleteNode", id: r.id });
    expect(ids(h.doc)).not.toContain(r.id);
    h.undo();
    expect(ids(h.doc)).toEqual(ids(d));
    expect(h.doc).toEqual(d);
  });

  it("updateNode merges style one level", () => {
    const { d, r } = setup();
    const { doc } = applyCommand(d, { type: "updateNode", id: r.id, patch: { style: { fill: cmyk(0, 0, 0, 100) } } });
    expect(findNode(doc, r.id)!.node.style.stroke).toEqual(r.style.stroke);
    expect(findNode(doc, r.id)!.node.style.fill).toEqual(cmyk(0, 0, 0, 100));
  });

  it("updateNode merges transform and its inverse restores the full previous object", () => {
    const { d, r } = setup();
    const { doc, inverse } = applyCommand(d, { type: "updateNode", id: r.id, patch: { transform: { x: 5 }, width: 20 } });
    const n = findNode(doc, r.id)!.node;
    expect(n.transform).toEqual({ ...r.transform, x: 5 });
    expect(inverse).toEqual({ type: "updateNode", id: r.id, patch: { transform: r.transform, width: r.width } });
    expect(applyCommand(doc, inverse).doc).toEqual(d);
  });

  it("invalid patch rejected", () => {
    const { d, r } = setup();
    expect(() => applyCommand(d, { type: "updateNode", id: r.id, patch: { radius: [-5, 0, 0, 0] } })).toThrow(
      code("INVALID_VALUE"),
    );
  });

  it("id and type cannot be patched", () => {
    const { d, r } = setup();
    expect(() => applyCommand(d, { type: "updateNode", id: r.id, patch: { id: "x" } })).toThrow(code("INVALID_VALUE"));
    expect(() => applyCommand(d, { type: "updateNode", id: r.id, patch: { type: "ellipse" } })).toThrow(
      code("INVALID_VALUE"),
    );
  });

  it("unknown node → NODE_NOT_FOUND as CommandError", () => {
    const { d } = setup();
    let err: unknown;
    try {
      applyCommand(d, { type: "deleteNode", id: "nope" });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(CommandError);
    expect(err).toMatchObject({ code: "NODE_NOT_FOUND" });
  });

  it("batch is atomic", () => {
    const { d, layerId } = setup();
    const h = new History(d);
    const before = h.doc;
    expect(() =>
      h.execute({
        type: "batch",
        commands: [
          { type: "createNode", parentId: layerId, node: createRect() },
          { type: "updateNode", id: "missing", patch: { width: 1 } },
        ],
      }),
    ).toThrow(code("NODE_NOT_FOUND"));
    expect(h.doc).toBe(before);
    expect(h.canUndo()).toBe(false);
  });

  it("batch inverse undoes in reverse order", () => {
    const { d, layerId } = setup();
    const n = createRect();
    const { doc, inverse } = applyCommand(d, {
      type: "batch",
      label: "x",
      commands: [
        { type: "createNode", parentId: layerId, node: n },
        { type: "updateNode", id: n.id, patch: { width: 99 } },
      ],
    });
    expect(inverse.type).toBe("batch");
    expect(applyCommand(doc, inverse).doc).toEqual(d);
  });

  it("empty batch is a no-op", () => {
    const { d } = setup();
    const h = new History(d);
    expect(h.execute({ type: "batch", commands: [] })).toEqual(d);
  });

  it("setVariable type check", () => {
    const { d } = setup();
    const { doc } = applyCommand(d, { type: "addVariable", variable: { name: "brand", type: "color", value: rgb(1, 2, 3) } });
    expect(() => applyCommand(doc, { type: "setVariable", name: "brand", value: "hola" })).toThrow(code("INVALID_VALUE"));
    const ok = applyCommand(doc, { type: "setVariable", name: "brand", value: rgb(9, 9, 9) });
    expect(ok.doc.variables[0]!.value).toEqual(rgb(9, 9, 9));
    expect(applyCommand(ok.doc, ok.inverse).doc).toEqual(doc);
    expect(() => applyCommand(doc, { type: "setVariable", name: "nope", value: 1 })).toThrow(code("VARIABLE_NOT_FOUND"));
  });

  it("addVariable rejects existing names and invalid names", () => {
    const { d } = setup();
    const { doc } = applyCommand(d, { type: "addVariable", variable: { name: "n", type: "number", value: 1 } });
    expect(() => applyCommand(doc, { type: "addVariable", variable: { name: "n", type: "number", value: 2 } })).toThrow(
      code("VARIABLE_EXISTS"),
    );
    expect(() => applyCommand(doc, { type: "addVariable", variable: { name: "Bad", type: "number", value: 2 } })).toThrow(
      code("INVALID_COMMAND"),
    );
  });

  it("removeVariable + undo restores original position", () => {
    const { d } = setup();
    const h = new History(d);
    for (const name of ["a", "b", "c"]) h.execute({ type: "addVariable", variable: { name, type: "text", value: name } });
    const before = h.doc;
    h.execute({ type: "removeVariable", name: "b" });
    expect(h.doc.variables.map((v) => v.name)).toEqual(["a", "c"]);
    h.undo();
    expect(h.doc).toEqual(before);
  });

  it("removeAsset in use", () => {
    const { d, layerId } = setup();
    let doc = applyCommand(d, { type: "addAsset", asset }).doc;
    const img = createImage(asset.id);
    doc = applyCommand(doc, { type: "createNode", parentId: layerId, node: img }).doc;
    expect(() => applyCommand(doc, { type: "removeAsset", id: asset.id })).toThrow(code("ASSET_IN_USE"));
    doc = applyCommand(doc, { type: "deleteNode", id: img.id }).doc;
    const removed = applyCommand(doc, { type: "removeAsset", id: asset.id });
    expect(removed.doc.assets).toEqual({});
    expect(applyCommand(removed.doc, removed.inverse).doc).toEqual(doc);
  });

  it("removeAsset referenced by an image variable → ASSET_IN_USE", () => {
    const { d } = setup();
    let doc = applyCommand(d, { type: "addAsset", asset }).doc;
    doc = applyCommand(doc, { type: "addVariable", variable: { name: "logo", type: "image", value: asset.id } }).doc;
    expect(() => applyCommand(doc, { type: "removeAsset", id: asset.id })).toThrow(code("ASSET_IN_USE"));
    expect(() => applyCommand(doc, { type: "removeAsset", id: "nope" })).toThrow(code("ASSET_NOT_FOUND"));
  });

  it("DUPLICATE_ID for nodes, nested group children, layers and assets", () => {
    const { d, layerId, r } = setup();
    expect(() => applyCommand(d, { type: "createNode", parentId: layerId, node: { ...createRect(), id: r.id } })).toThrow(
      code("DUPLICATE_ID"),
    );
    expect(() =>
      applyCommand(d, { type: "createNode", parentId: layerId, node: createGroup([{ ...createRect(), id: r.id }]) }),
    ).toThrow(code("DUPLICATE_ID"));
    expect(() => applyCommand(d, { type: "createNode", parentId: layerId, node: { ...createRect(), id: layerId } })).toThrow(
      code("DUPLICATE_ID"),
    );
    expect(() => applyCommand(d, { type: "createLayer", layer: { ...createLayer("x"), id: r.id } })).toThrow(
      code("DUPLICATE_ID"),
    );
    const doc = applyCommand(d, { type: "addAsset", asset }).doc;
    expect(() => applyCommand(doc, { type: "addAsset", asset })).toThrow(code("DUPLICATE_ID"));
  });

  it("moveNode into own descendant", () => {
    const { d, layerId } = setup();
    const inner = createGroup([createRect()]);
    const outer = createGroup([inner]);
    const doc = applyCommand(d, { type: "createNode", parentId: layerId, node: outer }).doc;
    expect(() => applyCommand(doc, { type: "moveNode", id: outer.id, parentId: inner.id, index: 0 })).toThrow(
      code("INVALID_PARENT"),
    );
    expect(() => applyCommand(doc, { type: "moveNode", id: outer.id, parentId: outer.id, index: 0 })).toThrow(
      code("INVALID_PARENT"),
    );
  });

  it("moveNode + inverse restores", () => {
    const { d, a, layerId } = setup();
    const { doc, inverse } = applyCommand(d, { type: "moveNode", id: a.id, parentId: layerId, index: 2 });
    expect(ids(doc).at(-1)).toBe(a.id);
    expect(applyCommand(doc, inverse).doc).toEqual(d);
  });

  it("layers: create, update, delete with undo", () => {
    const { d } = setup();
    const h = new History(d);
    const l = createLayer("Fondo");
    h.execute({ type: "createLayer", layer: l, index: 0 });
    expect(h.doc.layers[0]!.id).toBe(l.id);
    h.execute({ type: "updateLayer", id: l.id, patch: { name: "Otro", locked: true } });
    expect(h.doc.layers[0]).toMatchObject({ name: "Otro", locked: true });
    h.execute({ type: "deleteLayer", id: d.layers[0]!.id });
    expect(h.doc.layers.map((x) => x.id)).toEqual([l.id]);
    h.undo();
    h.undo();
    expect(h.doc.layers[0]).toEqual(l);
    h.undo();
    expect(h.doc).toEqual(d);
  });

  it("updateDocument validates and is undoable", () => {
    const { d } = setup();
    expect(() => applyCommand(d, { type: "updateDocument", patch: { page: { width: -1, height: 1 } } })).toThrow(
      code("INVALID_VALUE"),
    );
    const { doc, inverse } = applyCommand(d, { type: "updateDocument", patch: { name: "Nuevo", colorMode: "cmyk" } });
    expect(doc.name).toBe("Nuevo");
    expect(doc.colorMode).toBe("cmyk");
    expect(doc.layers).toBe(d.layers);
    expect(applyCommand(doc, inverse).doc).toEqual(d);
  });

  it("group/ungroup roundtrip", () => {
    const { d, a, r, c } = setup();
    const h = new History(d);
    // ids given out of order: the group keeps document order
    h.execute(groupCommands(h.doc, [r.id, a.id]));
    const kids = h.doc.layers[0]!.children;
    expect(kids).toHaveLength(2);
    const g = kids[0]!;
    expect(g.type).toBe("group");
    expect(g.type === "group" && g.children.map((n) => n.id)).toEqual([a.id, r.id]);
    expect(kids[1]!.id).toBe(c.id);
    h.execute(ungroupCommands(h.doc, g.id));
    expect(h.doc).toEqual(d);
    h.undo();
    h.undo();
    expect(h.doc).toEqual(d);
  });

  it("groupCommands requires a shared parent", () => {
    const { d, a, layerId } = setup();
    const g = createGroup([createRect()]);
    const doc = applyCommand(d, { type: "createNode", parentId: layerId, node: g }).doc;
    expect(() => groupCommands(doc, [a.id, g.children[0]!.id])).toThrow(code("INVALID_PARENT"));
  });

  it("ungroup applies group offset and opacity", () => {
    const { d, layerId } = setup();
    const child = createRect({ opacity: 0.5 });
    const g = createGroup([child], { opacity: 0.5 });
    g.transform = { ...g.transform, x: 10, y: 20 };
    let doc = applyCommand(d, { type: "createNode", parentId: layerId, index: 1, node: g }).doc;
    doc = applyCommand(doc, ungroupCommands(doc, g.id)).doc;
    const f = findNode(doc, child.id)!;
    expect(f.index).toBe(1);
    expect(f.node.transform).toMatchObject({ x: 10, y: 20 });
    expect(f.node.opacity).toBe(0.25);
  });

  it("ungroup of a hidden group keeps its children hidden; of a locked group keeps them locked", () => {
    const { d, layerId } = setup();
    const shown = createRect();
    const already = createRect({ visible: false });
    const hidden = createGroup([shown, already], { visible: false });
    const free = createRect();
    const locked = createGroup([free], { locked: true });
    let doc = applyCommand(d, { type: "createNode", parentId: layerId, node: hidden }).doc;
    doc = applyCommand(doc, { type: "createNode", parentId: layerId, node: locked }).doc;
    const cmd = ungroupCommands(doc, hidden.id);
    // a child already hidden gets no visibility patch
    const patched = (cmd.type === "batch" ? cmd.commands : []).filter((c) => c.type === "updateNode").map((c) => c.type === "updateNode" && c.id);
    expect(patched).toEqual([shown.id]);
    doc = applyCommand(doc, cmd).doc;
    expect(findNode(doc, shown.id)!.node.visible).toBe(false);
    expect(findNode(doc, already.id)!.node.visible).toBe(false);
    doc = applyCommand(doc, ungroupCommands(doc, locked.id)).doc;
    expect(findNode(doc, free.id)!.node.locked).toBe(true);
  });

  it("ungroup of a rotated group gives the rotation to its children (test/ungroup.test.ts covers the rest)", () => {
    const { d, layerId } = setup();
    const child = createRect();
    const g: SceneNode = createGroup([child]);
    g.transform = { ...g.transform, rotation: 45 };
    let doc = applyCommand(d, { type: "createNode", parentId: layerId, node: g }).doc;
    doc = applyCommand(doc, ungroupCommands(doc, g.id)).doc;
    expect(findNode(doc, child.id)!.node.transform.rotation).toBe(45);
  });

  it("colorMode to cmyk converts fills and variables, undoable", () => {
    const { d, layerId } = setup();
    const nested = createRect({ style: { fill: rgb(0, 0, 0), stroke: null } });
    const h = new History(d);
    h.execute({ type: "createNode", parentId: layerId, node: createGroup([nested]) });
    h.execute({ type: "addVariable", variable: { name: "brand", type: "color", value: rgb(0, 0, 0) } });
    const before = h.doc;
    h.execute(colorModeCommands(h.doc, "cmyk"));
    expect(h.doc.colorMode).toBe("cmyk");
    expect(findNode(h.doc, nested.id)!.node.style.fill).toEqual(cmyk(0, 0, 0, 100));
    expect(h.doc.variables[0]!.value).toEqual(cmyk(0, 0, 0, 100));
    const r = h.doc.layers[0]!.children[0]!;
    expect(r.style.stroke!.color.space).toBe("cmyk");
    h.undo();
    expect(h.doc).toEqual(before);
    expect(findNode(h.doc, nested.id)!.node.style.fill).toEqual(rgb(0, 0, 0));
  });

  it("colorModeCommands emits only needed updates", () => {
    const { d } = setup();
    const cmd = colorModeCommands(d, "rgb");
    expect(cmd).toEqual({ type: "batch", label: expect.any(String), commands: [{ type: "updateDocument", patch: { colorMode: "rgb" } }] });
  });

  it("redo cleared after execute", () => {
    const { d, r } = setup();
    const h = new History(d);
    h.execute({ type: "updateNode", id: r.id, patch: { width: 1 } });
    h.undo();
    expect(h.canRedo()).toBe(true);
    const redone = h.redo();
    expect(findNode(redone!, r.id)!.node).toMatchObject({ width: 1 });
    h.undo();
    h.execute({ type: "updateNode", id: r.id, patch: { width: 2 } });
    expect(h.canRedo()).toBe(false);
    expect(h.redo()).toBeNull();
  });

  it("history limit", () => {
    const { d, r } = setup();
    const h = new History(d, { limit: 2 });
    for (const w of [1, 2, 3]) h.execute({ type: "updateNode", id: r.id, patch: { width: w } });
    expect(h.undo()).not.toBeNull();
    expect(h.undo()).not.toBeNull();
    expect(h.canUndo()).toBe(false);
    expect(h.undo()).toBeNull();
    expect(findNode(h.doc, r.id)!.node).toMatchObject({ width: 1 });
  });

  it("subscribe fires on execute/undo/redo, not on failure; unsubscribe works", () => {
    const { d, r } = setup();
    const h = new History(d);
    const seen: VectorDocument[] = [];
    const off = h.subscribe((doc) => seen.push(doc));
    h.execute({ type: "updateNode", id: r.id, patch: { width: 1 } });
    expect(() => h.execute({ type: "deleteNode", id: "nope" })).toThrow();
    h.undo();
    h.redo();
    expect(seen).toHaveLength(3);
    off();
    h.undo();
    expect(seen).toHaveLength(3);
  });

  it("input never mutated", () => {
    const { d, a, r, c, layerId } = setup();
    const withExtras = applyCommand(d, {
      type: "batch",
      commands: [
        { type: "addAsset", asset },
        { type: "addVariable", variable: { name: "v", type: "color", value: rgb(1, 2, 3) } },
      ],
    }).doc;
    const doc = deepFreeze(withExtras);
    const snapshot = JSON.parse(JSON.stringify(doc)) as VectorDocument;
    const cmds: Command[] = [
      { type: "createNode", parentId: layerId, node: createRect() },
      { type: "updateNode", id: r.id, patch: { style: { fill: null }, transform: { x: 3 } } },
      { type: "deleteNode", id: r.id },
      { type: "moveNode", id: a.id, parentId: layerId, index: 2 },
      { type: "createLayer", layer: createLayer("x") },
      { type: "updateLayer", id: layerId, patch: { name: "y" } },
      { type: "deleteLayer", id: layerId },
      { type: "addVariable", variable: { name: "w", type: "number", value: 1 } },
      { type: "setVariable", name: "v", value: rgb(4, 5, 6) },
      { type: "removeVariable", name: "v" },
      { type: "addAsset", asset: { ...asset, id: "img2", path: "assets/img2.png" } },
      { type: "removeAsset", id: asset.id },
      { type: "updateDocument", patch: { name: "z", metadata: { k: "v" } } },
      groupCommands(doc, [a.id, c.id]),
      colorModeCommands(doc, "cmyk"),
    ];
    for (const cmd of cmds) {
      const { doc: out, inverse } = applyCommand(doc, cmd);
      applyCommand(deepFreeze(out), inverse);
    }
    expect(doc).toEqual(snapshot);
  });

  describe("fix round 1: strict patches and serializable inverses", () => {
    it("updateNode rejects unknown keys nested in transform/style", () => {
      const { d, r } = setup();
      expect(() => applyCommand(d, { type: "updateNode", id: r.id, patch: { transform: { foo: 1 } } })).toThrow(
        expect.objectContaining({ code: "INVALID_VALUE", detail: expect.stringContaining("transform.foo") }),
      );
      expect(() => applyCommand(d, { type: "updateNode", id: r.id, patch: { style: { bogus: 1 } } })).toThrow(
        expect.objectContaining({ code: "INVALID_VALUE", detail: expect.stringContaining("style.bogus") }),
      );
    });

    it("createNode rejects unknown keys at any depth", () => {
      const { d, layerId } = setup();
      const junk = { ...createRect(), junk: 1 } as unknown as SceneNode;
      expect(() => applyCommand(d, { type: "createNode", parentId: layerId, node: junk })).toThrow(code("INVALID_VALUE"));
      const nested = createRect();
      const deep = { ...nested, transform: { ...nested.transform, foo: 1 } } as unknown as SceneNode;
      expect(() => applyCommand(d, { type: "createNode", parentId: layerId, node: deep })).toThrow(
        expect.objectContaining({ code: "INVALID_VALUE", detail: expect.stringContaining("transform.foo") }),
      );
    });

    it("undefined in patches is rejected", () => {
      const { d, r, layerId } = setup();
      expect(() => applyCommand(d, { type: "updateNode", id: r.id, patch: { width: undefined } })).toThrow(
        code("INVALID_VALUE"),
      );
      expect(() => applyCommand(d, { type: "updateNode", id: r.id, patch: { transform: { x: undefined } } })).toThrow(
        code("INVALID_VALUE"),
      );
      expect(() => applyCommand(d, { type: "updateDocument", patch: { name: undefined } })).toThrow(code("INVALID_VALUE"));
      expect(() => applyCommand(d, { type: "updateLayer", id: layerId, patch: { name: undefined } })).toThrow(
        code("INVALID_VALUE"),
      );
    });

    it("setting a previously absent name undoes exactly after a JSON round-trip of the inverse", () => {
      const { d, layerId } = setup();
      const bare = createRect();
      const doc = applyCommand(d, { type: "createNode", parentId: layerId, node: bare }).doc;
      expect("name" in findNode(doc, bare.id)!.node).toBe(false);
      const { doc: named, inverse } = applyCommand(doc, { type: "updateNode", id: bare.id, patch: { name: "x" } });
      expect(findNode(named, bare.id)!.node.name).toBe("x");
      const wire = JSON.parse(JSON.stringify(inverse)) as Command;
      const back = applyCommand(named, wire).doc;
      expect("name" in findNode(back, bare.id)!.node).toBe(false);
      expect(back).toEqual(doc);
    });

    it("{ name: null } unsets name", () => {
      const { d, r } = setup();
      const { doc, inverse } = applyCommand(d, { type: "updateNode", id: r.id, patch: { name: null } });
      expect("name" in findNode(doc, r.id)!.node).toBe(false);
      expect(inverse).toEqual({ type: "updateNode", id: r.id, patch: { name: "r" } });
    });

    it("style: { fill: null } still sets fill to null", () => {
      const { d, r } = setup();
      const { doc } = applyCommand(d, { type: "updateNode", id: r.id, patch: { style: { fill: null } } });
      expect(findNode(doc, r.id)!.node.style.fill).toBeNull();
      expect(findNode(doc, r.id)!.node.style.stroke).toEqual(r.style.stroke);
    });

    it("updateDocument / updateLayer reject results that fail the schema", () => {
      const { d, layerId } = setup();
      expect(() => applyCommand(d, { type: "updateDocument", patch: { name: null } as never })).toThrow(
        code("INVALID_VALUE"),
      );
      expect(() => applyCommand(d, { type: "updateLayer", id: layerId, patch: { name: null } as never })).toThrow(
        code("INVALID_VALUE"),
      );
    });
  });
});

describe("final review fixes: strict stored payloads and asset paths", () => {
  it("I3: createLayer rejects unknown keys at any depth", () => {
    const { d } = setup();
    const layer = createLayer("x");
    layer.children.push({ ...createRect(), foo: 1 } as unknown as SceneNode);
    expect(() => applyCommand(d, { type: "createLayer", layer })).toThrow(CommandError);
    expect(() => applyCommand(d, { type: "createLayer", layer })).toThrow(code("INVALID_VALUE"));
    expect(() =>
      applyCommand(d, { type: "createLayer", layer: { ...createLayer("y"), bar: true } as unknown as ReturnType<typeof createLayer> }),
    ).toThrow(code("INVALID_VALUE"));
  });

  it("I3: createLayer → deleteNode child → undo ×N never throws", () => {
    const { d } = setup();
    const h = new History(d);
    const layer = createLayer("x");
    const child = createRect();
    layer.children.push(child);
    h.execute({ type: "createLayer", layer });
    h.execute({ type: "deleteNode", id: child.id });
    let n = 0;
    while (h.canUndo()) {
      expect(() => h.undo()).not.toThrow();
      if (++n > 10) throw new Error("undo loop did not terminate");
    }
    expect(h.doc).toEqual(d);
  });

  it("I3: createLayer stores zod's parsed value, not the caller's object", () => {
    const { d } = setup();
    const layer = createLayer("x");
    const out = applyCommand(d, { type: "createLayer", layer }).doc;
    expect(out.layers.find((l) => l.id === layer.id)).not.toBe(layer);
    expect(out.layers.find((l) => l.id === layer.id)).toEqual(layer);
  });

  it("I3: addVariable / setVariable / addAsset reject unknown keys", () => {
    const { d } = setup();
    expect(() =>
      applyCommand(d, {
        type: "addVariable",
        variable: { name: "v", type: "text", value: "a", extra: 1 } as unknown as { name: string; type: "text"; value: string },
      }),
    ).toThrow(code("INVALID_VALUE"));
    const doc = applyCommand(d, { type: "addVariable", variable: { name: "c", type: "color", value: rgb(1, 2, 3) } }).doc;
    expect(() =>
      applyCommand(doc, { type: "setVariable", name: "c", value: { ...rgb(4, 5, 6), junk: true } as unknown as ReturnType<typeof rgb> }),
    ).toThrow(code("INVALID_VALUE"));
    expect(() => applyCommand(d, { type: "addAsset", asset: { ...asset, extra: 1 } as unknown as Asset })).toThrow(
      code("INVALID_VALUE"),
    );
  });

  it("I3: addVariable / addAsset store parsed copies", () => {
    const { d } = setup();
    const variable = { name: "v", type: "text" as const, value: "a" };
    const a = applyCommand(d, { type: "addVariable", variable }).doc;
    expect(a.variables[0]).not.toBe(variable);
    const b = applyCommand(d, { type: "addAsset", asset }).doc;
    expect(b.assets[asset.id]).not.toBe(asset);
    expect(b.assets[asset.id]).toEqual(asset);
  });

  it("I4: addAsset rejects a path writeVct would reject", () => {
    const { d } = setup();
    for (const path of ["img.png", "assets/", "assets/a/b.png", "/assets/a.png", "other/a.png"]) {
      expect(() => applyCommand(d, { type: "addAsset", asset: { ...asset, path } })).toThrow(code("INVALID_VALUE"));
    }
    expect(() => applyCommand(d, { type: "addAsset", asset: { ...asset, path: "assets/ok.png" } })).not.toThrow();
  });

  it("I4: addAsset rejects a path already used by another asset", () => {
    const { d } = setup();
    const doc = applyCommand(d, { type: "addAsset", asset }).doc;
    expect(() => applyCommand(doc, { type: "addAsset", asset: { ...asset, id: "img2" } })).toThrow(code("INVALID_VALUE"));
    expect(() =>
      applyCommand(doc, { type: "addAsset", asset: { ...asset, id: "img2", path: "assets/img2.png" } }),
    ).not.toThrow();
  });

  it("moveLayer reorders layers with clamp and exact undo", () => {
    const { d } = setup();
    const h = new History(d);
    const l1 = createLayer("Capa 2");
    const l2 = createLayer("Capa 3");
    h.execute({ type: "createLayer", layer: l1 });
    h.execute({ type: "createLayer", layer: l2 });
    const l0Id = d.layers[0]!.id;
    expect(h.doc.layers.map((l) => l.id)).toEqual([l0Id, l1.id, l2.id]);

    h.execute({ type: "moveLayer", id: l0Id, index: 2 });
    expect(h.doc.layers.map((l) => l.id)).toEqual([l1.id, l2.id, l0Id]);
    h.undo();
    expect(h.doc.layers.map((l) => l.id)).toEqual([l0Id, l1.id, l2.id]);

    h.execute({ type: "moveLayer", id: l2.id, index: -5 });
    expect(h.doc.layers.map((l) => l.id)).toEqual([l2.id, l0Id, l1.id]);
    h.undo();
    expect(h.doc.layers.map((l) => l.id)).toEqual([l0Id, l1.id, l2.id]);

    expect(() => applyCommand(h.doc, { type: "moveLayer", id: "missing", index: 0 })).toThrow(code("NODE_NOT_FOUND"));
  });

  it("History.applySilent updates doc without pushing undo or clearing redo", () => {
    const { d, a } = setup();
    const h = new History(d);
    const seen: number[] = [];
    h.subscribe((doc) => seen.push(Object.keys(doc.assets).length));

    h.execute({ type: "updateNode", id: a.id, patch: { width: 42 } });
    h.execute({ type: "updateNode", id: a.id, patch: { width: 99 } });
    h.undo();
    expect(h.canRedo()).toBe(true);

    h.applySilent({ type: "addAsset", asset });
    expect(h.doc.assets[asset.id]).toEqual(asset);
    expect(seen.at(-1)).toBe(1);
    expect(h.canRedo()).toBe(true);

    // Undo undoes the real user edit (width: 42), not the silent addAsset.
    h.undo();
    expect((findNode(h.doc, a.id)!.node as { width: number }).width).toBe(a.width);
    expect(h.doc.assets[asset.id]).toEqual(asset);
    expect(h.canUndo()).toBe(false);
  });
});
