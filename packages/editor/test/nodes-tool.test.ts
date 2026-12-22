import { describe, expect, it } from "vitest";
import {
  createDocument,
  createGroup,
  createImage,
  createLine,
  createPath,
  createEllipse,
  createRect,
  createText,
  findNode,
  nodePositions,
  rectCornerOf,
  type ImageNode,
  type PathNode,
  type PathPoint,
  type RectNode,
  type TextNode,
  type Point,
} from "@vector/core";
import { registerObjectActions } from "../src/actions/object";
import { ActionRegistry, type ActionContext, type EditorState } from "../src/actions/registry";
import type { DocStore } from "../src/doc/doc-store";
import { Selection } from "../src/edit/selection";
import { Snapper } from "../src/edit/snapper";
import { CONVERT_HINT, nodesTool } from "../src/tools/nodes";
import { selectTool } from "../src/tools/select";
import type { Overlay, ToolContext, ToolId, ToolPointer } from "../src/tools/types";
import { ROTATE_CURSOR } from "../src/view/cursors";
import { frameGeometry } from "../src/view/handles";
import { ViewState } from "../src/view/view-state";
import { PX_PER_MM } from "../src/view/viewport";
import { FakeDocStore } from "./fake-doc-store";

const pt = (x: number, y: number, extra: Partial<PathPoint> = {}): PathPoint => ({ x, y, in: null, out: null, kind: "corner", ...extra });
const tick = () => new Promise((r) => setTimeout(r, 0));

