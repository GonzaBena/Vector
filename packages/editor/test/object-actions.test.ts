import { describe, expect, it } from "vitest";
import {
  createDocument,
  createGroup,
  createImage,
  createLayer,
  createRect,
  findNode,
  nodeWorldMatrix,
  type Command,
  type GroupNode,
  type ImageNode,
} from "@vector/core";
import { registerObjectActions } from "../src/actions/object";
import { ActionRegistry, type ActionContext, type EditorState } from "../src/actions/registry";
import type { DocStore } from "../src/doc/doc-store";
import { Selection } from "../src/edit/selection";
import { ViewState } from "../src/view/view-state";
import { FakeDocStore } from "./fake-doc-store";

const at = (x: number, y: number) => ({ x, y, rotation: 0, scaleX: 1, scaleY: 1 });

/** Rects a, b, c in the first layer; d in a second layer. */
function setup() {
  const doc = createDocument();
  const a = createRect({ name: "a" });
  const b = createRect({ name: "b", transform: at(20, 0) });
  const c = createRect({ name: "c", transform: at(40, 0) });
  const d = createRect({ name: "d" });
  doc.layers[0]!.children = [a, b, c];
  const top = createLayer("Capa 2");
  top.children = [d];
  doc.layers.push(top);
  const fake = new FakeDocStore(doc);
  const selection = new Selection();
  const registry = new ActionRegistry();
  registerObjectActions(registry);
  const ctx: ActionContext = { store: fake as unknown as DocStore, view: new ViewState(), selection };
  const state = (): EditorState => ({ doc: fake.getSnapshot(), view: ctx.view.getSnapshot(), selection: selection.ids });
  const action = (id: string) => registry.get(id)!;
  const run = async (id: string) => {
    expect(action(id).enabled(state())).toBe(true);
    await action(id).run(ctx);
  };
  return { fake, selection, a, b, c, d, action, state, run, registry };
}

