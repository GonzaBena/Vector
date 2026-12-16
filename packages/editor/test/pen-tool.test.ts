import { describe, expect, it } from "vitest";
import { createDocument, type Command, type PathNode, type Point } from "@vector/core";
import type { DocStore } from "../src/doc/doc-store";
import { Selection } from "../src/edit/selection";
import { Snapper } from "../src/edit/snapper";
import { penTool } from "../src/tools/pen";
import type { Overlay, ToolContext, ToolPointer } from "../src/tools/types";
import { PEN_CLOSE_CURSOR, PEN_CONTINUE_CURSOR } from "../src/view/cursors";
import { ViewState } from "../src/view/view-state";
import { FakeDocStore } from "./fake-doc-store";

function setup(doc = createDocument()) {
  const fake = new FakeDocStore(doc);
  const store = fake as unknown as DocStore;
  const view = new ViewState();
  const viewport = view.viewport;
  viewport.setSize(1000, 800);
  const selection = new Selection();
  const overlays: (Overlay | null)[] = [];
  const measureText = (n: { width: number; height: number }) => ({ x: 0, y: 0, width: n.width, height: n.height });
  const switched: string[] = [];
  const ctx: ToolContext = {
    store,
    viewport,
    selection,
    setOverlay: (o) => overlays.push(o),
    measureText,
    snapper: (exclude) => new Snapper(store.getSnapshot().document!, exclude, viewport, view.getSnapshot(), measureText),
    setTool: (id) => void switched.push(id),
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
  return { fake, ctx, selection, at, overlays, switched };
}
type Setup = ReturnType<typeof setup>;
const tick = () => new Promise((r) => setTimeout(r, 0));
const key = (k: string) => new KeyboardEvent("keydown", { key: k });

function click(s: Setup, tool: ReturnType<typeof penTool>, p: Point, mods: Partial<ToolPointer> = {}) {
  tool.onPointerDown(s.at(p, mods), s.ctx);
  tool.onPointerUp(s.at(p, mods), s.ctx);
}
function drag(s: Setup, tool: ReturnType<typeof penTool>, a: Point, b: Point) {
  tool.onPointerDown(s.at(a), s.ctx);
  tool.onPointerMove(s.at(b), s.ctx);
  tool.onPointerUp(s.at(b), s.ctx);
}
function made(s: Setup): PathNode {
  expect(s.fake.execs).toHaveLength(1);
  const c = s.fake.execs[0]!.commands.filter((x): x is Extract<Command, { type: "createNode" }> => x.type === "createNode");
  expect(c).toHaveLength(1);
  return c[0]!.node as PathNode;
}

describe("pen tool", () => {
  it("three clicks and Enter make one open path of 3 corner points, without fill", async () => {
    const s = setup();
    const t = penTool();
    click(s, t, { x: 0, y: 0 });
    click(s, t, { x: 10, y: 0 });
    click(s, t, { x: 10, y: 10 });
    expect(s.fake.execs).toHaveLength(0);
    expect(t.onKey!(key("Enter"), s.ctx)).toBe(true);
    await tick();
    const n = made(s);
    expect(s.fake.execs[0]!.label).toBe("Trazado");
    expect(n.subpaths).toHaveLength(1);
    expect(n.subpaths[0]!.closed).toBe(false);
    expect(n.subpaths[0]!.points.map((p) => [p.x, p.y, p.kind])).toEqual([
      [0, 0, "corner"],
      [10, 0, "corner"],
      [10, 10, "corner"],
    ]);
    expect(n.style.fill).toBeNull();
    expect(s.selection.ids).toEqual([n.id]);
  });

  it("points are relative to the first node, whose page position is the transform", async () => {
    const s = setup();
    const t = penTool();
    click(s, t, { x: 20, y: 30 });
    click(s, t, { x: 30, y: 30 });
    t.onKey!(key("Enter"), s.ctx);
    await tick();
    const n = made(s);
    expect([n.transform.x, n.transform.y, n.transform.rotation, n.transform.scaleX]).toEqual([20, 30, 0, 1]);
    expect(n.subpaths[0]!.points.map((p) => [p.x, p.y])).toEqual([[0, 0], [10, 0]]);
  });

  it("click and drag makes a symmetric node with out at the pointer and in mirrored", async () => {
    const s = setup();
    const t = penTool();
    click(s, t, { x: 0, y: 0 });
    drag(s, t, { x: 10, y: 0 }, { x: 15, y: 0 });
    t.onKey!(key("Enter"), s.ctx);
    await tick();
    const p = made(s).subpaths[0]!.points[1]!;
    expect(p.kind).toBe("symmetric");
    expect(p.out).toEqual({ x: 15, y: 0 });
    expect(p.in).toEqual({ x: 5, y: 0 });
    expect(made(s).subpaths[0]!.points[0]!.in).toBeNull();
  });

  it("three clicks and a click on the first node close the path, with fill", async () => {
    const s = setup();
    const t = penTool();
    click(s, t, { x: 0, y: 0 });
    click(s, t, { x: 10, y: 0 });
    click(s, t, { x: 10, y: 10 });
    click(s, t, { x: 0, y: 0 });
    await tick();
    const n = made(s);
    expect(n.subpaths[0]!.closed).toBe(true);
    expect(n.subpaths[0]!.points).toHaveLength(3);
    expect(n.style.fill).not.toBeNull();
  });

  it("Esc with one node sends nothing; with two it finishes open", async () => {
    const s = setup();
    const t = penTool();
    click(s, t, { x: 0, y: 0 });
    expect(t.onKey!(key("Escape"), s.ctx)).toBe(true);
    await tick();
    expect(s.fake.execs).toHaveLength(0);
    expect(t.onKey!(key("Escape"), s.ctx)).toBe(false);
    click(s, t, { x: 0, y: 0 });
    click(s, t, { x: 5, y: 5 });
    t.onKey!(key("Escape"), s.ctx);
    await tick();
    expect(made(s).subpaths[0]!.points).toHaveLength(2);
  });

  it("Backspace removes the last node; with none drawn it falls through", async () => {
    const s = setup();
    const t = penTool();
    expect(t.onKey!(key("Backspace"), s.ctx)).toBe(false);
    click(s, t, { x: 0, y: 0 });
    click(s, t, { x: 10, y: 0 });
    expect(t.onKey!(key("Backspace"), s.ctx)).toBe(true);
    t.onKey!(key("Enter"), s.ctx);
    await tick();
    expect(s.fake.execs).toHaveLength(0);
    click(s, t, { x: 3, y: 3 });
    click(s, t, { x: 4, y: 4 });
    t.onKey!(key("Backspace"), s.ctx);
    click(s, t, { x: 7, y: 7 });
    t.onKey!(key("Enter"), s.ctx);
    await tick();
    expect(made(s).subpaths[0]!.points.map((p) => [p.x, p.y])).toEqual([[0, 0], [4, 4]]);
  });

  it("Delete while drawing removes the last node like Backspace; with none drawn it falls through", async () => {
    const s = setup();
    const t = penTool();
    expect(t.onKey!(key("Delete"), s.ctx)).toBe(false);
    click(s, t, { x: 0, y: 0 });
    click(s, t, { x: 10, y: 0 });
    click(s, t, { x: 20, y: 0 });
    expect(t.onKey!(key("Delete"), s.ctx)).toBe(true);
    t.onKey!(key("Enter"), s.ctx);
    await tick();
    expect(made(s).subpaths[0]!.points.map((p) => [p.x, p.y])).toEqual([[0, 0], [10, 0]]);
  });

  it("Shift puts the node on the 45° diagonal from the previous one", async () => {
    const s = setup();
    const t = penTool();
    click(s, t, { x: 0, y: 0 });
    click(s, t, { x: 10, y: 9 }, { shift: true });
    t.onKey!(key("Enter"), s.ctx);
    await tick();
    const p = made(s).subpaths[0]!.points[1]!;
    expect(p.x).toBeCloseTo(p.y, 9);
    expect(p.x).toBeCloseTo(9.5, 9);
  });

  it("changing tool finishes it open; under 2 nodes it is discarded", async () => {
    const s = setup();
    const t = penTool();
    click(s, t, { x: 0, y: 0 });
    click(s, t, { x: 10, y: 0 });
    t.onDeactivate!(s.ctx);
    await tick();
    expect(made(s).subpaths[0]!.closed).toBe(false);
    click(s, t, { x: 1, y: 1 });
    t.onDeactivate!(s.ctx);
    await tick();
    expect(s.fake.execs).toHaveLength(1);
  });

  it("the overlay shows the path and a rubber segment to the pointer; nothing exists in the document", () => {
    const s = setup();
    const t = penTool();
    click(s, t, { x: 0, y: 0 });
    click(s, t, { x: 10, y: 0 });
    t.onHover!(s.at({ x: 20, y: 5 }), s.ctx);
    const o = t.overlay!(s.ctx)!;
    expect(o.nodes).toHaveLength(2);
    expect(o.outline![0]!.at(-1)).toMatchObject({ type: "L", x: 20, y: 5 });
    expect(s.fake.execs).toHaveLength(0);
  });

  it("Backspace, Enter and Esc during a press, or with Ctrl, are consumed and change nothing", async () => {
    const s = setup();
    const t = penTool();
    click(s, t, { x: 0, y: 0 });
    click(s, t, { x: 10, y: 0 });
    t.onPointerDown(s.at({ x: 20, y: 0 }), s.ctx);
    for (const k of ["Backspace", "Enter", "Escape"]) expect(t.onKey!(key(k), s.ctx)).toBe(true);
    t.onPointerUp(s.at({ x: 20, y: 0 }), s.ctx);
    expect(t.onKey!(new KeyboardEvent("keydown", { key: "Backspace", ctrlKey: true }), s.ctx)).toBe(true);
    t.onKey!(key("Enter"), s.ctx);
    await tick();
    expect(made(s).subpaths[0]!.points).toHaveLength(3);
  });

  it("a press on the sole first node adds no node", async () => {
    const s = setup();
    const t = penTool();
    click(s, t, { x: 0, y: 0 });
    click(s, t, { x: 0, y: 0 });
    click(s, t, { x: 10, y: 0 });
    t.onKey!(key("Enter"), s.ctx);
    await tick();
    expect(made(s).subpaths[0]!.points).toHaveLength(2);
  });

  it("Ctrl disables snapping: the pointer stays raw", async () => {
    const s = setup(createDocument({ width: 297 }));
    const mm2 = 2 / s.ctx.viewport.pxPerMm();
    const t = penTool();
    click(s, t, { x: 20, y: 10 });
    click(s, t, { x: 148.5 - mm2, y: 40 }, { ctrl: true });
    t.onKey!(key("Enter"), s.ctx);
    await tick();
    expect(made(s).subpaths[0]!.points[1]!.x).toBeCloseTo(128.5 - mm2, 9);
  });

  it("with no layers the exec creates Capa 1 first", async () => {
    const doc = createDocument();
    doc.layers = [];
    const s = setup(doc);
    const t = penTool();
    click(s, t, { x: 0, y: 0 });
    click(s, t, { x: 10, y: 0 });
    t.onKey!(key("Enter"), s.ctx);
    await tick();
    expect(s.fake.execs).toHaveLength(1);
    const cmds = s.fake.execs[0]!.commands;
    expect(cmds.map((c) => c.type)).toEqual(["createLayer", "createNode"]);
    expect((cmds[0] as Extract<Command, { type: "createLayer" }>).layer.name).toBe("Capa 1");
  });

  it("continues an open path from its last point, adds a 3rd point and closes it via updateNode", async () => {
    const s = setup();
    const t = penTool();
    // Draw an open 2-point path from (10, 10) to (30, 10) and finish with Enter.
    click(s, t, { x: 10, y: 10 });
    click(s, t, { x: 30, y: 10 });
    t.onKey!(key("Enter"), s.ctx);
    await tick();
    const created = made(s);
    expect(created.subpaths[0]!.closed).toBe(false);

    // Idle hover over its endpoint shows the continue cursor.
    expect(t.cursorAt!({ screen: s.ctx.viewport.toScreen({ x: 30, y: 10 }), alt: false }, s.ctx)).toBe(PEN_CONTINUE_CURSOR);

    // Click last point, add (30, 30), then close on (10, 10).
    click(s, t, { x: 30, y: 10 });
    click(s, t, { x: 30, y: 30 });
    click(s, t, { x: 10, y: 10 });
    await tick();

    expect(s.fake.execs).toHaveLength(2);
    expect(s.fake.execs[1]!.label).toBe("Trazado");
    expect(s.fake.execs[1]!.commands).toHaveLength(1);
    const upd = s.fake.execs[1]!.commands[0] as Extract<Command, { type: "updateNode" }>;
    expect(upd.type).toBe("updateNode");
    expect(upd.id).toBe(created.id);
    const updated = s.fake.doc.layers[0]!.children.find((n) => n.id === created.id) as PathNode;
    expect(updated.subpaths[0]!.closed).toBe(true);
    expect(updated.subpaths[0]!.points.map((p) => [p.x, p.y])).toEqual([
      [0, 0],
      [20, 0],
      [20, 20],
    ]);
  });

  it("continues an open path from its first point (reversing handles), adds a 3rd point and closes it", async () => {
    const s = setup();
    const t = penTool();
    // Draw an open 2-point path from (10, 10) to (30, 10).
    click(s, t, { x: 10, y: 10 });
    click(s, t, { x: 30, y: 10 });
    t.onKey!(key("Enter"), s.ctx);
    await tick();
    const created = made(s);

    // Hovering the first point also shows continue cursor.
    expect(t.cursorAt!({ screen: s.ctx.viewport.toScreen({ x: 10, y: 10 }), alt: false }, s.ctx)).toBe(PEN_CONTINUE_CURSOR);

    // Click first point (10, 10), add (10, 30), and close on the opposite endpoint (30, 10).
    click(s, t, { x: 10, y: 10 });
    click(s, t, { x: 10, y: 30 });
    click(s, t, { x: 30, y: 10 });
    await tick();

    expect(s.fake.execs).toHaveLength(2);
    const upd = s.fake.execs[1]!.commands[0] as Extract<Command, { type: "updateNode" }>;
    expect(upd.type).toBe("updateNode");
    expect(upd.id).toBe(created.id);
    const updated = s.fake.doc.layers[0]!.children.find((n) => n.id === created.id) as PathNode;
    expect(updated.subpaths[0]!.closed).toBe(true);
    expect(updated.subpaths[0]!.points).toHaveLength(3);
  });

  it("hovering near the first node with >= 2 nodes snaps magnetically, sets closeTarget and returns PEN_CLOSE_CURSOR", () => {
    const s = setup();
    const t = penTool();
    click(s, t, { x: 10, y: 10 });
    click(s, t, { x: 30, y: 10 });
    const firstScreen = s.ctx.viewport.toScreen({ x: 10, y: 10 });
    const nearScreen = { x: firstScreen.x + 2, y: firstScreen.y - 2 };
    const nearPage = s.ctx.viewport.toPage(nearScreen);

    expect(t.cursorAt!({ screen: nearScreen, alt: false }, s.ctx)).toBe(PEN_CLOSE_CURSOR);
    t.onHover!({ ...s.at(nearPage), screen: nearScreen }, s.ctx);
    const o = t.overlay!(s.ctx)!;
    expect(o.closeTarget).toEqual({ x: 10, y: 10 });
    expect(o.outline![0]!.at(-1)).toMatchObject({ type: "L", x: 10, y: 10 });

    // Moving away clears closeTarget and returns crosshair.
    const far = s.at({ x: 50, y: 50 });
    expect(t.cursorAt!({ screen: far.screen, alt: false }, s.ctx)).toBe("crosshair");
    t.onHover!(far, s.ctx);
    expect(t.overlay!(s.ctx)!.closeTarget).toBeUndefined();
  });
});