/** A path with the given points (one open subpath) and a rect at (100,100); zoom 1, snapping off. */
function setup(points: PathPoint[] = [pt(0, 0), pt(10, 0), pt(20, 0)]) {
  const doc = createDocument();
  const path = createPath({ name: "p", subpaths: [{ closed: false, points }] });
  const rect = createRect({ name: "r", transform: { x: 100, y: 100, rotation: 0, scaleX: 1, scaleY: 1 } });
  doc.layers[0]!.children = [path, rect];
  const fake = new FakeDocStore(doc);
  const store = fake as unknown as DocStore;
  const view = new ViewState();
  view.toggleSnap();
  const viewport = view.viewport;
  viewport.setSize(1000, 800);
  const selection = new Selection();
  const overlays: (Overlay | null)[] = [];
  const tools: ToolId[] = [];
  const measureText = (n: { width: number; height: number }) => ({ x: 0, y: 0, width: n.width, height: n.height });
  const ctx: ToolContext = {
    store,
    viewport,
    selection,
    setOverlay: (o) => overlays.push(o),
    measureText,
    setTool: (id) => tools.push(id),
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
  const tool = nodesTool();
  const click = (p: Point, mods: Partial<ToolPointer> = {}) => {
    tool.onPointerDown(at(p, mods), ctx);
    tool.onPointerUp(at(p, mods), ctx);
  };
  const drag = (from: Point, to: Point, mods: Partial<ToolPointer> = {}) => {
    tool.onPointerDown(at(from, mods), ctx);
    tool.onPointerMove(at(to, mods), ctx);
    tool.onPointerUp(at(to, mods), ctx);
  };
  const key = (k: string, init: KeyboardEventInit = {}) => {
    const e = new KeyboardEvent("keydown", { key: k, ...init });
    return tool.onKey!(e, ctx);
  };
  const subpath = () => (findNode(fake.doc, path.id)!.node as PathNode).subpaths[0]!;
  return { fake, ctx, selection, overlays, tools, at, tool, click, drag, key, path, rect, subpath, view };
}

describe("nodes tool: nodes", () => {
  it("dragging the node at (10,0) to (15,5) sends one Nodos edit and the point lands there", async () => {
    const { fake, selection, path, drag, click, subpath } = setup();
    selection.set([path.id]);
    click({ x: 10, y: 0 });
    drag({ x: 10, y: 0 }, { x: 15, y: 5 });
    await tick();
    expect(fake.execs).toHaveLength(1);
    expect(fake.execs[0]!.label).toBe("Nodos");
    expect(subpath().points[1]).toMatchObject({ x: 15, y: 5 });
    expect(subpath().points[0]).toMatchObject({ x: 0, y: 0 });
  });

  it("previews the drag and sends nothing until release; Esc cancels it", async () => {
    const { fake, selection, path, tool, at, ctx, key } = setup();
    selection.set([path.id]);
    tool.onPointerDown(at({ x: 10, y: 0 }), ctx);
    tool.onPointerMove(at({ x: 15, y: 5 }), ctx);
    expect(fake.preview).not.toBeNull();
    expect(fake.execs).toHaveLength(0);
    expect(key("Escape")).toBe(true);
    expect(fake.preview).toBeNull();
    tool.onPointerUp(at({ x: 15, y: 5 }), ctx);
    await tick();
    expect(fake.execs).toHaveLength(0);
  });

  it("a click on the middle of a straight segment sends Agregar nodo and selects the new node", async () => {
    const { fake, selection, path, click, subpath, tool, ctx } = setup();
    selection.set([path.id]);
    click({ x: 5, y: 0 });
    await tick();
    expect(fake.execs.map((e) => e.label)).toEqual(["Agregar nodo"]);
    expect(subpath().points).toHaveLength(4);
    expect(subpath().points[1]).toMatchObject({ x: 5, y: 0 });
    const shown = tool.overlay!(ctx)!.nodes!;
    expect(shown.map((n) => n.selected)).toEqual([false, true, false, false]);
  });

  it("a click on a segment of a line converts it to a path first", async () => {
    const { fake, selection, ctx, tool, at } = setup();
    const line = createLine({ points: [{ x: 0, y: 50 }, { x: 40, y: 50 }] });
    fake.doc.layers[0]!.children.push(line);
    fake.setDocument(fake.doc);
    selection.set([line.id]);
    tool.onPointerDown(at({ x: 20, y: 50 }), ctx);
    tool.onPointerUp(at({ x: 20, y: 50 }), ctx);
    await tick();
    expect(fake.execs.map((e) => e.label)).toEqual(["Agregar nodo"]);
    expect(findNode(fake.doc, line.id)!.node.type).toBe("path");
  });

  it("two selected nodes and Supr send Eliminar nodos", async () => {
    const { fake, selection, path, click, key, subpath } = setup([pt(0, 0), pt(10, 0), pt(20, 0), pt(30, 0)]);
    selection.set([path.id]);
    click({ x: 10, y: 0 });
    click({ x: 20, y: 0 }, { shift: true });
    expect(key("Delete")).toBe(true);
    await tick();
    expect(fake.execs.map((e) => e.label)).toEqual(["Eliminar nodos"]);
    expect(subpath().points.map((p) => p.x)).toEqual([0, 30]);
  });

  it("arrow keys with nodes selected move the nodes (0,5 mm; 5 with Shift) as one Nodos edit, not the object", async () => {
    const { fake, selection, path, click, key, subpath } = setup([pt(0, 0), pt(10, 0), pt(20, 0)]);
    selection.set([path.id]);
    click({ x: 10, y: 0 });
    expect(key("ArrowRight")).toBe(true);
    await tick();
    expect(fake.execs.map((e) => e.label)).toEqual(["Nodos"]);
    expect(subpath().points.map((p) => p.x)).toEqual([0, 10.5, 20]);
    expect(key("ArrowDown", { shiftKey: true })).toBe(true);
    await tick();
    expect(subpath().points[1]).toMatchObject({ x: 10.5, y: 5 });
    expect(findNode(fake.doc, path.id)!.node.transform).toMatchObject({ x: 0, y: 0 });
  });

  it("arrow keys without selected nodes are left to the global nudge", () => {
    const { selection, path, key } = setup();
    selection.set([path.id]);
    expect(key("ArrowLeft")).toBe(false);
  });

  it("Supr without selected nodes is left to the global action", () => {
    const { selection, path, key } = setup();
    selection.set([path.id]);
    expect(key("Delete")).toBe(false);
    expect(key("Backspace")).toBe(false);
  });

  it("shift-click removes a node from the selection", () => {
    const { selection, path, click, tool, ctx } = setup();
    selection.set([path.id]);
    click({ x: 10, y: 0 });
    click({ x: 20, y: 0 }, { shift: true });
    expect(tool.overlay!(ctx)!.nodes!.map((n) => n.selected)).toEqual([false, true, true]);
    click({ x: 10, y: 0 }, { shift: true });
    expect(tool.overlay!(ctx)!.nodes!.map((n) => n.selected)).toEqual([false, false, true]);
  });

  it("a marquee from empty space selects the nodes inside", () => {
    const { selection, path, drag, tool, ctx } = setup();
    selection.set([path.id]);
    drag({ x: 8, y: -5 }, { x: 22, y: 5 });
    expect(tool.overlay!(ctx)!.nodes!.map((n) => n.selected)).toEqual([false, true, true]);
  });

  it("a double click on a corner node with neighbours sends Tipo de nodo: smooth, with handles", async () => {
    const { fake, selection, path, tool, ctx, at, subpath } = setup();
    selection.set([path.id]);
    tool.onPointerDown(at({ x: 10, y: 0 }, { detail: 1 }), ctx);
    tool.onPointerUp(at({ x: 10, y: 0 }, { detail: 1 }), ctx);
    tool.onPointerDown(at({ x: 10, y: 0 }, { detail: 2 }), ctx);
    tool.onPointerUp(at({ x: 10, y: 0 }, { detail: 2 }), ctx);
    await tick();
    expect(fake.execs.map((e) => e.label)).toEqual(["Tipo de nodo"]);
    const p = subpath().points[1]!;
    expect(p.kind).toBe("smooth");
    expect(p.in).not.toBeNull();
    expect(p.out).not.toBeNull();
  });

  it("a double click on a smooth node makes it a corner", async () => {
    const { fake, selection, path, tool, ctx, at, subpath } = setup([pt(0, 0), pt(10, 0, { kind: "smooth", in: { x: 5, y: 0 }, out: { x: 15, y: 0 } }), pt(20, 0)]);
    selection.set([path.id]);
    tool.onPointerDown(at({ x: 10, y: 0 }, { detail: 2 }), ctx);
    tool.onPointerUp(at({ x: 10, y: 0 }, { detail: 2 }), ctx);
    await tick();
    expect(fake.execs.map((e) => e.label)).toEqual(["Tipo de nodo"]);
    expect(subpath().points[1]).toMatchObject({ kind: "corner", in: null, out: null });
  });
});

describe("nodes tool: handles", () => {
  const sym = () => [pt(0, 0), pt(10, 0, { kind: "symmetric", in: { x: 5, y: 0 }, out: { x: 15, y: 0 } }), pt(20, 0)];

  it("dragging a handle moves the opposite one too", async () => {
    const { fake, selection, path, click, drag, subpath } = setup(sym());
    selection.set([path.id]);
    click({ x: 10, y: 0 });
    drag({ x: 15, y: 0 }, { x: 15, y: 5 });
    await tick();
    expect(fake.execs.map((e) => e.label)).toEqual(["Nodos"]);
    expect(subpath().points[1]!.out).toEqual({ x: 15, y: 5 });
    expect(subpath().points[1]!.in).toEqual({ x: 5, y: -5 });
  });

  it("Alt breaks the symmetry: the opposite handle stays", async () => {
    const { fake, selection, path, click, drag, subpath } = setup(sym());
    selection.set([path.id]);
    click({ x: 10, y: 0 });
    drag({ x: 15, y: 0 }, { x: 15, y: 5 }, { alt: true });
    await tick();
    expect(fake.execs).toHaveLength(1);
    expect(subpath().points[1]!.out).toEqual({ x: 15, y: 5 });
    expect(subpath().points[1]!.in).toEqual({ x: 5, y: 0 });
  });

  it("handles are shown only for the selected nodes", () => {
    const { selection, path, click, tool, ctx } = setup(sym());
    selection.set([path.id]);
    expect(tool.overlay!(ctx)!.nodes!.every((n) => n.handles.length === 0)).toBe(true);
    click({ x: 10, y: 0 });
    expect(tool.overlay!(ctx)!.nodes![1]!.handles).toEqual([{ x: 5, y: 0 }, { x: 15, y: 0 }]);
  });
});

describe("nodes tool: objects", () => {
  it("a click on an object selects it; elsewhere it clears", () => {
    const { selection, path, rect, click } = setup();
    click({ x: 10, y: 0 });
    expect(selection.ids).toEqual([path.id]);
    click({ x: 105, y: 105 });
    expect(selection.ids).toEqual([rect.id]);
    click({ x: 300, y: 300 });
    expect(selection.ids).toEqual([]);
  });

  it("picks the deepest object inside groups without entering them", async () => {
    const { fake, selection, path, click } = setup();
    const { createGroup } = await import("@vector/core");
    const g = createGroup([path]);
    fake.doc.layers[0]!.children = [g];
    fake.setDocument(fake.doc);
    click({ x: 10, y: 0 });
    expect(selection.ids).toEqual([path.id]);
  });

  it("shows the outline and nodes of the selected path", () => {
    const { selection, path, tool, ctx } = setup();
    expect(tool.overlay!(ctx)?.nodes ?? []).toEqual([]);
    selection.set([path.id]);
    const o = tool.overlay!(ctx)!;
    expect(o.nodes!.map((n) => n.p)).toEqual([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 20, y: 0 }]);
    expect(o.outline).toHaveLength(1);
    expect(o.outline![0]![0]).toEqual({ type: "M", x: 0, y: 0 });
  });

  it("with an ellipse or a rect with a width binding selected, shows their nodes directly (no convert hint)", async () => {
    const { fake, selection, tool, ctx, drag } = setup();
    const ellipse = createEllipse({ name: "e", width: 40, height: 20, transform: { x: 10, y: 10, rotation: 0, scaleX: 1, scaleY: 1 } });
    const bound = createRect({ name: "b", width: 40, height: 20, transform: { x: 60, y: 10, rotation: 0, scaleX: 1, scaleY: 1 }, bindings: [{ property: "width", variable: "w" }] });
    fake.doc.layers[0]!.children.push(ellipse, bound);
    fake.setDocument(fake.doc);

    selection.set([ellipse.id]);
    const eo = tool.overlay!(ctx)!;
    expect(eo.hint).toBeUndefined();
    expect(eo.nodes).toHaveLength(4);

    // Dragging a node on a bound rect converts it to a path and strips size bindings
    selection.set([bound.id]);
    const bo = tool.overlay!(ctx)!;
    expect(bo.hint).toBeUndefined();
    expect(bo.nodes).toHaveLength(4);
    drag({ x: 60, y: 10 }, { x: 65, y: 10 });
    await tick();
    const afterBound = findNode(fake.doc, bound.id)!.node;
    expect(afterBound.type).toBe("path");
    expect(afterBound.bindings).toEqual([]);
  });

  it("Esc deselects the nodes; a second Esc returns to Seleccionar", () => {
    const { selection, path, click, key, tool, ctx, tools } = setup();
    selection.set([path.id]);
    click({ x: 10, y: 0 });
    expect(key("Escape")).toBe(true);
    expect(tool.overlay!(ctx)!.nodes!.every((n) => !n.selected)).toBe(true);
    expect(tools).toEqual([]);
    expect(key("Escape")).toBe(true);
    expect(tools).toEqual(["select"]);
  });

  it("a double click on a path in the Select tool switches to Nodos with it selected", () => {
    const { ctx, selection, path, at, tools } = setup([pt(0, 0), pt(30, 0), pt(30, 30), pt(0, 30)]);
    (path.subpaths[0] as { closed: boolean }).closed = true;
    const sel = selectTool();
    const c = { x: 15, y: 15 };
    sel.onPointerDown(at(c, { detail: 1 }), ctx);
    sel.onPointerUp(at(c, { detail: 1 }), ctx);
    sel.onPointerDown(at(c, { detail: 2 }), ctx);
    sel.onPointerUp(at(c, { detail: 2 }), ctx);
    expect(tools).toEqual(["nodes"]);
    expect(selection.ids).toEqual([path.id]);
  });
});

