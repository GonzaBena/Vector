import { describe, expect, it } from "vitest";
import {
  applyCommand,
  applyToPoint,
  createGroup,
  nodeWorldMatrix,
  selectionBox,
  createDocument,
  createLine,
  createRect,
  createText,
  findNode,
  type Command,
  type Point,
  type RectNode,
  type TextNode,
  type VectorDocument,
} from "@vector/core";
import { registerEditActions } from "../src/actions/edit";
import { ActionRegistry, type ActionContext, type EditorState } from "../src/actions/registry";
import type { DocStore, Notice } from "../src/doc/doc-store";
import { FakeDocStore } from "./fake-doc-store";
import { Selection } from "../src/edit/selection";
import { HubError, type HubClient } from "../src/net/hub-client";
import { DocStore as RealDocStore } from "../src/doc/doc-store";
import { Snapper } from "../src/edit/snapper";
import { selectTool } from "../src/tools/select";
import type { Overlay, ToolContext, ToolPointer } from "../src/tools/types";
import { drawOverlay } from "../src/view/draw";
import { ROTATE_CURSOR } from "../src/view/cursors";
import { frameGeometry } from "../src/view/handles";
import { ViewState } from "../src/view/view-state";
import { FakeHub } from "./fake-hub";
import { recordingContext } from "./recording-ctx";