describe("Objeto menu", () => {
  it("lists the design's entries with their shortcuts", () => {
    const { registry } = setup();
    expect(registry.list("objeto").map((a) => [a.label, a.shortcut])).toEqual([
      ["Agrupar", "Ctrl+G"],
      ["Desagrupar", "Ctrl+Shift+G"],
      ["Crear máscara de recorte", "Ctrl+7"],
      ["Soltar máscara", "Ctrl+Alt+7"],
      ["Convertir a trayecto", "Ctrl+Shift+O"],
      ["Buscatrazos", undefined],
      ["Crear vista isométrica", undefined],
      ["Traer adelante", "Ctrl+]"],
      ["Enviar atrás", "Ctrl+["],
      ["Al frente", "Ctrl+Shift+]"],
      ["Al fondo", "Ctrl+Shift+["],
      ["Bloquear", undefined],
      ["Ocultar", undefined],
      ["Mostrar", undefined],
    ]);
  });

  it("Agrupar two rects of one layer: one exec with groupCommands' batch, and the new group selected", async () => {
    const { fake, selection, a, b, run } = setup();
    selection.set([a.id, b.id]);
    await run("object.group");
    expect(fake.execs).toHaveLength(1);
    const { commands, label } = fake.execs[0]!;
    expect(label).toBe("Agrupar");
    expect(commands).toHaveLength(1);
    const batch = commands[0] as Extract<Command, { type: "batch" }>;
    expect(batch.type).toBe("batch");
    expect(batch.label).toBe("group");
    const group = fake.doc.layers[0]!.children[0] as GroupNode;
    expect(group.type).toBe("group");
    expect(group.children.map((n) => n.id)).toEqual([a.id, b.id]);
    expect(selection.ids).toEqual([group.id]);
  });

  it("Agrupar is disabled for rects of two layers, and for a single object", () => {
    const { selection, a, d, action, state } = setup();
    selection.set([a.id, d.id]);
    expect(action("object.group").enabled(state())).toBe(false);
    selection.set([a.id]);
    expect(action("object.group").enabled(state())).toBe(false);
  });

  it("Desagrupar: disabled without a group selected; with one, one exec and its children selected", async () => {
    const { fake, selection, a, b, action, state, run } = setup();
    selection.set([a.id]);
    expect(action("object.ungroup").enabled(state())).toBe(false);
    selection.set([a.id, b.id]);
    await run("object.group");
    await run("object.ungroup");
    expect(fake.execs.map((e) => e.label)).toEqual(["Agrupar", "Desagrupar"]);
    expect(fake.doc.layers[0]!.children.map((n) => n.id).slice(0, 2)).toEqual([a.id, b.id]);
    expect(selection.ids).toEqual([a.id, b.id]);
  });

  it("Al frente of the first child: moveNode to the last index", async () => {
    const { fake, selection, a, run } = setup();
    selection.set([a.id]);
    await run("object.front");
    expect(fake.execs).toEqual([
      { label: "Al frente", commands: [{ type: "moveNode", id: a.id, parentId: fake.doc.layers[0]!.id, index: 2 }] },
    ]);
  });

  it("order actions that would change nothing are disabled", () => {
    const { selection, a, c, action, state } = setup();
    selection.set([c.id]);
    expect(action("object.front").enabled(state())).toBe(false);
    expect(action("object.forward").enabled(state())).toBe(false);
    expect(action("object.back").enabled(state())).toBe(true);
    selection.set([a.id]);
    expect(action("object.backward").enabled(state())).toBe(false);
  });

  it("Enviar atrás, Traer adelante and Al fondo carry their labels", async () => {
    const { fake, selection, b, run } = setup();
    selection.set([b.id]);
    await run("object.backward");
    await run("object.forward");
    await run("object.back");
    expect(fake.execs.map((e) => e.label)).toEqual(["Enviar atrás", "Traer adelante", "Al fondo"]);
    expect(fake.doc.layers[0]!.children[0]!.id).toBe(b.id);
  });

  it("Bloquear and Ocultar: one exec each over the selection (Bloqueo, Visibilidad)", async () => {
    const { fake, selection, a, b, c, run } = setup();
    selection.set([a.id, b.id]);
    await run("object.lock");
    expect(fake.execs[0]).toEqual({
      label: "Bloqueo",
      commands: [
        { type: "updateNode", id: a.id, patch: { locked: true } },
        { type: "updateNode", id: b.id, patch: { locked: true } },
      ],
    });
    selection.set([c.id]);
    await run("object.hide");
    expect(fake.execs[1]).toEqual({ label: "Visibilidad", commands: [{ type: "updateNode", id: c.id, patch: { visible: false } }] });
    expect(findNode(fake.doc, c.id)!.node.visible).toBe(false);
  });

  it("Ocultar and Mostrar change only the objects that differ; with nothing to change each is disabled", async () => {
    const { fake, selection, a, b, action, state, run } = setup();
    selection.set([a.id]);
    expect(action("object.show").enabled(state())).toBe(false);
    await run("object.hide");
    // a is hidden: Ocultar has nothing left to do, Mostrar does.
    expect(action("object.hide").enabled(state())).toBe(false);
    expect(action("object.show").enabled(state())).toBe(true);
    selection.set([a.id, b.id]);
    await run("object.hide");
    expect(fake.execs[1]).toEqual({ label: "Visibilidad", commands: [{ type: "updateNode", id: b.id, patch: { visible: false } }] });
    await run("object.show");
    expect(fake.execs[2]).toEqual({
      label: "Visibilidad",
      commands: [
        { type: "updateNode", id: a.id, patch: { visible: true } },
        { type: "updateNode", id: b.id, patch: { visible: true } },
      ],
    });
    expect(selection.ids).toEqual([a.id, b.id]);
    expect(action("object.show").enabled(state())).toBe(false);
  });

  it("Ocultar on an already hidden selection sends no step", async () => {
    const { fake, selection, a, action } = setup();
    selection.set([a.id]);
    await action("object.hide").run({ store: fake as never, view: new ViewState(), selection });
    await action("object.hide").run({ store: fake as never, view: new ViewState(), selection });
    expect(fake.execs).toHaveLength(1);
  });

  it("nothing selected: every entry is disabled", () => {
    const { registry, state } = setup();
    for (const a of registry.list("objeto")) expect(a.enabled(state())).toBe(false);
  });

  it("Desagrupar selects the freed children except a locked one (a hidden one stays selectable)", async () => {
    const doc = createDocument();
    const shown = createRect({ name: "shown" });
    const hidden = createRect({ name: "hidden", visible: false });
    const locked = createRect({ name: "locked", locked: true });
    const g = createGroup([shown, hidden, locked]);
    doc.layers[0]!.children = [g];
    const fake = new FakeDocStore(doc);
    const selection = new Selection();
    const registry = new ActionRegistry();
    registerObjectActions(registry);
    selection.set([g.id]);
    await registry.get("object.ungroup")!.run({ store: fake as unknown as DocStore, view: new ViewState(), selection });
    expect(fake.execs).toHaveLength(1);
    expect(selection.ids).toEqual([shown.id, hidden.id]);
  });

  it("Desagrupar a selected hidden group: its children stay hidden and selected", async () => {
    const doc = createDocument();
    const r1 = createRect({ name: "r1" });
    const r2 = createRect({ name: "r2", transform: at(20, 0) });
    const g = createGroup([r1, r2], { visible: false });
    doc.layers[0]!.children = [g];
    const fake = new FakeDocStore(doc);
    const selection = new Selection();
    const registry = new ActionRegistry();
    registerObjectActions(registry);
    selection.set([g.id]);
    await registry.get("object.ungroup")!.run({ store: fake as unknown as DocStore, view: new ViewState(), selection });
    expect(fake.doc.layers[0]!.children.map((n) => [n.id, n.visible])).toEqual([
      [r1.id, false],
      [r2.id, false],
    ]);
    expect(selection.ids).toEqual([r1.id, r2.id]);
  });

  it("Desagrupar two sibling groups in one exec keeps every child", async () => {
    const doc = createDocument();
    const r = [0, 1, 2, 3].map((i) => createRect({ name: `r${i}`, transform: at(i * 20, 0) }));
    const g1 = createGroup([r[0]!, r[1]!]);
    const g2 = createGroup([r[2]!, r[3]!]);
    doc.layers[0]!.children = [g1, g2];
    const fake = new FakeDocStore(doc);
    const selection = new Selection();
    const registry = new ActionRegistry();
    registerObjectActions(registry);
    selection.set([g1.id, g2.id]);
    await registry.get("object.ungroup")!.run({ store: fake as unknown as DocStore, view: new ViewState(), selection });
    expect(fake.execs).toHaveLength(1);
    expect(fake.doc.layers[0]!.children.map((n) => n.name)).toEqual(["r0", "r1", "r2", "r3"]);
  });

  it("Desagrupar a rotated, scaled group: enabled, and every child stays where it was", async () => {
    const doc = createDocument();
    const r1 = createRect({ name: "r1", transform: { x: 5, y: 0, rotation: 20, scaleX: 1, scaleY: 2 } });
    const r2 = createRect({ name: "r2", transform: { x: 0, y: 8, rotation: 0, scaleX: 1, scaleY: 1 } });
    const g = createGroup([r1, r2], { transform: { x: 50, y: 40, rotation: 30, scaleX: 1.5, scaleY: 1.5 } });
    doc.layers[0]!.children = [g];
    const fake = new FakeDocStore(doc);
    const selection = new Selection();
    const registry = new ActionRegistry();
    registerObjectActions(registry);
    selection.set([g.id]);
    const ungroup = registry.get("object.ungroup")!;
    const state = (): EditorState => ({ doc: fake.getSnapshot(), view: new ViewState().getSnapshot(), selection: selection.ids });
    expect(ungroup.enabled(state())).toBe(true);
    expect(ungroup.title?.(state())).toBeUndefined();
    const before = [r1, r2].map((r) => nodeWorldMatrix(doc, r.id));
    await ungroup.run({ store: fake as unknown as DocStore, view: new ViewState(), selection });
    expect(fake.doc.layers[0]!.children.map((n) => n.id)).toEqual([r1.id, r2.id]);
    [r1, r2].forEach((r, i) => {
      const now = nodeWorldMatrix(fake.doc, r.id);
      now.forEach((v, k) => expect(Math.abs(v - before[i]![k]!)).toBeLessThan(1e-9));
    });
  });

  it("Desagrupar a stretched group with a rotated rect: disabled, with the reason as tooltip", () => {
    const doc = createDocument();
    const r = createRect({ transform: { x: 0, y: 0, rotation: 30, scaleX: 1, scaleY: 1 } });
    const g = createGroup([r], { transform: { x: 0, y: 0, rotation: 0, scaleX: 2, scaleY: 1 } });
    doc.layers[0]!.children = [g];
    const fake = new FakeDocStore(doc);
    const registry = new ActionRegistry();
    registerObjectActions(registry);
    const state: EditorState = { doc: fake.getSnapshot(), view: new ViewState().getSnapshot(), selection: [g.id] };
    const ungroup = registry.get("object.ungroup")!;
    expect(ungroup.enabled(state)).toBe(false);
    expect(ungroup.title?.(state)).toBe(
      "No se puede desagrupar: el grupo está estirado y su contenido rotado. Enderezá el grupo primero.",
    );
  });

  it("Desagrupar a group and a group inside it: skips the inner one when ungrouping the outer made it unrepresentable", async () => {
    const doc = createDocument();
    const rect = createRect({ transform: { x: 0, y: 0, rotation: 30, scaleX: 1, scaleY: 1 } });
    const b = createGroup([rect], { transform: { x: 5, y: 5, rotation: 90, scaleX: 1, scaleY: 1 } });
    const a = createGroup([b], { transform: { x: 0, y: 0, rotation: 0, scaleX: 2, scaleY: 1 } });
    doc.layers[0]!.children = [a];
    const fake = new FakeDocStore(doc);
    const selection = new Selection();
    const registry = new ActionRegistry();
    registerObjectActions(registry);
    selection.set([a.id, b.id]);
    await registry.get("object.ungroup")!.run({ store: fake as unknown as DocStore, view: new ViewState(), selection });
    expect(fake.notices).toEqual([]);
    expect(fake.execs).toHaveLength(1);
    expect(findNode(fake.doc, a.id)).toBeNull();
    const inner = findNode(fake.doc, b.id)!;
    expect(inner.parent.id).toBe(fake.doc.layers[0]!.id);
    expect(inner.node.type === "group" && inner.node.children.map((n) => n.id)).toEqual([rect.id]);
    expect(findNode(fake.doc, rect.id)!.node.transform).toEqual(rect.transform);
  });

  it("Agrupar and the order actions act on a hidden selected object too", async () => {
    const { fake, selection, a, b, run } = setup();
    const [layer] = fake.doc.layers;
    fake.setDocument({ ...fake.doc, layers: [{ ...layer!, children: [{ ...layer!.children[0]!, visible: false }, ...layer!.children.slice(1)] }, ...fake.doc.layers.slice(1)] });
    selection.set([a.id]);
    await run("object.front");
    expect(fake.doc.layers[0]!.children.at(-1)!.id).toBe(a.id);
    selection.set([a.id, b.id]);
    await run("object.group");
    const group = fake.doc.layers[0]!.children.find((n) => n.type === "group") as GroupNode;
    expect(group.children.map((n) => n.id).sort()).toEqual([a.id, b.id].sort());
  });
});