describe("nodes tool: the object changes during a drag", () => {
  it("a document without the path cancels the drag: setPreview(null), no exec, a notice", async () => {
    const { fake, selection, path, click, tool, at, ctx } = setup();
    selection.set([path.id]);
    click({ x: 10, y: 0 });
    tool.onPointerDown(at({ x: 10, y: 0 }), ctx);
    tool.onPointerMove(at({ x: 15, y: 5 }), ctx);
    const without = createDocument();
    without.layers[0]!.children = [];
    fake.setDocument(without);
    expect(fake.previews.at(-1)).toBeNull();
    tool.onPointerUp(at({ x: 15, y: 5 }), ctx);
    await tick();
    expect(fake.execs).toHaveLength(0);
    expect(fake.notices).toEqual([{ kind: "error", code: "NODE_GONE", message: "El objeto ya no existe" }]);
  });

  it("node selections that no longer exist are dropped when the document changes", () => {
    const { fake, selection, path, click, tool, ctx } = setup();
    selection.set([path.id]);
    click({ x: 20, y: 0 });
    fake.doc = {
      ...fake.doc,
      layers: [
        {
          ...fake.doc.layers[0]!,
          children: [{ ...path, subpaths: [{ closed: false, points: [pt(0, 0), pt(10, 0)] }] }, ...fake.doc.layers[0]!.children.slice(1)],
        },
      ],
    };
    fake.setDocument(fake.doc);
    expect(tool.overlay!(ctx)!.nodes!.map((n) => n.selected)).toEqual([false, false]);
  });
});

describe("Convertir a trayecto", () => {
  it("replaces the selected rect with deleteNode + createNode of the same id", async () => {
    const doc = createDocument();
    const rect = createRect({ name: "r" });
    doc.layers[0]!.children = [rect];
    const fake = new FakeDocStore(doc);
    const selection = new Selection();
    const registry = new ActionRegistry();
    registerObjectActions(registry);
    const ctx: ActionContext = { store: fake as unknown as DocStore, view: new ViewState(), selection };
    const state = (): EditorState => ({ doc: fake.getSnapshot(), view: ctx.view.getSnapshot(), selection: selection.ids });
    const action = registry.get("object.toPath")!;
    expect(action.shortcut).toBe("Ctrl+Shift+O");
    expect(action.enabled(state())).toBe(false);
    selection.set([rect.id]);
    expect(action.enabled(state())).toBe(true);
    await action.run(ctx);
    expect(fake.execs).toHaveLength(1);
    expect(fake.execs[0]!.label).toBe("Convertir a trayecto");
    const types = fake.execs[0]!.commands.map((c) => c.type);
    expect(types).toEqual(["deleteNode", "createNode"]);
    const create = fake.execs[0]!.commands[1]!;
    expect(create.type === "createNode" && create.node.id).toBe(rect.id);
    expect(findNode(fake.doc, rect.id)!.node.type).toBe("path");
  });
});

describe("nodes tool: rect nodes", () => {
  const corner = (r: { transform: { x: number; y: number }; width: number; height: number }, i: number): Point => ({
    x: r.transform.x + (i === 1 || i === 2 ? r.width : 0),
    y: r.transform.y + (i >= 2 ? r.height : 0),
  });

  it("with a rect selected it shows its nodes and no hint", () => {
    const { selection, rect, tool, ctx } = setup();
    selection.set([rect.id]);
    const o = tool.overlay!(ctx)!;
    expect(o.hint).toBeUndefined();
    expect(o.nodes).toHaveLength(4);
    expect(o.outline![0]!.at(-1)).toEqual({ type: "Z" });
  });

  it("selecting rect nodes does not convert it", () => {
    const { fake, selection, rect, click } = setup();
    selection.set([rect.id]);
    click(corner(rect, 0));
    expect(findNode(fake.doc, rect.id)!.node.type).toBe("rect");
    expect(fake.execs).toHaveLength(0);
  });

  it("dragging a rect node converts it in one exec labelled Nodos", async () => {
    const { fake, selection, rect, drag } = setup();
    selection.set([rect.id]);
    const c = corner(rect, 1);
    drag(c, { x: c.x + 5, y: c.y });
    await tick();
    expect(fake.execs).toHaveLength(1);
    expect(fake.execs[0]!.label).toBe("Nodos");
    expect(fake.execs[0]!.commands.map((c) => c.type)).toEqual(["deleteNode", "createNode"]);
    expect(findNode(fake.doc, rect.id)!.node.type).toBe("path");
  });

  it("node selection survives the conversion (same id and ref)", async () => {
    const { fake, selection, rect, drag, tool, ctx } = setup();
    selection.set([rect.id]);
    const c = corner(rect, 1);
    drag(c, { x: c.x + 5, y: c.y });
    await tick();
    expect(findNode(fake.doc, rect.id)!.node.type).toBe("path");
    expect(tool.overlay!(ctx)!.nodes!.map((n) => n.selected)).toEqual([false, true, false, false]);
  });

  it("Delete on a selected rect node converts and deletes it in one exec labelled Eliminar nodos", async () => {
    const { fake, selection, rect, click, key } = setup();
    selection.set([rect.id]);
    click(corner(rect, 0));
    expect(key("Delete")).toBe(true);
    await tick();
    expect(fake.execs).toHaveLength(1);
    expect(fake.execs[0]!.label).toBe("Eliminar nodos");
    const n = findNode(fake.doc, rect.id)!.node as PathNode;
    expect(n.type).toBe("path");
    expect(n.subpaths[0]!.points).toHaveLength(3);
  });
});

