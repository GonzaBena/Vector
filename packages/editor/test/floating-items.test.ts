import { describe, expect, it, vi } from "vitest";
import {
  createDocument, createEllipse, createGroup, createImage, createLine, createPath, createRect, createReference, createText,
  nodeBounds, selectionBox, type SceneNode,
} from "@vector/core";
import { defaultRegistry } from "../src/App";
import { FileFlows } from "../src/actions/file";
import type { ActionContext, EditorState } from "../src/actions/registry";
import type { DocStore } from "../src/doc/doc-store";
import { Selection } from "../src/edit/selection";
import { measureFrame } from "../src/tools/types";
import type { ContextMenuEntry, ContextMenuItem } from "../src/ui/ContextMenu";
import { barItems, barKind, moreItems, selectionScreenBox } from "../src/ui/floating/items";
import { frameGeometry, ROTATE_RADIUS_PX } from "../src/view/handles";
import { ViewState } from "../src/view/view-state";
import { PX_PER_MM, Viewport } from "../src/view/viewport";
import { FakeDocStore } from "./fake-doc-store";
import { idleApi } from "./fake-hub";

const at = (x: number, y: number, rotation = 0) => ({ x, y, rotation, scaleX: 1, scaleY: 1 });
const box = { width: 20, height: 10 };

function setup(nodes: SceneNode[], ids = nodes.map((n) => n.id)) {
  const doc = createDocument();
  doc.layers[0]!.children = nodes;
  const store = new FakeDocStore(doc);
  const flows = new FileFlows(store as unknown as DocStore, idleApi);
  const registry = defaultRegistry(flows);
  const selection = new Selection();
  selection.set(ids);
  const ctx: ActionContext = { store: store as unknown as DocStore, view: new ViewState(), selection };
  const state: EditorState = { doc: store.getSnapshot(), view: ctx.view.getSnapshot(), selection: ids };
  const kind = barKind(doc, ids);
  return {
    doc, store, flows, selection, kind,
    items: () => barItems(kind!, registry, state, ctx, measureFrame),
    more: () => moreItems(kind!, registry, state, ctx, measureFrame),
  };
}
const labels = (entries: ContextMenuEntry[]) => entries.map((e) => (e.kind === "separator" ? "—" : e.label));

describe("barKind", () => {
  const kindOf = (...nodes: SceneNode[]) => setup(nodes).kind;
  it("names the bar of each selection", () => {
    expect(kindOf(createImage("a", box))).toBe("image");
    expect(kindOf(createText({ content: "Hola" }))).toBe("text");
    expect(kindOf(createText(), createText())).toBe("text");
    expect(kindOf(createRect(box))).toBe("shape");
    expect(kindOf(createEllipse(box))).toBe("shape");
    expect(kindOf(createLine())).toBe("shape");
    expect(kindOf(createPath())).toBe("shape");
    expect(kindOf(createGroup([createRect(box)]))).toBe("group");
    expect(kindOf(createGroup([createRect(box)], { clip: true }))).toBe("clip");
    expect(kindOf(createRect(box), createRect(box))).toBe("multi");
    expect(kindOf(createRect(box), createText())).toBe("multi");
    expect(kindOf(createReference("a", box))).toBe("other");
  });
  it("is null with nothing selected or everything hidden", () => {
    expect(kindOf()).toBeNull();
    expect(kindOf(createRect({ ...box, visible: false }))).toBeNull();
    const inner = createRect(box);
    expect(setup([createGroup([inner], { visible: false })], [inner.id]).kind).toBeNull();
  });
});

