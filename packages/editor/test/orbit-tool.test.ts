import { describe, expect, it, vi } from "vitest";
import { applyToPoint, createDocument, createRect, findNode, invert, ISO_YAW, prepareIsoScene, projectIsoScene, type Point, type RectNode } from "@vector/core";
import type { DocStore } from "../src/doc/doc-store";
import { Selection } from "../src/edit/selection";
import { Snapper } from "../src/edit/snapper";
import { orbitTool } from "../src/tools/orbit";
import type { ToolContext, ToolPointer } from "../src/tools/types";
import { ViewState } from "../src/view/view-state";
import { FakeDocStore } from "./fake-doc-store";

/** Two boxes seen in isometric; `on` says what is under the pointer. */
function setup() {
  const doc = createDocument({ width: 200, height: 100 });
  const at = (x: number, y: number) => ({ x, y, rotation: 0, scaleX: 1, scaleY: 1 });
  const a = createRect({ transform: at(20, 20), width: 20, height: 20, extrude: { height: 30, base: 0 } });
  const b = createRect({ transform: at(120, 60), width: 20, height: 20, extrude: { height: 10, base: 40 } });
  doc.layers[0]!.children = [a, b];
  const fake = new FakeDocStore(doc);
  const store = fake as unknown as DocStore;
  const { ground } = projectIsoScene(prepareIsoScene(doc), { yaw: ISO_YAW.se, tilt: 1, pivot: { x: 100, y: 50 } });
  const view = new ViewState();
  const { viewport } = view;
  viewport.setSize(1000, 800);
  const selection = new Selection();
  const measureText = (n: { width: number; height: number }) => ({ x: 0, y: 0, width: n.width, height: n.height });
  const ctx: ToolContext = {
    store, viewport, selection, measureText,
    setOverlay: () => {},
    snapper: (exclude) => new Snapper(store.getSnapshot().document!, exclude, viewport, view.getSnapshot(), measureText),
  };
  const under = { id: null as string | null, moving: false };
  const turn = vi.fn(), leave = vi.fn();
  const tool = orbitTool({ hit: () => under.id, moving: () => under.moving, turn, leave });
  /** The pointer at screen point `screen`; Ctrl keeps the snapping out. */
  const pt = (screen: Point, mods: Partial<ToolPointer> = {}): ToolPointer => ({
    screen, page: applyToPoint(invert(ground), viewport.toPage(screen)), shift: false, alt: false, ctrl: true, button: 0, ...mods,
  });
  /** How far on screen (dx, dy) mm of plan are. */
  const onScreen = (dx: number, dy: number): Point => {
    const k = viewport.pxPerMm();
    return { x: (ground[0] * dx + ground[2] * dy) * k, y: (ground[1] * dx + ground[3] * dy) * k };
  };
  const from = { x: 300, y: 300 };
  const drag = (dx: number, dy: number, mods: Partial<ToolPointer> = {}) => {
    const d = onScreen(dx, dy);
    const to = pt({ x: from.x + d.x, y: from.y + d.y }, mods);
    tool.onPointerDown(pt(from, mods), ctx);
    tool.onPointerMove(to, ctx);
    return to;
  };
  const pos = (id: string, d = fake.doc) => (findNode(d, id)!.node as RectNode).transform;
  return { fake, ctx, tool, selection, under, a, b, drag, pt, from, pos, turn, leave, viewport };
}
const tick = () => new Promise((r) => setTimeout(r, 0));
const key = (k: string) => new KeyboardEvent("keydown", { key: k });