describe("nodes tool: corner widgets", () => {
  const corner = (r: { transform: { x: number; y: number }; width: number; height: number }, i: number): Point => ({
    x: r.transform.x + (i === 1 || i === 2 ? r.width : 0),
    y: r.transform.y + (i >= 2 ? r.height : 0),
  });

  it("a selected rect shows four corner widgets in Nodes; none in Select", () => {
    const s = setup();
    s.selection.set([s.rect.id]);
    expect(s.tool.overlay!(s.ctx)!.corners).toHaveLength(4);
    expect(selectTool().overlay?.(s.ctx)?.corners).toBeUndefined();
  });

  it("with node 2 selected only corner 2 has a widget", () => {
    const s = setup();
    s.selection.set([s.rect.id]);
    s.click(corner(s.rect, 2));
    expect(s.tool.overlay!(s.ctx)!.corners).toHaveLength(1);
  });

  it("dragging a widget inward previews and commits one updateNode radius, label Radio, rect stays a rect", async () => {
    const s = setup();
    s.selection.set([s.rect.id]);
    const w = s.tool.overlay!(s.ctx)!.corners![0]!;
    s.tool.onPointerDown(s.at(w), s.ctx);
    s.tool.onPointerMove(s.at({ x: w.x + 4, y: w.y + 4 }), s.ctx);
    expect(s.fake.preview).not.toBeNull();
    s.tool.onPointerUp(s.at({ x: w.x + 4, y: w.y + 4 }), s.ctx);
    await tick();
    expect(s.fake.execs).toHaveLength(1);
    expect(s.fake.execs[0]!.label).toBe("Radio");
    expect(s.fake.execs[0]!.commands.map((c) => c.type)).toEqual(["updateNode"]);
    const n = findNode(s.fake.doc, s.rect.id)!.node as RectNode;
    expect(n.type).toBe("rect");
    expect(n.radius).toEqual([4, 4, 4, 4]);
  });

  it("with corners 0 and 3 selected, dragging sets only those two", async () => {
    const s = setup();
    s.selection.set([s.rect.id]);
    s.click(corner(s.rect, 0));
    s.click(corner(s.rect, 3), { shift: true });
    const ws = s.tool.overlay!(s.ctx)!.corners!;
    expect(ws).toHaveLength(2);
    const w = ws[0]!;
    s.drag(w, { x: w.x + 4, y: w.y + 4 });
    await tick();
    expect((findNode(s.fake.doc, s.rect.id)!.node as RectNode).radius).toEqual([4, 0, 0, 4]);
  });

  it("Esc during a widget drag clears the preview and sends nothing", async () => {
    const s = setup();
    s.selection.set([s.rect.id]);
    const w = s.tool.overlay!(s.ctx)!.corners![0]!;
    s.tool.onPointerDown(s.at(w), s.ctx);
    s.tool.onPointerMove(s.at({ x: w.x + 4, y: w.y + 4 }), s.ctx);
    expect(s.fake.preview).not.toBeNull();
    s.key("Escape");
    expect(s.fake.preview).toBeNull();
    s.tool.onPointerUp(s.at({ x: w.x + 4, y: w.y + 4 }), s.ctx);
    await tick();
    expect(s.fake.execs).toHaveLength(0);
  });

  it("a rect with a radius binding shows no widgets", () => {
    const s = setup();
    (s.rect as RectNode).bindings = [{ property: "radius", variable: "v" }] as RectNode["bindings"];
    s.selection.set([s.rect.id]);
    expect(s.tool.overlay!(s.ctx)!.corners ?? []).toHaveLength(0);
  });

  it("a click on a widget without dragging sends nothing", async () => {
    const s = setup();
    s.selection.set([s.rect.id]);
    const w = s.tool.overlay!(s.ctx)!.corners![0]!;
    s.click(w);
    await tick();
    expect(s.fake.execs).toHaveLength(0);
    expect(findNode(s.fake.doc, s.rect.id)!.node.type).toBe("rect");
  });
});

describe("nodes tool: corner widgets with selected nodes", () => {
  const corner = (r: { transform: { x: number; y: number }; width: number; height: number }, i: number): Point => ({
    x: r.transform.x + (i === 1 || i === 2 ? r.width : 0),
    y: r.transform.y + (i >= 2 ? r.height : 0),
  });
  /** The rect with its tr and br nodes selected. */
  const trBr = () => {
    const s = setup();
    s.selection.set([s.rect.id]);
    s.click(corner(s.rect, 1));
    s.click(corner(s.rect, 2), { shift: true });
    return s;
  };

  it("with tr and br selected, both widgets stay after a radius drag and a second drag sets both", async () => {
    const s = trBr();
    const w = s.tool.overlay!(s.ctx)!.corners![0]!;
    s.drag(w, { x: w.x - 2, y: w.y + 2 });
    await tick();
    expect((findNode(s.fake.doc, s.rect.id)!.node as RectNode).radius).toEqual([0, 2, 2, 0]);
    const ws = s.tool.overlay!(s.ctx)!.corners!;
    expect(ws).toHaveLength(2);
    s.drag(ws[1]!, { x: ws[1]!.x - 1, y: ws[1]!.y - 1 });
    await tick();
    expect((findNode(s.fake.doc, s.rect.id)!.node as RectNode).radius).toEqual([0, 3, 3, 0]);
  });

  it("after a Radio drag the selected nodes are exactly those of tr and br", async () => {
    const s = trBr();
    const w = s.tool.overlay!(s.ctx)!.corners![0]!;
    s.drag(w, { x: w.x - 2, y: w.y + 2 });
    await tick();
    const rect = findNode(s.fake.doc, s.rect.id)!.node as RectNode;
    const want = nodePositions(s.fake.doc, s.rect.id).map((n) => [1, 2].includes(rectCornerOf(rect, n.ref)));
    expect(want.filter(Boolean)).toHaveLength(4);
    expect(s.tool.overlay!(s.ctx)!.nodes!.map((n) => n.selected)).toEqual(want);
  });

  it("mid-drag the widgets are those of the grabbed corners", () => {
    const s = trBr();
    const w = s.tool.overlay!(s.ctx)!.corners![0]!;
    s.tool.onPointerDown(s.at(w), s.ctx);
    s.tool.onPointerMove(s.at({ x: w.x - 2, y: w.y + 2 }), s.ctx);
    expect(s.fake.preview).not.toBeNull();
    expect(s.tool.overlay!(s.ctx)!.corners).toHaveLength(2);
  });

  it("when the rect's rounded corners change by other means (undo of a Radio), its selected nodes are dropped", () => {
    const s = trBr();
    expect(s.tool.overlay!(s.ctx)!.nodes!.filter((n) => n.selected)).toHaveLength(2);
    const doc = structuredClone(s.fake.doc);
    (findNode(doc, s.rect.id)!.node as RectNode).radius = [0, 2, 2, 0];
    s.fake.setDocument(doc);
    expect(s.tool.overlay!(s.ctx)!.nodes!.filter((n) => n.selected)).toHaveLength(0);
    expect(s.tool.overlay!(s.ctx)!.corners).toHaveLength(4);
  });
});

