import { describe, expect, it } from "vitest";
import {
  applyCommand,
  createDocument,
  createRect,
  findNode,
  type Command,
  type Point,
  type RectNode,
  type VectorDocument,
} from "@vector/core";
import { registerEditActions } from "../src/actions/edit";
import { ActionRegistry, type ActionContext, type EditorState } from "../src/actions/registry";
import type { DocSnapshot, DocStore, Notice } from "../src/doc/doc-store";
import { Selection } from "../src/edit/selection";
import { selectTool } from "../src/tools/select";
import type { Overlay, ToolContext, ToolPointer } from "../src/tools/types";
import { ViewState } from "../src/view/view-state";

/** A DocStore stand-in: applies execs to its document and records previews, execs and notices. */
class FakeDocStore {
  doc: VectorDocument;
  preview: Command[] | null = null;
  readonly previews: (Command[] | null)[] = [];
  readonly execs: { commands: Command[]; label: string }[] = [];
  readonly notices: Notice[] = [];
  private snap!: DocSnapshot;
  private readonly listeners = new Set<() => void>();

  constructor(doc: VectorDocument) {
    this.doc = doc;
    this.changed();
  }
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  getSnapshot = () => this.snap;
  get displayDocument(): VectorDocument {
    return this.preview ? applyCommand(this.doc, { type: "batch", commands: this.preview }).doc : this.doc;
  }
  setPreview(c: Command[] | null) {
    this.previews.push(c);
    this.preview = c && c.length > 0 ? c : null;
    this.changed();
  }
  exec(commands: Command[], label: string): Promise<void> {
    this.execs.push({ commands, label });
    this.doc = applyCommand(this.doc, { type: "batch", commands }).doc;
    this.preview = null;
    this.changed();
    return Promise.resolve();
  }
  undo = () => Promise.resolve();
  redo = () => Promise.resolve();
  report(n: Notice) {
    this.notices.push(n);
  }
  reportError(e: unknown) {
    this.notices.push({ kind: "error", code: "TEST", detail: String(e) });
  }
  setDocument(doc: VectorDocument) {
    this.doc = doc;
    this.changed();
  }
  private changed() {
    this.snap = {
      path: "/tmp/caja.vct",
      document: this.doc,
      version: 1,
      dirty: false,
      canUndo: true,
      canRedo: false,
      preview: this.preview,
      connection: "open",
      pendingRecovery: null,
      autosavedAt: null,
    };
    for (const fn of [...this.listeners]) fn();
  }
}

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
  const ctx: ToolContext = {
    store,
    viewport,
    selection,
    setOverlay: (o) => overlays.push(o),
    measureText: (n) => ({ x: 0, y: 0, width: n.width, height: n.height }),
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