describe("dragging in the 3D view", () => {
  it("slides the piece over the ground, live, and sends one edit on release; at any height", async () => {
    for (const which of ["a", "b"] as const) {
      const s = setup();
      const id = s[which].id, was = s[which].transform;
      s.under.id = id;
      const to = s.drag(30, -10);
      expect(s.selection.ids).toEqual([id]);
      expect(s.fake.execs).toHaveLength(0);
      expect(s.pos(id, s.fake.displayDocument).x).toBeCloseTo(was.x + 30, 6);
      s.tool.onPointerUp(to, s.ctx);
      await tick();
      expect(s.fake.execs.map((e) => e.label)).toEqual(["Mover"]);
      expect(s.pos(id).x).toBeCloseTo(was.x + 30, 6);
      expect(s.pos(id).y).toBeCloseTo(was.y - 10, 6);
    }
  });

  it("moves the whole selection, and Shift keeps one axis of the plan", async () => {
    const s = setup();
    s.selection.set([s.a.id, s.b.id]);
    s.under.id = s.a.id;
    s.tool.onPointerUp(s.drag(30, 4, { shift: true }), s.ctx);
    await tick();
    expect(s.pos(s.a.id)).toMatchObject({ x: expect.closeTo(50, 6), y: 20 });
    expect(s.pos(s.b.id)).toMatchObject({ x: expect.closeTo(150, 6), y: 60 });
  });

  it("snaps to the sheet's centre unless Ctrl is held", async () => {
    const s = setup();
    s.under.id = s.a.id;
    // Centre at x = 30: 69.5 mm away is half a millimetre short of the middle.
    s.tool.onPointerUp(s.drag(69.5, 0, { ctrl: false }), s.ctx);
    await tick();
    expect(s.pos(s.a.id).x).toBeCloseTo(90, 6);
  });

  it("Esc puts it back and stays in 3D; the other keys wait", async () => {
    const s = setup();
    s.under.id = s.a.id;
    const to = s.drag(30, 0);
    expect(s.tool.onKey!(key("ArrowRight"), s.ctx)).toBe(true);
    expect(s.turn).not.toHaveBeenCalled();
    expect(s.tool.onKey!(key("Escape"), s.ctx)).toBe(true);
    expect(s.fake.preview).toBeNull();
    s.tool.onPointerUp(to, s.ctx);
    await tick();
    expect(s.fake.execs).toHaveLength(0);
    expect(s.leave).not.toHaveBeenCalled();
    s.tool.onKey!(key("Escape"), s.ctx);
    expect(s.leave).toHaveBeenCalledOnce();
  });

  it("over nothing, or with the camera moving, it moves the view", async () => {
    for (const moving of [false, true]) {
      const s = setup();
      s.under.id = moving ? s.a.id : null;
      s.under.moving = moving;
      const pan = s.viewport.panX;
      s.tool.onPointerUp(s.drag(30, 0), s.ctx);
      await tick();
      expect(s.viewport.panX).not.toBe(pan);
      expect(s.fake.execs).toHaveLength(0);
    }
  });

  it("a piece locked half way stays where it was", async () => {
    const s = setup();
    s.under.id = s.a.id;
    const to = s.drag(30, 0);
    const locked = structuredClone(s.fake.doc);
    findNode(locked, s.a.id)!.node.locked = true;
    s.fake.setDocument(locked);
    s.tool.onPointerUp(to, s.ctx);
    await tick();
    expect(s.fake.execs).toHaveLength(0);
    expect(s.fake.preview).toBeNull();
    expect(s.fake.notices).toHaveLength(1);
  });

  it("a click still selects, toggles and clears", () => {
    const s = setup();
    const click = (id: string | null, mods: Partial<ToolPointer> = {}) => {
      s.under.id = id;
      s.tool.onPointerDown(s.pt(s.from, { ctrl: false, ...mods }), s.ctx);
      s.tool.onPointerUp(s.pt(s.from, { ctrl: false, ...mods }), s.ctx);
      return s.selection.ids;
    };
    expect(click(s.a.id)).toEqual([s.a.id]);
    expect(click(s.b.id, { shift: true })).toEqual([s.a.id, s.b.id]);
    expect(click(null)).toEqual([]);
  });
});