describe("nodes tool: corner widgets on small rects", () => {
  /** The setup's rect resized to `px` screen px a side (zoom 1), selected. */
  const sized = (px: number) => {
    const s = setup();
    const doc = structuredClone(s.fake.doc);
    const r = findNode(doc, s.rect.id)!.node as RectNode;
    r.width = r.height = px / PX_PER_MM;
    s.fake.setDocument(doc);
    s.selection.set([s.rect.id]);
    return { ...s, r };
  };

  it("a press on a corner node of a 12 px rect moves the node, it does not round the corners", async () => {
    const s = sized(12);
    const br = { x: s.r.transform.x + s.r.width, y: s.r.transform.y + s.r.height };
    s.drag(br, { x: br.x + 5, y: br.y });
    await tick();
    expect(s.fake.execs.map((e) => e.label)).toEqual(["Nodos"]);
  });

  it("a rect under 24 px on screen shows no widgets; a 30 px one shows four and its widget still grabs", async () => {
    expect(sized(20).tool.overlay!(sized(20).ctx)!.corners ?? []).toHaveLength(0);
    const s = sized(30);
    const ws = s.tool.overlay!(s.ctx)!.corners!;
    expect(ws).toHaveLength(4);
    s.drag(ws[0]!, { x: ws[0]!.x + 1, y: ws[0]!.y + 1 });
    await tick();
    expect(s.fake.execs.map((e) => e.label)).toEqual(["Radio"]);
  });

  it("inside a group scaled 0.2, a press on a corner node moves the node", async () => {
    const s = setup();
    const { createGroup } = await import("@vector/core");
    const r = createRect({ name: "big", width: 40, height: 40 });
    const g = createGroup([r], { transform: { x: 0, y: 0, rotation: 0, scaleX: 0.2, scaleY: 0.2 } });
    s.fake.doc.layers[0]!.children = [g];
    s.fake.setDocument(s.fake.doc);
    s.selection.set([r.id]);
    const tl = nodePositions(s.fake.doc, r.id)[0]!.p;
    s.drag(tl, { x: tl.x - 3, y: tl.y });
    await tick();
    expect(s.fake.execs.map((e) => e.label)).toEqual(["Nodos"]);
  });
});

describe("nodes tool: edge cases", () => {
  it("a node drag inside a rotated group lands the node at the pointer in page space", async () => {
    const { fake, selection, path, click, drag } = setup();
    const { createGroup } = await import("@vector/core");
    const g = createGroup([path], { transform: { x: 50, y: 50, rotation: 90, scaleX: 1, scaleY: 1 } });
    fake.doc.layers[0]!.children = [g];
    fake.setDocument(fake.doc);
    selection.set([path.id]);
    const from = nodePositions(fake.doc, path.id)[1]!.p;
    click(from);
    const to = { x: from.x + 7, y: from.y - 4 };
    drag(from, to);
    await tick();
    expect(fake.execs.map((e) => e.label)).toEqual(["Nodos"]);
    const landed = nodePositions(fake.doc, path.id)[1]!.p;
    expect(landed.x).toBeCloseTo(to.x, 6);
    expect(landed.y).toBeCloseTo(to.y, 6);
  });

  it("deleting every node of a path sends one Eliminar nodos with a deleteNode and the selection drops the id", async () => {
    const { fake, selection, path, drag, key } = setup([pt(0, 0), pt(10, 0)]);
    selection.set([path.id]);
    drag({ x: -5, y: -5 }, { x: 15, y: 5 });
    expect(key("Delete")).toBe(true);
    await tick();
    expect(fake.execs).toHaveLength(1);
    expect(fake.execs[0]!.label).toBe("Eliminar nodos");
    expect(fake.execs[0]!.commands.map((c) => c.type)).toContain("deleteNode");
    selection.prune(fake.doc);
    expect(selection.ids).toEqual([]);
  });

  it("where a handle and a node overlap, the press grabs the handle", async () => {
    const { fake, selection, path, click, drag, subpath } = setup([
      pt(0, 0),
      pt(10, 0, { kind: "smooth", in: { x: 5, y: 0 }, out: { x: 10.3, y: 0 } }),
      pt(20, 0),
    ]);
    selection.set([path.id]);
    click({ x: 10, y: 0 });
    drag({ x: 10, y: 0 }, { x: 10, y: 6 });
    await tick();
    expect(subpath().points[1]).toMatchObject({ x: 10, y: 0 });
    expect(subpath().points[1]!.out!.y).toBeCloseTo(6, 6);
  });

  it("Supr with the nodes of a line selected sends nothing and the line stays", async () => {
    const { fake, selection, ctx, tool, at, key } = setup();
    const line = createLine({ points: [{ x: 0, y: 50 }, { x: 40, y: 50 }] });
    fake.doc.layers[0]!.children.push(line);
    fake.setDocument(fake.doc);
    selection.set([line.id]);
    tool.onPointerDown(at({ x: 0, y: 50 }), ctx);
    tool.onPointerUp(at({ x: 0, y: 50 }), ctx);
    expect(key("Delete")).toBe(true);
    await tick();
    expect(fake.execs).toHaveLength(0);
    expect(findNode(fake.doc, line.id)).not.toBeNull();
  });
});