describe("clipping masks", () => {
  it("Crear máscara de recorte: one exec labelled Máscara de recorte, the new clip group selected", async () => {
    const { fake, selection, a, b, run } = setup();
    selection.set([a.id, b.id]);
    await run("object.clip");
    expect(fake.execs).toHaveLength(1);
    expect(fake.execs[0]!.label).toBe("Máscara de recorte");
    const group = fake.doc.layers[0]!.children.find((n) => n.type === "group") as GroupNode;
    expect(group.clip).toBe(true);
    expect(group.children[0]!.id).toBe(b.id);
    expect(selection.ids).toEqual([group.id]);
  });

  it("Crear máscara de recorte keeps legacy fit:fill images in free mode (fit:keep) so they do not stretch", async () => {
    const doc = createDocument();
    const img = createImage("a1", { name: "foto", width: 20, height: 15, fit: "fill" });
    const rect = createRect({ name: "marco", width: 50, height: 50 });
    doc.layers[0]!.children = [img, rect];
    const fake = new FakeDocStore(doc);
    const selection = new Selection();
    const registry = new ActionRegistry();
    registerObjectActions(registry);
    selection.set([img.id, rect.id]);
    await registry.get("object.clip")!.run({ store: fake as unknown as DocStore, view: new ViewState(), selection });
    const clippedImg = findNode(fake.doc, img.id)!.node as ImageNode;
    expect(clippedImg.fit).toBe("keep");
  });

  it("is disabled with one object, or objects of two layers", () => {
    const { selection, a, d, action, state } = setup();
    selection.set([a.id]);
    expect(action("object.clip").enabled(state())).toBe(false);
    selection.set([a.id, d.id]);
    expect(action("object.clip").enabled(state())).toBe(false);
  });

  it("Soltar máscara: enabled only for a selected clip group; one exec, children selected", async () => {
    const { fake, selection, a, b, c, action, state, run } = setup();
    selection.set([a.id, b.id]);
    await run("object.clip");
    expect(action("object.releaseClip").enabled(state())).toBe(true);
    await run("object.releaseClip");
    expect(fake.execs.map((e) => e.label)).toEqual(["Máscara de recorte", "Soltar máscara"]);
    expect(fake.doc.layers[0]!.children.map((n) => n.id).sort()).toEqual([a.id, b.id, c.id].sort());
    expect(selection.ids.slice().sort()).toEqual([a.id, b.id].sort());
    expect(action("object.releaseClip").enabled(state())).toBe(false);
  });

  it("Soltar máscara is disabled for a plain group", async () => {
    const { selection, a, b, action, state, run } = setup();
    selection.set([a.id, b.id]);
    await run("object.group");
    expect(action("object.releaseClip").enabled(state())).toBe(false);
  });

  it("Ctrl+7 and Ctrl+Alt+7 find the actions by key and by code", () => {
    const { registry } = setup();
    const id = (init: KeyboardEventInit) => registry.byShortcut(new KeyboardEvent("keydown", init))?.id;
    expect(id({ key: "7", ctrlKey: true })).toBe("object.clip");
    expect(id({ key: "7", code: "Digit7", ctrlKey: true, altKey: true })).toBe("object.releaseClip");
    expect(id({ key: "‡", code: "Digit7", ctrlKey: true, altKey: true })).toBe("object.releaseClip");
    expect(id({ key: "&", code: "Digit7", ctrlKey: true })).toBe("object.clip");
  });
});

describe("Entrar al grupo", () => {
  it("goes inside the one selected group; needs exactly one group", async () => {
    const { fake, selection, a, action, run, state } = setup();
    selection.set([a.id]);
    expect(action("object.enter").enabled(state())).toBe(false);
    const g = createGroup([createRect({ name: "x" })]);
    await fake.exec([{ type: "createNode", parentId: fake.doc.layers[0]!.id, node: g } as Command], "Grupo");
    selection.set([g.id]);
    await run("object.enter");
    expect(selection.scope).toBe(g.id);
    expect(selection.ids).toEqual([]);
  });
});