/** Two 10×10 mm rects at (0,0) and (20,0); viewport at zoom 1 with the page origin at the canvas' corner. */
function setup() {
  const doc = createDocument();
  const a = createRect({ name: "a" });
  const b = createRect({ name: "b", transform: { x: 20, y: 0, rotation: 0, scaleX: 1, scaleY: 1 } });
  doc.layers[0]!.children = [a, b];
  const fake = new FakeDocStore(doc);
  const store = fake as unknown as DocStore;
  const view = new ViewState();
  const viewport = view.viewport;
  viewport.setSize(1000, 800);
  const selection = new Selection();
  const overlays: (Overlay | null)[] = [];
  const measureText = (n: { width: number; height: number }) => ({ x: 0, y: 0, width: n.width, height: n.height });
  const ctx: ToolContext = {
    store,
    viewport,
    selection,
    setOverlay: (o) => overlays.push(o),
    measureText,
    snapper: (exclude) => new Snapper(store.getSnapshot().document!, exclude, viewport, view.getSnapshot(), measureText),
  };
  /** A pointer at page point `page` (mm). */
  const at = (page: Point, mods: Partial<ToolPointer> = {}): ToolPointer => ({
    page,
    screen: viewport.toScreen(page),
    shift: false,
    alt: false,
    ctrl: false,
    button: 0,
    ...mods,
  });
  const registry = new ActionRegistry();
  registerEditActions(registry);
  const actx: ActionContext = { store, view, selection };
  const state = (): EditorState => ({ doc: fake.getSnapshot(), view: view.getSnapshot(), selection: selection.ids });
  const action = (init: KeyboardEventInit) => registry.byShortcut(new KeyboardEvent("keydown", init));
  const rect = (id: string) => findNode(fake.doc, id)!.node as RectNode;
  return { fake, ctx, selection, overlays, at, a, b, actx, state, action, rect, viewport };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("select tool: move", () => {
  it("dragging a rect from (5,5) to (15,5) previews every move and sends one Mover with the rect 10 mm right", async () => {
    const { fake, ctx, at, a, selection, rect } = setup();
    const tool = selectTool();
    tool.onPointerDown(at({ x: 5, y: 5 }), ctx);
    expect(selection.ids).toEqual([a.id]);
    tool.onPointerMove(at({ x: 8, y: 5 }), ctx);
    tool.onPointerMove(at({ x: 12, y: 5 }), ctx);
    tool.onPointerMove(at({ x: 15, y: 5 }), ctx);
    tool.onPointerUp(at({ x: 15, y: 5 }), ctx);
    await tick();
    expect(fake.previews.filter((p) => p !== null).length).toBeGreaterThanOrEqual(2);
    expect(fake.execs).toHaveLength(1);
    expect(fake.execs[0]!.label).toBe("Mover");
    expect(rect(a.id).transform.x).toBeCloseTo(10, 9);
    expect(rect(a.id).transform.y).toBeCloseTo(0, 9);
  });

  it("Shift+drag from (5,5) to (15,7) moves only along X", async () => {
    const { fake, ctx, at, a, rect } = setup();
    const tool = selectTool();
    tool.onPointerDown(at({ x: 5, y: 5 }, { shift: true }), ctx);
    tool.onPointerMove(at({ x: 15, y: 7 }, { shift: true }), ctx);
    tool.onPointerUp(at({ x: 15, y: 7 }, { shift: true }), ctx);
    await tick();
    expect(fake.execs).toHaveLength(1);
    expect(rect(a.id).transform.x).toBeCloseTo(10, 9);
    expect(rect(a.id).transform.y).toBe(0);
  });

  it("while dragging, the overlay shows the measures label", () => {
    const { ctx, at, overlays } = setup();
    const tool = selectTool();
    tool.onPointerDown(at({ x: 5, y: 5 }), ctx);
    tool.onPointerMove(at({ x: 15, y: 5 }), ctx);
    expect(overlays.at(-1)?.label).toBe("10 × 10 mm");
    tool.onPointerUp(at({ x: 15, y: 5 }), ctx);
    expect(overlays.at(-1)).toBeNull();
  });

  it("Esc halfway through a drag clears the preview and sends nothing", async () => {
    const { fake, ctx, at } = setup();
    const tool = selectTool();
    tool.onPointerDown(at({ x: 5, y: 5 }), ctx);
    tool.onPointerMove(at({ x: 10, y: 5 }), ctx);
    expect(tool.onKey!(new KeyboardEvent("keydown", { key: "Escape" }), ctx)).toBe(true);
    expect(fake.previews.at(-1)).toBeNull();
    tool.onPointerMove(at({ x: 12, y: 5 }), ctx);
    tool.onPointerUp(at({ x: 12, y: 5 }), ctx);
    await tick();
    expect(fake.execs).toHaveLength(0);
    expect(fake.previews.at(-1)).toBeNull();
    // Without a drag, Esc is not the tool's (Deseleccionar gets it).
    expect(tool.onKey!(new KeyboardEvent("keydown", { key: "Escape" }), ctx)).toBe(false);
  });

  it("a document where the dragged rect no longer exists cancels the drag with a notice", async () => {
    const { fake, ctx, at, a } = setup();
    const tool = selectTool();
    tool.onPointerDown(at({ x: 5, y: 5 }), ctx);
    tool.onPointerMove(at({ x: 10, y: 5 }), ctx);
    fake.setDocument(applyCommand(fake.doc, { type: "deleteNode", id: a.id }).doc);
    expect(fake.previews.at(-1)).toBeNull();
    expect(fake.notices).toContainEqual(expect.objectContaining({ kind: "error", message: "El objeto ya no existe" }));
    tool.onPointerMove(at({ x: 12, y: 5 }), ctx);
    tool.onPointerUp(at({ x: 12, y: 5 }), ctx);
    await tick();
    expect(fake.execs).toHaveLength(0);
    expect(fake.previews.at(-1)).toBeNull();
  });
});

describe("select tool: covered selection", () => {
  /** Rect `back` (0,0 10×10) selected, rect `front` (5,0 10×10) on top of its right half. */
  function covered() {
    const t = setup();
    const front = createRect({ name: "front", transform: { x: 5, y: 0, rotation: 0, scaleX: 1, scaleY: 1 } });
    t.fake.doc.layers[0]!.children = [t.a, front];
    t.selection.set([t.a.id]);
    return { ...t, front };
  }

  it("dragging from where the selected rect is covered moves the selected rect, not the one on top", async () => {
    const { fake, ctx, at, a, front, selection, rect } = covered();
    const tool = selectTool();
    tool.onPointerDown(at({ x: 7, y: 5 }), ctx);
    expect(selection.ids).toEqual([a.id]);
    tool.onPointerMove(at({ x: 12, y: 5 }), ctx);
    tool.onPointerUp(at({ x: 12, y: 5 }), ctx);
    await tick();
    expect(fake.execs).toHaveLength(1);
    expect(rect(a.id).transform.x).toBeCloseTo(5, 9);
    expect(rect(front.id).transform.x).toBe(5);
    expect(selection.ids).toEqual([a.id]);
  });

  it("a click (no drag) there still selects the rect on top", () => {
    const { ctx, at, front, selection } = covered();
    const tool = selectTool();
    tool.onPointerDown(at({ x: 7, y: 5 }), ctx);
    tool.onPointerUp(at({ x: 7, y: 5 }), ctx);
    expect(selection.ids).toEqual([front.id]);
  });

  it("dragging the rect on top where the selected one is not under the cursor moves the one on top", async () => {
    const { fake, ctx, at, front, selection, rect } = covered();
    const tool = selectTool();
    tool.onPointerDown(at({ x: 13, y: 5 }), ctx);
    expect(selection.ids).toEqual([front.id]);
    tool.onPointerMove(at({ x: 23, y: 5 }), ctx);
    tool.onPointerUp(at({ x: 23, y: 5 }), ctx);
    await tick();
    expect(fake.execs).toHaveLength(1);
    expect(rect(front.id).transform.x).toBeCloseTo(15, 9);
  });
});

describe("select tool: snapping", () => {
  const mm = (s: ReturnType<typeof setup>, px: number) => px / s.viewport.pxPerMm();

  it("a move ending 2 px from another object's edge aligns the edges exactly and shows an x guide", async () => {
    const s = setup();
    s.selection.set([s.a.id]);
    const tool = selectTool();
    // a's left edge would end at 20 - 2 px, 2 px short of b's left edge.
    const end = { x: 5 + 20 - mm(s, 2), y: 5 };
    tool.onPointerDown(s.at({ x: 5, y: 5 }), s.ctx);
    tool.onPointerMove(s.at(end), s.ctx);
    expect(s.overlays.some((o) => o?.guides?.some((g) => g.axis === "x" && g.at === 20))).toBe(true);
    tool.onPointerUp(s.at(end), s.ctx);
    await tick();
    expect(s.rect(s.a.id).transform.x).toBeCloseTo(20, 9);
  });

  it("Ctrl while dragging disables snapping", async () => {
    const s = setup();
    s.selection.set([s.a.id]);
    const tool = selectTool();
    const end = { x: 5 + 20 - mm(s, 2), y: 5 };
    tool.onPointerDown(s.at({ x: 5, y: 5 }), s.ctx);
    tool.onPointerMove(s.at(end, { ctrl: true }), s.ctx);
    tool.onPointerUp(s.at(end, { ctrl: true }), s.ctx);
    await tick();
    expect(s.rect(s.a.id).transform.x).toBeCloseTo(20 - mm(s, 2), 9);
  });

  it("a two-object move snaps the union box and moves both by the same delta", async () => {
    const s = setup();
    s.selection.set([s.a.id, s.b.id]);
    const tool = selectTool();
    // The union is 0..30; its right edge would end 2 px short of the page center (105).
    const end = { x: 5 + 75 - mm(s, 2), y: 5 };
    tool.onPointerDown(s.at({ x: 5, y: 5 }), s.ctx);
    tool.onPointerMove(s.at(end), s.ctx);
    tool.onPointerUp(s.at(end), s.ctx);
    await tick();
    expect(s.rect(s.a.id).transform.x).toBeCloseTo(75, 9);
    expect(s.rect(s.b.id).transform.x).toBeCloseTo(95, 9);
  });

  it("Esc during a snapped drag clears the preview and the overlay and sends nothing", () => {
    const s = setup();
    s.selection.set([s.a.id]);
    const tool = selectTool();
    const end = { x: 5 + 20 - mm(s, 2), y: 5 };
    tool.onPointerDown(s.at({ x: 5, y: 5 }), s.ctx);
    tool.onPointerMove(s.at(end), s.ctx);
    expect(s.overlays.at(-1)?.guides?.length).toBeGreaterThan(0);
    expect(tool.onKey!(new KeyboardEvent("keydown", { key: "Escape" }), s.ctx)).toBe(true);
    expect(s.fake.previews.at(-1)).toBeNull();
    expect(s.overlays.at(-1)).toBeNull();
    expect(s.fake.execs).toHaveLength(0);
  });

  it("a side-handle resize shows no guide for the axis it does not change", () => {
    const s = setup();
    s.selection.set([s.a.id]);
    const tool = selectTool();
    // A third rect at y = 50: the handle's y would snap to its top, which a's box never reaches.
    const c = createRect({ name: "c", transform: { x: 100, y: 50, rotation: 0, scaleX: 1, scaleY: 1 } });
    const doc = structuredClone(s.fake.doc);
    doc.layers[0]!.children.push(c);
    s.fake.setDocument(doc);
    // e handle at (10,5): x lands on b's left edge (20).
    const end = { x: 20 - mm(s, 2), y: 50 + mm(s, 1) };
    tool.onPointerDown(s.at({ x: 10, y: 5 }), s.ctx);
    tool.onPointerMove(s.at(end), s.ctx);
    expect(s.overlays.at(-1)?.guides).toEqual([{ axis: "x", at: 20 }]);
  });

  it("resizing snaps the dragged handle's point", async () => {
    const s = setup();
    s.selection.set([s.a.id]);
    const tool = selectTool();
    // se handle of a at (10,10); b's left edge is x = 20: drop 2 px short of it.
    const end = { x: 20 - mm(s, 2), y: 10 };
    tool.onPointerDown(s.at({ x: 10, y: 10 }), s.ctx);
    tool.onPointerMove(s.at(end), s.ctx);
    tool.onPointerUp(s.at(end), s.ctx);
    await tick();
    expect(s.rect(s.a.id).width).toBeCloseTo(20, 9);
  });
});

describe("select tool: clicks and marquee", () => {
  it("click selects, Shift+click adds and removes, a click on empty space deselects", () => {
    const { ctx, at, a, b, selection } = setup();
    const tool = selectTool();
    const click = (p: Point, shift = false) => {
      tool.onPointerDown(at(p, { shift }), ctx);
      tool.onPointerUp(at(p, { shift }), ctx);
    };
    click({ x: 5, y: 5 });
    expect(selection.ids).toEqual([a.id]);
    click({ x: 25, y: 5 }, true);
    expect(selection.ids).toEqual([a.id, b.id]);
    click({ x: 5, y: 5 }, true);
    expect(selection.ids).toEqual([b.id]);
    click({ x: 100, y: 100 });
    expect(selection.ids).toEqual([]);
  });

  it("a box around two rects selects both", () => {
    const { ctx, at, a, b, selection, overlays } = setup();
    const tool = selectTool();
    tool.onPointerDown(at({ x: -5, y: -5 }), ctx);
    tool.onPointerMove(at({ x: 20, y: 10 }), ctx);
    expect(overlays.at(-1)?.marquee).toBeDefined();
    tool.onPointerMove(at({ x: 40, y: 20 }), ctx);
    tool.onPointerUp(at({ x: 40, y: 20 }), ctx);
    expect(selection.ids).toEqual([a.id, b.id]);
    expect(overlays.at(-1)).toBeNull();
  });

  it("a rect in a locked layer: a click selects nothing, Ctrl+A leaves it out, Supr with nothing selected sends nothing", async () => {
    const { fake, ctx, at, b, selection, action, actx, state } = setup();
    // `a` (at 0,0) moves to a locked layer; `b` stays.
    const [layer] = fake.doc.layers;
    fake.setDocument({
      ...fake.doc,
      layers: [
        { ...layer!, children: [layer!.children[1]!] },
        { ...layer!, id: "locked", locked: true, children: [layer!.children[0]!] },
      ],
    });
    const tool = selectTool();
    tool.onPointerDown(at({ x: 5, y: 5 }), ctx);
    tool.onPointerUp(at({ x: 5, y: 5 }), ctx);
    expect(selection.ids).toEqual([]);

    const selectAll = action({ key: "a", code: "KeyA", ctrlKey: true })!;
    expect(selectAll.id).toBe("edit.selectAll");
    await selectAll.run(actx);
    expect(selection.ids).toEqual([b.id]);

    selection.clear();
    const del = action({ key: "Delete", code: "Delete" })!;
    expect(del.id).toBe("edit.delete");
    expect(del.enabled(state())).toBe(false);
    await del.run(actx);
    await tick();
    expect(fake.execs).toHaveLength(0);
  });
});

describe("hidden objects", () => {
  /** `a` hidden; `b` as usual. */
  const hiddenA = () => {
    const t = setup();
    const [layer] = t.fake.doc.layers;
    t.fake.setDocument({
      ...t.fake.doc,
      layers: [{ ...layer!, children: [{ ...layer!.children[0]!, visible: false }, layer!.children[1]!] }],
    });
    return t;
  };

  it("a canvas click, the marquee and Ctrl+A don't pick a hidden object", async () => {
    const { ctx, at, b, selection, action, actx } = hiddenA();
    const tool = selectTool();
    tool.onPointerDown(at({ x: 5, y: 5 }), ctx);
    tool.onPointerUp(at({ x: 5, y: 5 }), ctx);
    expect(selection.ids).toEqual([]);
    tool.onPointerDown(at({ x: -5, y: -5 }), ctx);
    tool.onPointerMove(at({ x: 40, y: 20 }), ctx);
    tool.onPointerUp(at({ x: 40, y: 20 }), ctx);
    expect(selection.ids).toEqual([b.id]);
    selection.clear();
    await action({ key: "a", code: "KeyA", ctrlKey: true })!.run(actx);
    expect(selection.ids).toEqual([b.id]);
  });

  it("Supr deletes a hidden selected object, and an arrow nudges it", async () => {
    const { fake, a, selection, action, actx, state, rect } = hiddenA();
    selection.set([a.id]);
    const nudge = action({ key: "ArrowRight", code: "ArrowRight" })!;
    expect(nudge.enabled(state())).toBe(true);
    await nudge.run(actx);
    expect(rect(a.id).transform.x).toBeCloseTo(0.5, 9);
    await action({ key: "Delete", code: "Delete" })!.run(actx);
    await tick();
    expect(fake.execs.map((e) => e.label)).toEqual(["Mover", "Eliminar"]);
    expect(findNode(fake.doc, a.id)).toBeNull();
  });

  it("dragging a selected object's handle keeps working when it gets hidden meanwhile", async () => {
    const { fake, ctx, at, a, selection } = setup();
    selection.set([a.id]);
    const tool = selectTool();
    tool.onPointerDown(at({ x: 10, y: 10 }), ctx);
    tool.onPointerMove(at({ x: 15, y: 12 }), ctx);
    const [layer] = fake.doc.layers;
    fake.setDocument({ ...fake.doc, layers: [{ ...layer!, children: [{ ...layer!.children[0]!, visible: false }, layer!.children[1]!] }] });
    tool.onPointerMove(at({ x: 20, y: 15 }), ctx);
    tool.onPointerUp(at({ x: 20, y: 15 }), ctx);
    await tick();
    expect(fake.execs.map((e) => e.label)).toEqual(["Escalar"]);
    expect(fake.notices).toEqual([]);
  });
});

describe("select tool: handles", () => {
  it("dragging the se handle resizes (Escalar)", async () => {
    const { fake, ctx, at, a, selection, rect } = setup();
    selection.set([a.id]);
    const tool = selectTool();
    tool.onPointerDown(at({ x: 10, y: 10 }), ctx);
    tool.onPointerMove(at({ x: 20, y: 15 }), ctx);
    tool.onPointerUp(at({ x: 20, y: 15 }), ctx);
    await tick();
    expect(fake.execs.map((e) => e.label)).toEqual(["Escalar"]);
    expect(rect(a.id).width).toBeCloseTo(20, 9);
    expect(rect(a.id).height).toBeCloseTo(15, 9);
  });

  it("dragging the circle above the n handle rotates around the box's center (Rotar); Shift snaps to 15°", async () => {
    const { fake, ctx, at, a, selection, rect, viewport, overlays } = setup();
    selection.set([a.id]);
    const tool = selectTool();
    // The circle sits 20 px above the n handle (5, 0).
    const knob = { x: 5, y: -20 / viewport.pxPerMm() };
    tool.onPointerDown(at(knob), ctx);
    // Straight right of the center (5,5): a quarter turn clockwise.
    tool.onPointerMove(at({ x: 20, y: 5 }), ctx);
    expect(overlays.at(-1)?.label).toBe("90°");
    tool.onPointerUp(at({ x: 20, y: 5 }), ctx);
    await tick();
    expect(fake.execs.map((e) => e.label)).toEqual(["Rotar"]);
    expect(rect(a.id).transform.rotation).toBeCloseTo(90, 6);

    // Now the circle is right of the box: 40° more with Shift is 130°, snapped to 135°.
    const knob2 = { x: 10 + 20 / viewport.pxPerMm(), y: 5 };
    const t = (40 * Math.PI) / 180;
    const to = { x: 5 + 10 * Math.cos(t), y: 5 + 10 * Math.sin(t) };
    tool.onPointerDown(at(knob2, { shift: true }), ctx);
    tool.onPointerMove(at(to, { shift: true }), ctx);
    expect(overlays.at(-1)?.label).toBe("135°");
    tool.onPointerUp(at(to, { shift: true }), ctx);
    await tick();
    expect(rect(a.id).transform.rotation).toBeCloseTo(135, 6);
  });
});

describe("edit actions", () => {
  it("→ with a rect selected sends one Mover with the rect 0,5 mm right; Shift+→ 5 mm", async () => {
    const { fake, a, selection, action, actx, rect } = setup();
    selection.set([a.id]);
    const right = action({ key: "ArrowRight", code: "ArrowRight" })!;
    await right.run(actx);
    await tick();
    expect(fake.execs).toHaveLength(1);
    expect(fake.execs[0]!.label).toBe("Mover");
    expect(rect(a.id).transform.x).toBeCloseTo(0.5, 9);
    await action({ key: "ArrowDown", code: "ArrowDown", shiftKey: true })!.run(actx);
    await tick();
    expect(rect(a.id).transform.y).toBeCloseTo(5, 9);
  });

  it("Duplicar selects the copies", async () => {
    const { fake, a, selection, action, actx } = setup();
    selection.set([a.id]);
    await action({ key: "d", code: "KeyD", ctrlKey: true })!.run(actx);
    await tick();
    expect(fake.execs.map((e) => e.label)).toEqual(["Duplicar"]);
    expect(selection.ids).toHaveLength(1);
    expect(selection.ids[0]).not.toBe(a.id);
    expect(findNode(fake.doc, selection.ids[0]!)).not.toBeNull();
  });
});

describe("select tool: cancelled and deferred commits", () => {
  it("a pointercancel mid-drag clears the preview and sends nothing", async () => {
    const { fake, ctx, at, overlays } = setup();
    const tool = selectTool();
    tool.onPointerDown(at({ x: 5, y: 5 }), ctx);
    tool.onPointerMove(at({ x: 10, y: 5 }), ctx);
    tool.onPointerCancel!(ctx);
    expect(fake.previews.at(-1)).toBeNull();
    expect(overlays.at(-1)).toBeNull();
    tool.onPointerUp(at({ x: 12, y: 5 }), ctx);
    await tick();
    expect(fake.execs).toHaveLength(0);
  });

  it("a node locked while the commit waits behind another edit is not moved", async () => {
    const { fake, ctx, at, a, b, selection, action, actx, rect } = setup();
    // An arrow nudge of b is in flight…
    let release!: () => void;
    fake.hold = new Promise<void>((r) => (release = r));
    selection.set([b.id]);
    void action({ key: "ArrowRight", code: "ArrowRight" })!.run(actx);
    await tick();
    expect(fake.execs).toHaveLength(1);
    // …while a is dragged and released: its commit waits.
    const tool = selectTool();
    tool.onPointerDown(at({ x: 5, y: 5 }), ctx);
    tool.onPointerMove(at({ x: 15, y: 5 }), ctx);
    tool.onPointerUp(at({ x: 15, y: 5 }), ctx);
    // An MCP edit locks a meanwhile.
    fake.setDocument(applyCommand(fake.doc, { type: "updateNode", id: a.id, patch: { locked: true } }).doc);
    release();
    await tick();
    await tick();
    expect(fake.execs.map((e) => e.label)).toEqual(["Mover"]); // only the nudge
    expect(rect(a.id).transform.x).toBe(0);
    expect(fake.preview).toBeNull();
    expect(fake.previews.at(-1)).toBeNull();
    expect(fake.notices).toContainEqual(expect.objectContaining({ kind: "error", message: "El objeto se bloqueó" }));
  });

  it("an object deleted while the commit waits: nothing is sent, El objeto ya no existe", async () => {
    const { fake, ctx, at, a, b, selection, action, actx } = setup();
    let release!: () => void;
    fake.hold = new Promise<void>((r) => (release = r));
    selection.set([b.id]);
    void action({ key: "ArrowRight", code: "ArrowRight" })!.run(actx);
    await tick();
    const tool = selectTool();
    tool.onPointerDown(at({ x: 5, y: 5 }), ctx);
    tool.onPointerMove(at({ x: 15, y: 5 }), ctx);
    tool.onPointerUp(at({ x: 15, y: 5 }), ctx);
    fake.setDocument(applyCommand(fake.doc, { type: "deleteNode", id: a.id }).doc);
    release();
    await tick();
    await tick();
    expect(fake.execs).toHaveLength(1);
    expect(fake.previews.at(-1)).toBeNull();
    expect(fake.notices).toContainEqual(expect.objectContaining({ kind: "error", message: "El objeto ya no existe" }));
  });

  it("a failed commit (HUB_UNAVAILABLE) clears the preview, says so and is not re-sent", async () => {
    const hub = new FakeHub();
    hub.document.layers[0]!.children = [createRect()];
    const store = new RealDocStore(hub as unknown as HubClient);
    await store.open(hub.path);
    const notices: Notice[] = [];
    store.onNotice((n) => notices.push(n));
    const request = hub.request.bind(hub);
    hub.request = <T,>(op: Record<string, unknown>): Promise<T> => {
      if (op.op === "commands") {
        hub.requests.push(op);
        return Promise.reject(new HubError("HUB_UNAVAILABLE"));
      }
      return request<T>(op);
    };
    const { ctx, at } = setup();
    const real = { ...ctx, store };
    const tool = selectTool();
    tool.onPointerDown(at({ x: 5, y: 5 }), real);
    tool.onPointerMove(at({ x: 15, y: 5 }), real);
    expect(store.getSnapshot().preview).not.toBeNull();
    tool.onPointerUp(at({ x: 15, y: 5 }), real);
    await tick();
    await tick();
    expect(store.getSnapshot().preview).toBeNull();
    expect(notices).toContainEqual(expect.objectContaining({ kind: "error", code: "HUB_UNAVAILABLE" }));
    await tick();
    expect(hub.requests.filter((r) => r.op === "commands")).toHaveLength(1);
  });
});

describe("select tool: a rotated rect inside a translated, rotated group", () => {
  function rotated() {
    const env = setup();
    const r = createRect({ width: 20, height: 10, transform: { x: 5, y: 5, rotation: 30, scaleX: 1, scaleY: 1 } });
    const g = createGroup([r], { transform: { x: 60, y: 40, rotation: 20, scaleX: 1, scaleY: 1 } });
    env.fake.setDocument({ ...env.fake.doc, layers: [{ ...env.fake.doc.layers[0]!, children: [g] }] });
    env.selection.set([r.id]);
    return { ...env, r };
  }
  const corner = (doc: VectorDocument, id: string, u: number, v: number) => {
    const n = findNode(doc, id)!.node as RectNode;
    return applyToPoint(nodeWorldMatrix(doc, id), { x: u * n.width, y: v * n.height });
  };

  it("places the outline and handles through the node's world matrix", () => {
    const { fake, r, viewport } = rotated();
    const sel = selectionBox(fake.doc, [r.id])!;
    expect(sel.rotation).toBeCloseTo(50, 9);
    const g = frameGeometry(sel, viewport);
    const se = viewport.toScreen(applyToPoint(sel.matrix, { x: sel.box.x + sel.box.width, y: sel.box.y + sel.box.height }));
    const h = g.handles.find((x) => x.handle === "se")!.at;
    expect(h.x).toBeCloseTo(se.x, 9);
    expect(h.y).toBeCloseTo(se.y, 9);
    const nw = viewport.toScreen(corner(fake.doc, r.id, 0, 0));
    const ctx = recordingContext();
    drawOverlay(ctx, { selection: sel }, viewport);
    const move = ctx.calls.find((c) => c.name === "moveTo")!.args as number[];
    expect(move[0]).toBeCloseTo(nw.x, 9);
    expect(move[1]).toBeCloseTo(nw.y, 9);
  });

  it("dragging the se handle to P puts that corner at P; with Alt the opposite corner mirrors it", async () => {
    for (const alt of [false, true]) {
      const { fake, ctx, at, r, viewport } = rotated();
      const tool = selectTool();
      const from = corner(fake.doc, r.id, 1, 1);
      const nwBefore = corner(fake.doc, r.id, 0, 0);
      const P = { x: from.x + 6, y: from.y + 4 };
      // Press exactly on the handle (screen and page agree).
      tool.onPointerDown(at(viewport.toPage(viewport.toScreen(from)), { alt }), ctx);
      tool.onPointerMove(at(P, { alt }), ctx);
      tool.onPointerUp(at(P, { alt }), ctx);
      await tick();
      expect(fake.execs.map((e) => e.label)).toEqual(["Escalar"]);
      const se = corner(fake.doc, r.id, 1, 1);
      expect(se.x).toBeCloseTo(P.x, 6);
      expect(se.y).toBeCloseTo(P.y, 6);
      const nw = corner(fake.doc, r.id, 0, 0);
      if (alt) {
        expect(nw.x).toBeCloseTo(nwBefore.x - 6, 6);
        expect(nw.y).toBeCloseTo(nwBefore.y - 4, 6);
      } else {
        expect(nw.x).toBeCloseTo(nwBefore.x, 6);
        expect(nw.y).toBeCloseTo(nwBefore.y, 6);
      }
    }
  });
});

describe("select tool: cursors", () => {
  /** The hover cursor with the pointer at page point `page` (no button down). */
  const hover = (tool: ReturnType<typeof selectTool>, env: ReturnType<typeof setup>, page: Point) =>
    tool.cursorAt!({ screen: env.viewport.toScreen(page), alt: false }, env.ctx);

  it("over the se handle nwse, inside the selection move, outside default; nothing selected is default", () => {
    const env = setup();
    const tool = selectTool();
    expect(hover(tool, env, { x: 5, y: 5 })).toBe("default");
    env.selection.set([env.a.id]);
    expect(hover(tool, env, { x: 10, y: 10 })).toBe("nwse-resize");
    expect(hover(tool, env, { x: 10, y: 5 })).toBe("ew-resize");
    expect(hover(tool, env, { x: 5, y: 5 })).toBe("move");
    expect(hover(tool, env, { x: 50, y: 50 })).toBe("default");
    // The other, unselected rect: default too (no hitTest on hover).
    expect(hover(tool, env, { x: 25, y: 5 })).toBe("default");
  });

  it("over the rotation circle the rotate cursor", () => {
    const env = setup();
    env.selection.set([env.a.id]);
    const tool = selectTool();
    expect(hover(tool, env, { x: 5, y: -20 / env.viewport.pxPerMm() })).toBe(ROTATE_CURSOR);
  });

  it("a line's flat box still shows move along it", () => {
    const env = setup();
    const flat = createRect({ width: 30, height: 0, transform: { x: 0, y: 40, rotation: 0, scaleX: 1, scaleY: 1 } });
    env.fake.setDocument({ ...env.fake.doc, layers: [{ ...env.fake.doc.layers[0]!, children: [flat] }] });
    env.selection.set([flat.id]);
    const tool = selectTool();
    expect(hover(tool, env, { x: 8, y: 40 })).toBe("move");
    expect(hover(tool, env, { x: 8, y: 45 })).toBe("default");
  });

  it("a rotated selection: e at 20° is ew, at 60° nwse", () => {
    for (const [rotation, want] of [
      [20, "ew-resize"],
      [60, "nwse-resize"],
    ] as const) {
      const env = setup();
      const r = createRect({ width: 20, height: 10, transform: { x: 50, y: 50, rotation, scaleX: 1, scaleY: 1 } });
      env.fake.setDocument({ ...env.fake.doc, layers: [{ ...env.fake.doc.layers[0]!, children: [r] }] });
      env.selection.set([r.id]);
      const e = frameGeometry(selectionBox(env.fake.doc, [r.id])!, env.viewport).handles.find((h) => h.handle === "e")!.at;
      expect(selectTool().cursorAt!({ screen: e, alt: false }, env.ctx)).toBe(want);
    }
  });

  it("during a drag the grab's cursor stays wherever the pointer goes; Esc and release give the hover back", async () => {
    const env = setup();
    env.selection.set([env.a.id]);
    const tool = selectTool();
    const far = { screen: env.viewport.toScreen({ x: 80, y: 80 }), alt: false };
    tool.onPointerDown(env.at({ x: 10, y: 5 }), env.ctx);
    expect(tool.cursorAt!(far, env.ctx)).toBe("ew-resize");
    tool.onPointerMove(env.at({ x: 12, y: 60 }), env.ctx);
    expect(tool.cursorAt!(far, env.ctx)).toBe("ew-resize");
    tool.onKey!(new KeyboardEvent("keydown", { key: "Escape" }), env.ctx);
    expect(tool.cursorAt!(far, env.ctx)).toBe("default");

    tool.onPointerDown(env.at({ x: 5, y: 5 }), env.ctx);
    tool.onPointerMove(env.at({ x: 60, y: 60 }), env.ctx);
    expect(tool.cursorAt!(far, env.ctx)).toBe("move");
    tool.onPointerUp(env.at({ x: 60, y: 60 }), env.ctx);
    await tick();
    expect(tool.cursorAt!(far, env.ctx)).toBe("default");
  });
});

describe("select tool: entering groups", () => {
  /** A group (at the page origin) with rects p (0,0) and q (20,0), plus a loose rect r far away at (60,0). */
  function groupSetup() {
    const s = setup();
    const p = createRect({ name: "p" });
    const q = createRect({ name: "q", transform: { x: 20, y: 0, rotation: 0, scaleX: 1, scaleY: 1 } });
    const r = createRect({ name: "r", transform: { x: 60, y: 0, rotation: 0, scaleX: 1, scaleY: 1 } });
    const g = createGroup([p, q], { name: "caja" });
    s.fake.doc.layers[0]!.children = [g, r];
    s.fake.setDocument(s.fake.doc);
    const registry = new ActionRegistry();
    registerEditActions(registry);
    return { ...s, p, q, r, g, registry };
  }
  const esc = () => new KeyboardEvent("keydown", { key: "Escape" });

  it("a double click on a group enters it and selects the child under the pointer", () => {
    const { ctx, at, selection, g, p } = groupSetup();
    const tool = selectTool();
    tool.onPointerDown(at({ x: 5, y: 5 }), ctx);
    tool.onPointerUp(at({ x: 5, y: 5 }), ctx);
    expect(selection.ids).toEqual([g.id]);
    tool.onPointerDown(at({ x: 5, y: 5 }, { detail: 2 }), ctx);
    tool.onPointerUp(at({ x: 5, y: 5 }, { detail: 2 }), ctx);
    expect(selection.scope).toBe(g.id);
    expect(selection.ids).toEqual([p.id]);
  });

  it("inside the scope a click selects the other child, not the group", () => {
    const { ctx, at, selection, g, q } = groupSetup();
    const tool = selectTool();
    selection.enter(g.id);
    tool.onPointerDown(at({ x: 25, y: 5 }), ctx);
    tool.onPointerUp(at({ x: 25, y: 5 }), ctx);
    expect(selection.ids).toEqual([q.id]);
    expect(selection.scope).toBe(g.id);
  });

  it("a marquee inside the scope selects only the group's children it encloses", () => {
    const { ctx, at, selection, fake } = groupSetup();
    const small = createRect({ name: "small", width: 4, height: 4, transform: { x: 30, y: 3, rotation: 0, scaleX: 1, scaleY: 1 } });
    const g2 = createGroup([createRect({ name: "big" }), small]);
    fake.doc.layers[0]!.children = [g2];
    fake.setDocument(fake.doc);
    const tool = selectTool();
    selection.enter(g2.id);
    tool.onPointerDown(at({ x: 20, y: 1 }), ctx);
    tool.onPointerMove(at({ x: 36, y: 8 }), ctx);
    tool.onPointerUp(at({ x: 36, y: 8 }), ctx);
    expect(selection.scope).toBe(g2.id);
    expect(selection.ids).toEqual([small.id]);
  });

  it("a click outside the group's bounds leaves the scope and selects normally", () => {
    const { ctx, at, selection, g, r } = groupSetup();
    const tool = selectTool();
    selection.enter(g.id);
    tool.onPointerDown(at({ x: 65, y: 5 }), ctx);
    tool.onPointerUp(at({ x: 65, y: 5 }), ctx);
    expect(selection.scope).toBeNull();
    expect(selection.ids).toEqual([r.id]);
  });

  it("moving a child inside the scope sends one Mover", async () => {
    const { ctx, at, selection, g, p, fake, rect } = groupSetup();
    const tool = selectTool();
    selection.enter(g.id);
    tool.onPointerDown(at({ x: 5, y: 5 }), ctx);
    tool.onPointerMove(at({ x: 8, y: 5 }), ctx);
    tool.onPointerUp(at({ x: 8, y: 5 }), ctx);
    await tick();
    expect(fake.execs.map((e) => e.label)).toEqual(["Mover"]);
    expect(rect(p.id).transform.x).toBeCloseTo(3);
  });

  it("Esc twice: the first clears the selection, the second leaves the scope and selects the group", () => {
    const { ctx, at, selection, g } = groupSetup();
    const tool = selectTool();
    tool.onPointerDown(at({ x: 5, y: 5 }, { detail: 2 }), ctx);
    tool.onPointerUp(at({ x: 5, y: 5 }, { detail: 2 }), ctx);
    // The double click entered the group and selected the child under the pointer.
    expect(selection.ids).toHaveLength(1);
    expect(tool.onKey!(esc(), ctx)).toBe(true);
    expect(selection.ids).toEqual([]);
    expect(selection.scope).toBe(g.id);
    expect(tool.onKey!(esc(), ctx)).toBe(true);
    expect(selection.scope).toBeNull();
    expect(selection.ids).toEqual([g.id]);
  });

  it("a double click on a rect (or empty space) does not enter anything", () => {
    const { ctx, at, selection, r } = groupSetup();
    const tool = selectTool();
    tool.onPointerDown(at({ x: 65, y: 5 }, { detail: 2 }), ctx);
    tool.onPointerUp(at({ x: 65, y: 5 }, { detail: 2 }), ctx);
    expect(selection.scope).toBeNull();
    expect(selection.ids).toEqual([r.id]);
  });

  it("a double click on a path, line or text asks the (empty) onDoubleClickNode hook and leaves the node selected", () => {
    const s = setup();
    const line = createLine({ points: [{ x: 0, y: 0 }, { x: 20, y: 0 }] });
    s.fake.doc.layers[0]!.children = [line];
    s.fake.setDocument(s.fake.doc);
    const seen: string[] = [];
    const tool = selectTool({ onDoubleClickNode: (n) => (seen.push(n.type), false) });
    tool.onPointerDown(s.at({ x: 10, y: 0 }, { detail: 2 }), s.ctx);
    tool.onPointerUp(s.at({ x: 10, y: 0 }, { detail: 2 }), s.ctx);
    expect(seen).toEqual(["line"]);
    expect(s.selection.ids).toEqual([line.id]);
  });

  it("Selection.prune leaves the scope when its group is gone", () => {
    const { fake, selection, g } = groupSetup();
    selection.enter(g.id);
    fake.setDocument({ ...fake.doc, layers: [{ ...fake.doc.layers[0]!, children: [] }] });
    selection.prune(fake.doc);
    expect(selection.scope).toBeNull();
  });

  it("drawOverlay draws the scope's frame dashed in #4c8dff", () => {
    const { viewport } = groupSetup();
    const ctx = recordingContext();
    drawOverlay(ctx, { scope: { box: { x: 0, y: 0, width: 30, height: 10 }, matrix: [1, 0, 0, 1, 0, 0] } }, viewport);
    expect(ctx.calls.some((c) => c.name === "strokeStyle=" && c.args[0] === "#4c8dff")).toBe(true);
    expect(ctx.calls.some((c) => c.name === "setLineDash" && (c.args[0] as number[]).length > 0)).toBe(true);
  });

  it("a top-level set (Layers panel, Ctrl+A) leaves the scope; a child set keeps it", () => {
    const { fake, selection, g, p, r } = groupSetup();
    selection.prune(fake.doc);
    selection.enter(g.id);
    selection.set([p.id]);
    expect(selection.scope).toBe(g.id);
    selection.set([r.id]);
    expect(selection.scope).toBeNull();
    expect(selection.ids).toEqual([r.id]);
  });

  it("Ctrl+A inside a scope selects the group's children and keeps the scope", () => {
    const { fake, selection, g, p, q, registry, actx } = groupSetup();
    selection.prune(fake.doc);
    selection.enter(g.id);
    registry.get("edit.selectAll")!.run(actx);
    expect(selection.scope).toBe(g.id);
    expect(selection.ids).toEqual([p.id, q.id]);
  });

  it("resizing a box text changes width/height by default, and Ctrl+drag scales scaleX/scaleY", async () => {
    const { fake, ctx, at, selection } = setup();
    const t = createText({ mode: "box", width: 20, height: 10, content: "Hola" });
    fake.setDocument({ ...fake.doc, layers: [{ ...fake.doc.layers[0]!, children: [t] }] });
    selection.set([t.id]);
    const tool = selectTool();

    // Default drag on SE corner (20, 10) -> (40, 25): resizes box width/height
    tool.onPointerDown(at({ x: 20, y: 10 }), ctx);
    tool.onPointerMove(at({ x: 40, y: 25 }), ctx);
    tool.onPointerUp(at({ x: 40, y: 25 }), ctx);
    await tick();
    const afterResize = findNode(fake.doc, t.id)!.node as TextNode;
    expect(afterResize.width).toBeCloseTo(40, 6);
    expect(afterResize.height).toBeCloseTo(25, 6);
    expect(afterResize.transform.scaleX).toBe(1);
    expect(afterResize.transform.scaleY).toBe(1);

    // Ctrl+drag on SE corner (40, 25) -> (80, 50): scales transform instead of changing width/height
    tool.onPointerDown(at({ x: 40, y: 25 }, { ctrl: true }), ctx);
    tool.onPointerMove(at({ x: 80, y: 50 }, { ctrl: true }), ctx);
    tool.onPointerUp(at({ x: 80, y: 50 }, { ctrl: true }), ctx);
    await tick();
    const afterScale = findNode(fake.doc, t.id)!.node as TextNode;
    expect(afterScale.width).toBeCloseTo(40, 6);
    expect(afterScale.height).toBeCloseTo(25, 6);
    expect(afterScale.transform.scaleX).toBeCloseTo(2, 6);
    expect(afterScale.transform.scaleY).toBeCloseTo(2, 6);
  });
});