describe("nodes tool: a selected group shows what it holds", () => {
  const grouped = async () => {
    const s = setup();
    const { createGroup } = await import("@vector/core");
    const rect = createRect({ name: "gr", width: 40, height: 20, radius: [7, 7, 7, 7], transform: { x: 100, y: 100, rotation: 0, scaleX: 1, scaleY: 1 } });
    const inner = createGroup([s.path]);
    const g = createGroup([rect, inner]);
    s.fake.doc.layers[0]!.children = [g];
    s.fake.setDocument(s.fake.doc);
    s.selection.set([g.id]);
    return { ...s, rect, g };
  };

  it("shows the nodes of every rect and path inside, nested groups too, and the rect's corner widgets", async () => {
    const { tool, ctx } = await grouped();
    const o = tool.overlay!(ctx)!;
    // rect with 4 rounded corners: 8 nodes; path: 3 nodes
    expect(o.nodes).toHaveLength(11);
    expect(o.corners).toHaveLength(4);
    expect(o.hint).toBeUndefined();
  });

  it("dragging a node of the grouped rect converts it in one exec and keeps the group selected", async () => {
    const { fake, selection, rect, g, drag } = await grouped();
    const n = nodePositions(fake.doc, rect.id)[0]!.p;
    drag(n, { x: n.x + 5, y: n.y });
    await tick();
    expect(fake.execs).toHaveLength(1);
    expect(fake.execs[0]!.label).toBe("Nodos");
    expect(findNode(fake.doc, rect.id)!.node.type).toBe("path");
    expect(selection.ids).toEqual([g.id]);
  });

  it("an ellipse inside the selected group shows its 4 editable nodes", async () => {
    const { fake, tool, ctx, g } = await grouped();
    const before = tool.overlay!(ctx)!.nodes!.length;
    const e = createEllipse({ name: "e" });
    (findNode(fake.doc, g.id)!.node as { children: unknown[] }).children.push(e);
    fake.setDocument(fake.doc);
    const o = tool.overlay!(ctx)!;
    expect(o.hint).toBeUndefined();
    expect(o.nodes).toHaveLength(before + 4);
  });

  it("a locked rect inside the group shows nothing", async () => {
    const { fake, tool, ctx, rect } = await grouped();
    (findNode(fake.doc, rect.id)!.node as RectNode).locked = true;
    fake.setDocument(fake.doc);
    const o = tool.overlay!(ctx)!;
    expect(o.nodes).toHaveLength(3);
    expect(o.corners).toBeUndefined();
  });
});

describe("nodes tool: moving whole objects", () => {
  const tx = (doc: Parameters<typeof findNode>[0], id: string) => {
    const t = (findNode(doc, id)!.node as { transform: { x: number; y: number } }).transform;
    return { x: t.x, y: t.y };
  };

  it("dragging the body of an unselected rect selects it and moves it in one exec labelled Mover; it stays a rect", async () => {
    const { fake, selection, rect, drag } = setup();
    drag({ x: 105, y: 105 }, { x: 115, y: 108 });
    await tick();
    expect(selection.ids).toEqual([rect.id]);
    expect(fake.execs).toHaveLength(1);
    expect(fake.execs[0]!.label).toBe("Mover");
    expect(tx(fake.doc, rect.id)).toEqual({ x: 110, y: 103 });
    expect(findNode(fake.doc, rect.id)!.node.type).toBe("rect");
  });

  it("dragging a selected object moves every selected object", async () => {
    const { fake, selection, rect, path, drag } = setup();
    selection.set([rect.id, path.id]);
    const before = tx(fake.doc, path.id);
    drag({ x: 105, y: 105 }, { x: 110, y: 105 });
    await tick();
    expect(fake.execs).toHaveLength(1);
    expect(tx(fake.doc, rect.id)).toEqual({ x: 105, y: 100 });
    expect(tx(fake.doc, path.id)).toEqual({ x: before.x + 5, y: before.y });
  });

  it("dragging a segment of a selected path moves the path; a click on it still adds a node", async () => {
    const { fake, selection, path, drag, click, subpath } = setup();
    selection.set([path.id]);
    const before = tx(fake.doc, path.id);
    drag({ x: 5, y: 0 }, { x: 5, y: 10 });
    await tick();
    expect(fake.execs.map((x) => x.label)).toEqual(["Mover"]);
    expect(tx(fake.doc, path.id)).toEqual({ x: before.x, y: before.y + 10 });
    expect(subpath().points).toHaveLength(3);
    click({ x: before.x + 15, y: before.y + 10 });
    await tick();
    expect(fake.execs.map((x) => x.label)).toEqual(["Mover", "Agregar nodo"]);
  });

  it("inside a selected group only the dragged object moves, and the group stays selected", async () => {
    const { fake, selection, rect, path, drag } = setup();
    const { createGroup } = await import("@vector/core");
    const g = createGroup([path, rect]);
    fake.doc.layers[0]!.children = [g];
    fake.setDocument(fake.doc);
    selection.set([g.id]);
    const pathBefore = tx(fake.doc, path.id);
    drag({ x: 105, y: 105 }, { x: 105, y: 115 });
    await tick();
    expect(tx(fake.doc, rect.id)).toEqual({ x: 100, y: 110 });
    expect(tx(fake.doc, path.id)).toEqual(pathBefore);
    expect(selection.ids).toEqual([g.id]);
  });

  it("the move previews while dragging and Esc cancels it without an exec", () => {
    const { fake, tool, ctx, at, key } = setup();
    tool.onPointerDown(at({ x: 105, y: 105 }), ctx);
    tool.onPointerMove(at({ x: 120, y: 105 }), ctx);
    expect(fake.previews.at(-1)?.length ?? 0).toBeGreaterThan(0);
    key("Escape");
    expect(fake.previews.at(-1)).toBeNull();
    tool.onPointerUp(at({ x: 120, y: 105 }), ctx);
    expect(fake.execs).toHaveLength(0);
  });

  it("a click on a selected object's body without dragging sends nothing and keeps it selected", async () => {
    const { fake, selection, rect, click } = setup();
    selection.set([rect.id]);
    click({ x: 105, y: 105 });
    await tick();
    expect(fake.execs).toHaveLength(0);
    expect(selection.ids).toEqual([rect.id]);
  });
});

