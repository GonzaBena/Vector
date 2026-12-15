import { describe, expect, it } from "vitest";
import {
  applyCommand,
  createDocument,
  createLayer,
  createRect,
  defaultStyle,
  findNode,
  type Command,
  type EllipseNode,
  type LineNode,
  type Point,
  type RectNode,
  type SceneNode,
  type VectorDocument,
} from "@vector/core";
import { registerViewActions } from "../src/actions/view";
import { ActionRegistry, type ActionContext } from "../src/actions/registry";
import type { DocStore } from "../src/doc/doc-store";
import { Selection } from "../src/edit/selection";
import { Snapper } from "../src/edit/snapper";
import { shapeTool } from "../src/tools/shape";
import type { Overlay, ToolContext, ToolPointer } from "../src/tools/types";
import { ViewState } from "../src/view/view-state";
import { FakeDocStore } from "./fake-doc-store";

/** A document with one layer and no objects (unless `doc` is given); viewport at zoom 1. */
function setup(doc: VectorDocument = createDocument()) {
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
  const at = (page: Point, mods: Partial<ToolPointer> = {}): ToolPointer => ({
    page,
    screen: viewport.toScreen(page),
    shift: false,
    alt: false,
    ctrl: false,
    button: 0,
    ...mods,
  });
  return { fake, ctx, selection, at, view, store, overlays };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

/** The createNode commands of a batch. */
const created = (commands: Command[]) =>
  commands.filter((c): c is Extract<Command, { type: "createNode" }> => c.type === "createNode");

type Setup = ReturnType<typeof setup>;

/** Drags `kind` from `a` to `b` (one move in between) and waits for the commit. */
async function drag(s: Setup, kind: "rect" | "ellipse" | "line", a: Point, b: Point, mods: Partial<ToolPointer> = {}) {
  const tool = shapeTool(kind);
  tool.onPointerDown(s.at(a, mods), s.ctx);
  tool.onPointerMove(s.at(b, mods), s.ctx);
  tool.onPointerUp(s.at(b, mods), s.ctx);
  await tick();
  return tool;
}

/** The one node created by the one exec. */
function onlyNode<T extends SceneNode>(s: Setup): T {
  expect(s.fake.execs).toHaveLength(1);
  const nodes = created(s.fake.execs[0]!.commands);
  expect(nodes).toHaveLength(1);
  return nodes[0]!.node as T;
}

describe("shape tool: snapping", () => {
  it("a rect dragged to 2 px from the page's center reaches it exactly (width 148,5 on a 297 mm page)", async () => {
    const s = setup(createDocument({ width: 297 }));
    const mm2 = 2 / s.ctx.viewport.pxPerMm();
    await drag(s, "rect", { x: 0.1, y: 10 }, { x: 148.5 - mm2, y: 40 });
    const n = onlyNode<RectNode>(s);
    expect(n.transform.x).toBe(0);
    expect(n.width).toBe(148.5);
  });

  it("Ctrl disables it", async () => {
    const s = setup(createDocument({ width: 297 }));
    const mm2 = 2 / s.ctx.viewport.pxPerMm();
    await drag(s, "rect", { x: 20, y: 10 }, { x: 148.5 - mm2, y: 40 }, { ctrl: true });
    expect(onlyNode<RectNode>(s).width).toBeCloseTo(128.5 - mm2, 9);
  });

  it("Shift-square: the guide of the axis the constraint overrides is not shown", () => {
    const s = setup(createDocument({ width: 297 }));
    const mm2 = 2 / s.ctx.viewport.pxPerMm();
    const tool = shapeTool("rect");
    tool.onPointerDown(s.at({ x: 20, y: 10 }), s.ctx);
    // x snaps to 148.5 (width 128.5) and y to 148.5 (height 138.5); the square takes 138.5.
    tool.onPointerMove(s.at({ x: 148.5 - mm2, y: 148.5 - mm2 }, { shift: true }), s.ctx);
    expect(s.overlays.at(-1)?.guides).toEqual([{ axis: "y", at: 148.5 }]);
  });

  it("the overlay shows the guides while dragging", () => {
    const s = setup(createDocument({ width: 297 }));
    const tool = shapeTool("rect");
    tool.onPointerDown(s.at({ x: 20, y: 10 }), s.ctx);
    tool.onPointerMove(s.at({ x: 148.5, y: 40 }), s.ctx);
    expect(s.overlays.at(-1)?.guides).toContainEqual({ axis: "x", at: 148.5 });
  });
});

describe("shape tool: rectangle", () => {
  it("dragging from (10,10) to (40,30) creates a 30×20 rect at (10,10), labelled Rectángulo", async () => {
    const s = setup();
    await drag(s, "rect", { x: 10, y: 10 }, { x: 40, y: 30 });
    const n = onlyNode<RectNode>(s);
    expect(n.type).toBe("rect");
    expect(n.width).toBe(30);
    expect(n.height).toBe(20);
    expect(n.transform.x).toBe(10);
    expect(n.transform.y).toBe(10);
    expect(s.fake.execs[0]!.label).toBe("Rectángulo");
  });

  it("dragging up and left, from (40,30) to (10,10), makes the same rect with no negative sizes", async () => {
    const s = setup();
    await drag(s, "rect", { x: 40, y: 30 }, { x: 10, y: 10 });
    const n = onlyNode<RectNode>(s);
    expect([n.transform.x, n.transform.y, n.width, n.height]).toEqual([10, 10, 30, 20]);
  });

  it("Alt draws from the center: (50,50) to (60,55) makes a 20×10 rect centered on (50,50)", async () => {
    const s = setup();
    await drag(s, "rect", { x: 50, y: 50 }, { x: 60, y: 55 }, { alt: true });
    const n = onlyNode<RectNode>(s);
    expect([n.transform.x, n.transform.y, n.width, n.height]).toEqual([40, 45, 20, 10]);
  });

  it("Shift+Alt makes a square centered on the press", async () => {
    const s = setup();
    await drag(s, "rect", { x: 50, y: 50 }, { x: 60, y: 55 }, { alt: true, shift: true });
    const n = onlyNode<RectNode>(s);
    expect([n.transform.x, n.transform.y, n.width, n.height]).toEqual([40, 40, 20, 20]);
  });

  it("uses the core factory's style in the document's color mode", async () => {
    const s = setup(createDocument({ colorMode: "cmyk" }));
    await drag(s, "rect", { x: 0, y: 0 }, { x: 10, y: 10 });
    expect(onlyNode<RectNode>(s).style).toEqual(defaultStyle("shape", "cmyk"));
  });
});

describe("shape tool: ellipse", () => {
  it("Shift from (0,0) to (30,20) makes a 30×30 circle, labelled Elipse", async () => {
    const s = setup();
    await drag(s, "ellipse", { x: 0, y: 0 }, { x: 30, y: 20 }, { shift: true });
    const n = onlyNode<EllipseNode>(s);
    expect(n.type).toBe("ellipse");
    expect([n.transform.x, n.transform.y, n.width, n.height]).toEqual([0, 0, 30, 30]);
    expect(s.fake.execs[0]!.label).toBe("Elipse");
  });

  it("Shift dragging up and left keeps the square on the drag's side", async () => {
    const s = setup();
    await drag(s, "ellipse", { x: 50, y: 50 }, { x: 40, y: 30 }, { shift: true });
    const n = onlyNode<EllipseNode>(s);
    expect([n.transform.x, n.transform.y, n.width, n.height]).toEqual([30, 30, 20, 20]);
  });
});

describe("shape tool: line", () => {
  it("a drag makes a line between the press and the release, labelled Línea", async () => {
    const s = setup();
    await drag(s, "line", { x: 5, y: 5 }, { x: 25, y: 15 });
    const n = onlyNode<LineNode>(s);
    expect(n.type).toBe("line");
    const pts = n.points.map((p) => ({ x: p.x + n.transform.x, y: p.y + n.transform.y }));
    expect(pts).toEqual([
      { x: 5, y: 5 },
      { x: 25, y: 15 },
    ]);
    expect(s.fake.execs[0]!.label).toBe("Línea");
    expect(n.style).toEqual(defaultStyle("line", "rgb"));
  });

  it("Shift from (0,0) to (10,9) projects the end on the 45° diagonal: (0,0)-(9.5,9.5)", async () => {
    const s = setup();
    await drag(s, "line", { x: 0, y: 0 }, { x: 10, y: 9 }, { shift: true });
    const n = onlyNode<LineNode>(s);
    const pts = n.points.map((p) => ({ x: p.x + n.transform.x, y: p.y + n.transform.y }));
    expect(pts).toEqual([
      { x: 0, y: 0 },
      { x: 9.5, y: 9.5 },
    ]);
  });

  it("Shift near the horizontal snaps to it", async () => {
    const s = setup();
    await drag(s, "line", { x: 0, y: 0 }, { x: -20, y: 3 }, { shift: true });
    const n = onlyNode<LineNode>(s);
    const pts = n.points.map((p) => ({ x: p.x + n.transform.x, y: p.y + n.transform.y + 0 }));
    expect(pts).toEqual([
      { x: 0, y: 0 },
      { x: -20, y: 0 },
    ]);
  });

  it("Alt draws from the center: the press is the line's midpoint", async () => {
    const s = setup();
    await drag(s, "line", { x: 10, y: 10 }, { x: 14, y: 13 }, { alt: true });
    const n = onlyNode<LineNode>(s);
    const pts = n.points.map((p) => ({ x: p.x + n.transform.x, y: p.y + n.transform.y }));
    expect(pts).toEqual([
      { x: 6, y: 7 },
      { x: 14, y: 13 },
    ]);
  });
});

describe("shape tool: layers", () => {
  it("adds the node at the end of the active layer (the selected object's)", async () => {
    const doc = createDocument();
    const top = createLayer("Capa 2");
    const r = createRect();
    doc.layers[0]!.children = [r, createRect()];
    doc.layers.push(top);
    const s = setup(doc);
    s.selection.set([r.id]);
    await drag(s, "rect", { x: 0, y: 0 }, { x: 10, y: 10 });
    const c = created(s.fake.execs[0]!.commands)[0]!;
    expect(c.parentId).toBe(doc.layers[0]!.id);
    expect(c.index).toBeUndefined();
    expect(s.fake.doc.layers[0]!.children.at(-1)!.id).toBe(c.node.id);
  });

  it("with the active layer locked or hidden, uses the first free layer", async () => {
    const doc = createDocument();
    const free = createLayer("Libre");
    const locked = { ...createLayer("Bloqueada"), locked: true };
    const hidden = { ...createLayer("Oculta"), visible: false };
    doc.layers = [{ ...doc.layers[0]!, locked: true }, free, hidden, locked];
    const s = setup(doc);
    await drag(s, "rect", { x: 0, y: 0 }, { x: 10, y: 10 });
    expect(created(s.fake.execs[0]!.commands)[0]!.parentId).toBe(free.id);
  });

  it("a document without layers gets Capa 1 and then the node, in one batch", async () => {
    const doc = createDocument();
    doc.layers = [];
    const s = setup(doc);
    await drag(s, "rect", { x: 0, y: 0 }, { x: 10, y: 10 });
    expect(s.fake.execs).toHaveLength(1);
    const cmds = s.fake.execs[0]!.commands;
    expect(cmds.map((c) => c.type)).toEqual(["createLayer", "createNode"]);
    const layer = (cmds[0] as Extract<Command, { type: "createLayer" }>).layer;
    expect(layer.name).toBe("Capa 1");
    expect((cmds[1] as Extract<Command, { type: "createNode" }>).parentId).toBe(layer.id);
  });

  it("with every layer locked or hidden, creates Capa 1 too", async () => {
    const doc = createDocument();
    doc.layers = [{ ...doc.layers[0]!, locked: true }];
    const s = setup(doc);
    await drag(s, "rect", { x: 0, y: 0 }, { x: 10, y: 10 });
    expect(s.fake.execs[0]!.commands.map((c) => c.type)).toEqual(["createLayer", "createNode"]);
  });

  it("if the target layer gets locked before the commit, sends nothing and says why", async () => {
    const s = setup();
    const layerId = s.fake.doc.layers[0]!.id;
    const tool = shapeTool("rect");
    tool.onPointerDown(s.at({ x: 0, y: 0 }), s.ctx);
    tool.onPointerMove(s.at({ x: 10, y: 10 }), s.ctx);
    s.fake.setDocument(applyCommand(s.fake.doc, { type: "updateLayer", id: layerId, patch: { locked: true } }).doc);
    tool.onPointerUp(s.at({ x: 10, y: 10 }), s.ctx);
    await tick();
    expect(s.fake.execs).toHaveLength(0);
    expect(s.fake.preview).toBeNull();
    expect(s.fake.notices.map((n) => (n.kind === "error" ? n.message : n.kind))).toEqual([
      "La capa se bloqueó, se ocultó o ya no existe",
    ]);
  });
});

describe("shape tool: gesture", () => {
  it("previews the shape while dragging and selects it after the commit; the tool stays active", async () => {
    const s = setup();
    s.view.setTool("rect");
    const tool = shapeTool("rect");
    tool.onPointerDown(s.at({ x: 10, y: 10 }), s.ctx);
    tool.onPointerMove(s.at({ x: 20, y: 15 }), s.ctx);
    const p1 = created(s.fake.preview!)[0]!.node as RectNode;
    expect([p1.width, p1.height]).toEqual([10, 5]);
    tool.onPointerMove(s.at({ x: 40, y: 30 }), s.ctx);
    const p2 = created(s.fake.preview!)[0]!.node as RectNode;
    expect([p2.width, p2.height]).toEqual([30, 20]);
    expect(p2.id).toBe(p1.id);
    tool.onPointerUp(s.at({ x: 40, y: 30 }), s.ctx);
    await tick();
    const id = onlyNode<RectNode>(s).id;
    expect(id).toBe(p1.id);
    expect(findNode(s.fake.doc, id)).not.toBeNull();
    expect(s.selection.ids).toEqual([id]);
    expect(s.view.getSnapshot().tool).toBe("rect");
  });

  it("a click without a drag sends nothing", async () => {
    const s = setup();
    const tool = shapeTool("rect");
    tool.onPointerDown(s.at({ x: 10, y: 10 }), s.ctx);
    tool.onPointerUp(s.at({ x: 10, y: 10 }), s.ctx);
    await tick();
    expect(s.fake.execs).toHaveLength(0);
  });

  it("a drag under 0.5 mm on both axes is a click", async () => {
    const s = setup();
    const tool = shapeTool("ellipse");
    tool.onPointerDown(s.at({ x: 10, y: 10 }), s.ctx);
    tool.onPointerMove(s.at({ x: 10.4, y: 10.4 }), s.ctx);
    tool.onPointerUp(s.at({ x: 10.4, y: 10.4 }), s.ctx);
    await tick();
    expect(s.fake.execs).toHaveLength(0);
    expect(s.fake.preview).toBeNull();
  });

  it("Esc cancels the drag: the preview goes and nothing is sent", async () => {
    const s = setup();
    const tool = shapeTool("rect");
    tool.onPointerDown(s.at({ x: 10, y: 10 }), s.ctx);
    tool.onPointerMove(s.at({ x: 40, y: 30 }), s.ctx);
    expect(tool.onKey!(new KeyboardEvent("keydown", { key: "Escape" }), s.ctx)).toBe(true);
    expect(s.fake.preview).toBeNull();
    tool.onPointerUp(s.at({ x: 40, y: 30 }), s.ctx);
    await tick();
    expect(s.fake.execs).toHaveLength(0);
  });

  it("Esc without a drag is not the tool's", () => {
    const s = setup();
    const tool = shapeTool("rect");
    expect(tool.onKey!(new KeyboardEvent("keydown", { key: "Escape" }), s.ctx)).toBe(false);
  });

  it("pointercancel cancels the drag: nothing is sent", async () => {
    const s = setup();
    const tool = shapeTool("line");
    tool.onPointerDown(s.at({ x: 10, y: 10 }), s.ctx);
    tool.onPointerMove(s.at({ x: 40, y: 30 }), s.ctx);
    tool.onPointerCancel!(s.ctx);
    expect(s.fake.preview).toBeNull();
    await tick();
    expect(s.fake.execs).toHaveLength(0);
  });

  it("the cursor is a crosshair", () => {
    expect(shapeTool("rect").cursor).toBe("crosshair");
  });
});

describe("shape tool: shortcuts", () => {
  it("M, L and \\ pick the rectangle, ellipse and line tools", () => {
    const s = setup();
    const registry = new ActionRegistry();
    registerViewActions(registry);
    const actx: ActionContext = { store: s.store, view: s.view, selection: s.selection };
    const press = (init: KeyboardEventInit) => {
      const a = registry.byShortcut(new KeyboardEvent("keydown", init));
      expect(a).toBeDefined();
      void a!.run(actx);
      return s.view.getSnapshot().tool;
    };
    expect(press({ key: "m", code: "KeyM" })).toBe("rect");
    expect(press({ key: "l", code: "KeyL" })).toBe("ellipse");
    expect(press({ key: "\\", code: "Backslash" })).toBe("line");
  });
});