describe("barItems", () => {
  it("an image: trace, remove the background, replace", async () => {
    const { items, flows } = setup([createImage("a", box)]);
    expect(items().map((i) => i.label)).toEqual(["Calcar…", "Quitar fondo…", "Reemplazar…"]);
    const show = vi.spyOn(flows, "show");
    items()[0]!.run!();
    await vi.waitFor(() => expect(show).toHaveBeenCalledWith({ kind: "imageTrace" }));
  });
  it("groups, clipping masks, shapes and several objects", () => {
    expect(setup([createGroup([createRect(box)])]).items().map((i) => i.label)).toEqual(["Desagrupar", "Entrar"]);
    expect(setup([createGroup([createRect(box)], { clip: true })]).items().map((i) => i.label)).toEqual(["Soltar máscara", "Entrar"]);
    expect(setup([createRect(box)]).items().map((i) => i.label)).toEqual(["A trayecto"]);
    expect(setup([createRect(box), createRect(box)]).items().map((i) => i.label)).toEqual(["Agrupar", "Alinear", "Unir", "Recorte"]);
    expect(setup([createText()]).items()).toEqual([]);
  });
  it("disables what the selection cannot do", () => {
    const [a, b] = [createRect(box), createRect(box)];
    const apart = setup([createGroup([a]), createGroup([b])], [a.id, b.id]).items();
    expect(apart.find((i) => i.label === "Agrupar")!.disabled).toBe(true);
    const mixed = setup([createImage("a", box), createRect(box)]).items();
    expect(mixed.find((i) => i.label === "Unir")!.disabled).toBe(true);
    expect(mixed.find((i) => i.label === "Agrupar")!.disabled).toBe(false);
  });
  it("Alinear moves the objects in one undo step", async () => {
    const [a, b] = [createRect({ ...box, transform: at(10, 0) }), createRect({ ...box, transform: at(50, 40) })];
    const { items, store } = setup([a, b]);
    const menu = items().find((i) => i.label === "Alinear")!.menu as ContextMenuItem[];
    expect(menu).toHaveLength(6);
    menu.find((m) => m.label === "Alinear a la izquierda")!.run!();
    await vi.waitFor(() => expect(store.execs).toHaveLength(1));
    expect(nodeBounds(store.doc, a.id)!.x).toBeCloseTo(10);
    expect(nodeBounds(store.doc, b.id)!.x).toBeCloseTo(10);
  });
});

describe("moreItems", () => {
  it("has what every object shares", () => {
    expect(labels(setup([createRect(box)]).more())).toEqual(["Duplicar", "Ordenar", "Efectos", "Bloquear", "—", "Eliminar"]);
  });
  it("several texts can also be grouped and aligned", () => {
    expect(labels(setup([createText(), createText()]).more()).slice(0, 4)).toEqual(["Agrupar", "Alinear", "—", "Duplicar"]);
    expect(labels(setup([createText()]).more())[0]).toBe("Duplicar");
  });
});

describe("selectionScreenBox", () => {
  it("wraps what is seen: a rotated object, or one in a rotated group", () => {
    const size = { width: 40, height: 20 };
    const vp = new Viewport();
    const turned = createRect({ ...size, transform: at(100, 50, 90) });
    const inner = createRect(size);
    const cases: [SceneNode, string][] = [
      [turned, turned.id],
      [createGroup([inner], { transform: at(100, 50, 90) }), inner.id],
    ];
    for (const [node, id] of cases) {
      const { doc } = setup([node], [id]);
      const b = selectionScreenBox(doc, [id], vp, measureFrame)!;
      const seen = nodeBounds(doc, id)!;
      expect(b.width).toBeCloseTo(20 * PX_PER_MM);
      expect(b.height).toBeCloseTo(40 * PX_PER_MM);
      expect(b.x).toBeCloseTo(seen.x * PX_PER_MM);
      expect(b.y).toBeCloseTo(seen.y * PX_PER_MM);
    }
  });

  it("takes in the rotation circle, above or (turned 180°) below, so the bar never covers it", () => {
    const vp = new Viewport();
    for (const rotation of [0, 180]) {
      const r = createRect({ width: 40, height: 20, transform: at(100, 50, rotation) });
      const { doc } = setup([r]);
      const b = selectionScreenBox(doc, [r.id], vp, measureFrame)!;
      const { rotate } = frameGeometry(selectionBox(doc, [r.id], measureFrame)!, vp);
      expect(b.y).toBeLessThanOrEqual(rotate.y - ROTATE_RADIUS_PX);
      expect(b.y + b.height).toBeGreaterThanOrEqual(rotate.y + ROTATE_RADIUS_PX);
      expect(b.width).toBeCloseTo(40 * PX_PER_MM);
    }
  });
});