describe("nodes tool: images behave like Select while picking inside groups", () => {
  function setupImages() {
    const s = setup();
    const img1 = createImage("a1", {
      name: "img1",
      width: 40,
      height: 20,
      transform: { x: 10, y: 20, rotation: 0, scaleX: 1, scaleY: 1 },
    });
    const img2 = createImage("a2", {
      name: "img2",
      width: 30,
      height: 20,
      transform: { x: 80, y: 20, rotation: 0, scaleX: 1, scaleY: 1 },
    });
    s.fake.doc.layers[0]!.children = [img1, img2];
    s.fake.setDocument(s.fake.doc);
    const img = (id: string) => findNode(s.fake.doc, id)!.node as ImageNode;
    return { ...s, img1, img2, img };
  }

  it("selecting an image shows the normal selection frame and hover cursors (handles, rotate, move)", () => {
    const { selection, tool, ctx, img1, click } = setupImages();
    click({ x: 25, y: 30 });
    expect(selection.ids).toEqual([img1.id]);
    const o = tool.overlay!(ctx)!;
    expect(o.selection).toBeDefined();
    expect(o.selection!.box).toEqual({ x: 0, y: 0, width: 40, height: 20 });
    expect(o.nodes).toBeUndefined();
    expect(o.hint).toBeUndefined();

    const fg = frameGeometry(o.selection!, ctx.viewport);
    const se = fg.handles.find((h) => h.handle === "se")!.at;
    expect(tool.cursorAt!({ screen: se, alt: false }, ctx)).toBe("nwse-resize");
    expect(tool.cursorAt!({ screen: fg.rotate, alt: false }, ctx)).toBe(ROTATE_CURSOR);
    expect(tool.cursorAt!({ screen: ctx.viewport.toScreen({ x: 25, y: 30 }), alt: false }, ctx)).toBe("move");
    expect(tool.cursorAt!({ screen: ctx.viewport.toScreen({ x: 200, y: 200 }), alt: false }, ctx)).toBe("default");
  });

  it("picks an image inside nested groups and clipped groups without entering scope", () => {
    const { fake, selection, tool, ctx, img1, click } = setupImages();
    const mask = createRect({
      name: "mask",
      width: 20,
      height: 10,
      transform: { x: 20, y: 25, rotation: 0, scaleX: 1, scaleY: 1 },
    });
    const clipped = createGroup([mask, img1], { clip: true });
    const outer = createGroup([clipped]);
    fake.doc.layers[0]!.children = [outer];
    fake.setDocument(fake.doc);

    click({ x: 30, y: 30 });
    expect(selection.ids).toEqual([img1.id]);
    expect(selection.scope).toBeNull();
    expect(tool.overlay!(ctx)!.selection?.box).toEqual({ x: 0, y: 0, width: 40, height: 20 });
  });

  it("clicking an image inside an already-selected group selects the image itself with its frame", () => {
    const { fake, selection, tool, ctx, img1, click } = setupImages();
    const mask = createRect({
      name: "mask",
      width: 20,
      height: 10,
      transform: { x: 20, y: 25, rotation: 0, scaleX: 1, scaleY: 1 },
    });
    const clipped = createGroup([mask, img1], { clip: true });
    fake.doc.layers[0]!.children = [clipped];
    fake.setDocument(fake.doc);

    selection.set([clipped.id]);
    expect(tool.overlay!(ctx)!.selection).toBeUndefined();
    expect(tool.overlay!(ctx)!.nodes).toHaveLength(4);

    click({ x: 30, y: 30 });
    expect(selection.ids).toEqual([img1.id]);
    expect(tool.overlay!(ctx)!.selection).toBeDefined();
    expect(tool.overlay!(ctx)!.nodes).toBeUndefined();
  });

  it("dragging a resize handle of a clipped image (even outside its mask) resizes only the image with a size pill", async () => {
    const { fake, selection, tool, ctx, overlays, img1, img, at } = setupImages();
    const mask = createRect({
      name: "mask",
      width: 20,
      height: 10,
      transform: { x: 20, y: 25, rotation: 0, scaleX: 1, scaleY: 1 },
    });
    const clipped = createGroup([mask, img1], { clip: true });
    fake.doc.layers[0]!.children = [clipped];
    fake.setDocument(fake.doc);

    selection.set([img1.id]);
    const fg = frameGeometry(tool.overlay!(ctx)!.selection!, ctx.viewport);
    const sePage = ctx.viewport.toPage(fg.handles.find((h) => h.handle === "se")!.at);
    // SE handle is at (50, 40), outside mask (20..40, 25..35)
    tool.onPointerDown(at(sePage), ctx);
    expect(tool.cursor).toBe("nwse-resize");
    tool.onPointerMove(at({ x: sePage.x + 10, y: sePage.y + 5 }), ctx);
    expect(fake.preview).not.toBeNull();
    expect(overlays.at(-1)?.label).toBe("50 × 25 mm");
    tool.onPointerUp(at({ x: sePage.x + 10, y: sePage.y + 5 }), ctx);
    await tick();

    expect(fake.execs.map((e) => e.label)).toEqual(["Escalar"]);
    expect(img(img1.id).width).toBeCloseTo(50, 6);
    expect(img(img1.id).height).toBeCloseTo(25, 6);
    expect((findNode(fake.doc, mask.id)!.node as RectNode).width).toBe(20);
  });

  it("dragging the rotation handle of a selected image shows the angle pill and commits Rotar", async () => {
    const { fake, selection, tool, ctx, overlays, img1, img, at } = setupImages();
    selection.set([img1.id]);
    const fg = frameGeometry(tool.overlay!(ctx)!.selection!, ctx.viewport);
    const rotPage = ctx.viewport.toPage(fg.rotate);
    // Center is (30, 30); rotate handle is straight above at (30, <20). Drag to the right of center -> +90°.
    tool.onPointerDown(at(rotPage), ctx);
    expect(tool.cursor).toBe(ROTATE_CURSOR);
    tool.onPointerMove(at({ x: 50, y: 30 }, { shift: true }), ctx);
    expect(overlays.at(-1)?.label).toBe("90°");
    tool.onPointerUp(at({ x: 50, y: 30 }, { shift: true }), ctx);
    await tick();

    expect(fake.execs.map((e) => e.label)).toEqual(["Rotar"]);
    expect(img(img1.id).transform.rotation).toBeCloseTo(90, 6);
  });

  it("dragging a selected image moves it with move cursor and size pill; Esc cancels", async () => {
    const { fake, selection, tool, ctx, overlays, img1, img, at, key } = setupImages();
    selection.set([img1.id]);
    tool.onPointerDown(at({ x: 25, y: 30 }), ctx);
    expect(tool.cursor).toBe("move");
    tool.onPointerMove(at({ x: 35, y: 30 }), ctx);
    expect(overlays.at(-1)?.label).toBe("40 × 20 mm");
    expect(key("Escape")).toBe(true);
    expect(fake.previews.at(-1)).toBeNull();
    tool.onPointerUp(at({ x: 35, y: 30 }), ctx);
    await tick();
    expect(fake.execs).toHaveLength(0);
    expect(img(img1.id).transform.x).toBe(10);

    tool.onPointerDown(at({ x: 25, y: 30 }), ctx);
    tool.onPointerMove(at({ x: 35, y: 35 }), ctx);
    tool.onPointerUp(at({ x: 35, y: 35 }), ctx);
    await tick();
    expect(fake.execs.map((e) => e.label)).toEqual(["Mover"]);
    expect(img(img1.id).transform).toMatchObject({ x: 20, y: 25 });
  });

  it("Shift+click toggles images across groups and clicking one of them narrows selection", async () => {
    const { fake, selection, tool, ctx, img1, img2, click, drag, img } = setupImages();
    const g1 = createGroup([img1]);
    const g2 = createGroup([img2]);
    fake.doc.layers[0]!.children = [g1, g2];
    fake.setDocument(fake.doc);

    click({ x: 25, y: 30 });
    expect(selection.ids).toEqual([img1.id]);
    click({ x: 90, y: 30 }, { shift: true });
    expect(selection.ids).toEqual([img1.id, img2.id]);
    expect(tool.overlay!(ctx)!.selection?.box).toEqual({ x: 10, y: 20, width: 100, height: 20 });

    // Drag moves both selected images together
    drag({ x: 25, y: 30 }, { x: 30, y: 30 });
    await tick();
    expect(img(img1.id).transform.x).toBeCloseTo(15, 6);
    expect(img(img2.id).transform.x).toBeCloseTo(85, 6);

    // Click on img1 without drag narrows selection to img1
    click({ x: 30, y: 30 });
    expect(selection.ids).toEqual([img1.id]);

    // Shift+click on img1 deselects it
    click({ x: 30, y: 30 }, { shift: true });
    expect(selection.ids).toEqual([]);
  });

  it("deleting an image mid-resize cancels the drag and reports NODE_GONE", async () => {
    const { fake, selection, tool, ctx, img1, at } = setupImages();
    selection.set([img1.id]);
    const fg = frameGeometry(tool.overlay!(ctx)!.selection!, ctx.viewport);
    const sePage = ctx.viewport.toPage(fg.handles.find((h) => h.handle === "se")!.at);
    tool.onPointerDown(at(sePage), ctx);
    tool.onPointerMove(at({ x: sePage.x + 10, y: sePage.y + 5 }), ctx);

    const without = createDocument();
    without.layers[0]!.children = [];
    fake.setDocument(without);

    expect(fake.previews.at(-1)).toBeNull();
    expect(fake.notices).toEqual([{ kind: "error", code: "NODE_GONE", message: "El objeto ya no existe" }]);
    tool.onPointerUp(at({ x: sePage.x + 10, y: sePage.y + 5 }), ctx);
    await tick();
    expect(fake.execs).toHaveLength(0);
  });

  it("clicking a shape inside a group after selecting an image returns to node editing", () => {
    const { fake, selection, tool, ctx, img1, click } = setupImages();
    const r = createRect({ name: "r", width: 20, height: 20, transform: { x: 120, y: 20, rotation: 0, scaleX: 1, scaleY: 1 } });
    const g = createGroup([img1, r]);
    fake.doc.layers[0]!.children = [g];
    fake.setDocument(fake.doc);

    click({ x: 25, y: 30 });
    expect(selection.ids).toEqual([img1.id]);
    expect(tool.overlay!(ctx)!.selection).toBeDefined();

    click({ x: 130, y: 30 });
    expect(selection.ids).toEqual([r.id]);
    expect(tool.overlay!(ctx)!.selection).toBeUndefined();
    expect(tool.overlay!(ctx)!.nodes).toHaveLength(4);
  });
});

describe("nodes tool: non-path objects (text, ellipse, bound rect) can be selected and transformed", () => {
  it("clicking a text (standalone or inside a group) selects it with a selection frame and supports drag/resize/rotate", async () => {
    const s = setup();
    const txt = createText({
      name: "titulo",
      content: "HUGO",
      width: 40,
      height: 12,
      transform: { x: 20, y: 30, rotation: 0, scaleX: 1, scaleY: 1 },
    });
    const g = createGroup([txt], { name: "Textos" });
    s.fake.doc.layers[0]!.children = [g];
    s.fake.setDocument(s.fake.doc);

    // Clicking text inside an unselected group picks the text itself with a frame
    s.click({ x: 35, y: 36 });
    expect(s.selection.ids).toEqual([txt.id]);
    const o = s.tool.overlay!(s.ctx)!;
    expect(o.selection).toBeDefined();
    expect(o.selection!.box).toEqual({ x: 0, y: 0, width: 40, height: 12 });
    expect(o.hint).toBeUndefined();
    expect(s.tool.cursorAt!({ screen: s.ctx.viewport.toScreen({ x: 35, y: 36 }), alt: false }, s.ctx)).toBe("move");

    // Drag moves the selected text
    s.drag({ x: 35, y: 36 }, { x: 45, y: 40 });
    await tick();
    expect(s.fake.execs.map((e) => e.label)).toEqual(["Mover"]);
    expect((findNode(s.fake.doc, txt.id)!.node as TextNode).transform).toMatchObject({ x: 30, y: 34 });

    // Selecting the enclosing group and then clicking the text selects the text directly
    s.selection.set([g.id]);
    s.click({ x: 45, y: 40 });
    expect(s.selection.ids).toEqual([txt.id]);
    expect(s.tool.overlay!(s.ctx)!.selection).toBeDefined();
  });

  it("double-clicking a text in the Nodes tool invokes onDoubleClickText", () => {
    const s = setup();
    const txt = createText({
      content: "HUGO",
      width: 40,
      height: 12,
      transform: { x: 20, y: 30, rotation: 0, scaleX: 1, scaleY: 1 },
    });
    s.fake.doc.layers[0]!.children = [txt];
    s.fake.setDocument(s.fake.doc);

    const edited: string[] = [];
    const tool = nodesTool({
      onDoubleClickText: (node) => {
        edited.push(node.id);
        return true;
      },
    });
    tool.onPointerDown(s.at({ x: 35, y: 36 }, { detail: 2 }), s.ctx);
    tool.onPointerUp(s.at({ x: 35, y: 36 }, { detail: 2 }), s.ctx);
    expect(edited).toEqual([txt.id]);
  });

  it("clicking an ellipse selects it with 4 editable nodes, dragging its body moves it, and dragging a node converts it to a path", async () => {
    const s = setup();
    const ellipse = createEllipse({
      name: "circulo",
      width: 20,
      height: 20,
      transform: { x: 10, y: 10, rotation: 0, scaleX: 1, scaleY: 1 },
    });
    s.fake.doc.layers[0]!.children = [ellipse];
    s.fake.setDocument(s.fake.doc);

    s.click({ x: 20, y: 20 });
    expect(s.selection.ids).toEqual([ellipse.id]);
    const o = s.tool.overlay!(s.ctx)!;
    expect(o.nodes).toHaveLength(4);
    expect(o.hint).toBeUndefined();

    // Dragging the body moves the ellipse whole
    s.drag({ x: 20, y: 20 }, { x: 30, y: 25 });
    await tick();
    expect(s.fake.execs.map((e) => e.label)).toEqual(["Mover"]);
    expect(findNode(s.fake.doc, ellipse.id)!.node.transform).toMatchObject({ x: 20, y: 15 });

    // Dragging the rightmost node (at x=40, y=25) converts to path in 1 step
    s.drag({ x: 40, y: 25 }, { x: 45, y: 25 });
    await tick();
    expect(findNode(s.fake.doc, ellipse.id)!.node.type).toBe("path");
  });

  it("shows corner widgets on sharp straight vertices of a PathNode and dragging rounds them", async () => {
    const s = setup();
    const square = createPath({
      name: "cuadro",
      transform: { x: 10, y: 10, rotation: 0, scaleX: 1, scaleY: 1 },
      subpaths: [
        {
          closed: true,
          points: [
            { x: 0, y: 0, in: null, out: null, kind: "corner" },
            { x: 40, y: 0, in: null, out: null, kind: "corner" },
            { x: 40, y: 40, in: null, out: null, kind: "corner" },
            { x: 0, y: 40, in: null, out: null, kind: "corner" },
          ],
        },
      ],
    });
    s.fake.doc.layers[0]!.children = [square];
    s.fake.setDocument(s.fake.doc);
    s.selection.set([square.id]);

    const o = s.tool.overlay!(s.ctx)!;
    expect(o.corners).toHaveLength(4);
    const w0 = o.corners![0]!;
    s.drag(w0, { x: w0.x + 5, y: w0.y + 5 });
    await tick();
    expect(s.fake.execs.at(-1)!.label).toBe("Redondear esquinas");
    const updated = findNode(s.fake.doc, square.id)!.node as PathNode;
    // All 4 sharp corners replaced with 2 tangent points each => 8 points with curved handles
    expect(updated.subpaths[0]!.points).toHaveLength(8);
    expect(updated.subpaths[0]!.points.some((p) => p.out !== null)).toBe(true);
  });
});
