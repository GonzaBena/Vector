import { describe, expect, it } from "vitest";
import { createDocument, createEllipse, createGroup, createRect, snapSource } from "@vector/core";
import { registerViewActions } from "../src/actions/view";
import { type EditorState } from "../src/actions/registry";
import { placeholderRegistry } from "../src/actions/placeholders";
import { SNAP_PX, Snapper } from "../src/edit/snapper";
import { measureFrame } from "../src/tools/types";
import { ViewState } from "../src/view/view-state";

/** A page with one 10×10 mm rect at (50, 50); zoom as given. */
function setup(zoom = 1, opts: { snap?: boolean; snapGrid?: boolean; grid?: boolean } = {}) {
  const doc = createDocument();
  const r = createRect({ id: "r", transform: { x: 50, y: 50, rotation: 0, scaleX: 1, scaleY: 1 } });
  doc.layers[0]!.children = [r];
  const view = new ViewState();
  view.viewport.setSize(1000, 800);
  view.viewport.zoom = zoom;
  if (opts.snap === false) view.toggleSnap();
  if (opts.snapGrid) view.toggleSnapGrid();
  if (opts.grid) view.toggleGrid();
  const snapper = new Snapper(doc, [], view.viewport, view.getSnapshot(), measureFrame);
  return { snapper, mm: (px: number) => px / view.viewport.pxPerMm() };
}

describe("Snapper", () => {
  it("defaults: snap on, snapGrid off, grid off", () => {
    const s = new ViewState().getSnapshot();
    expect(s.snap).toBe(true);
    expect(s.snapGrid).toBe(false);
    expect(s.grid).toBe(false);
  });

  it("point: snaps within SNAP_PX (6 px), not beyond it (10 px)", () => {
    const { snapper, mm } = setup();
    expect(SNAP_PX).toBe(8);
    const near = snapper.point({ x: 50 + mm(6), y: 123.4 }, { ctrl: false });
    expect(near.p.x).toBe(50);
    expect(near.guides).toContainEqual({ axis: "x", at: 50 });
    const far = snapper.point({ x: 50 + mm(10), y: 123.4 }, { ctrl: false });
    expect(far.p.x).toBeCloseTo(50 + mm(10), 9);
    expect(far.guides).toEqual([]);
  });

  it("point: Ctrl or snap off disables it", () => {
    const { snapper, mm } = setup();
    const p = { x: 50 + mm(3), y: 123.4 };
    expect(snapper.point(p, { ctrl: true })).toEqual({ p, guides: [] });
    const off = setup(1, { snap: false });
    expect(off.snapper.point(p, { ctrl: false })).toEqual({ p, guides: [] });
    expect(off.snapper.box({ x: 50.5, y: 0, width: 5, height: 5 }, { ctrl: false })).toEqual({ dx: 0, dy: 0, guides: [] });
  });

  it("box: snaps and gives the displacement", () => {
    const { snapper } = setup();
    const r = snapper.box({ x: 50.4, y: 200, width: 3, height: 3 }, { ctrl: false });
    expect(r.dx).toBeCloseTo(-0.4, 9);
    expect(r.guides).toContainEqual({ axis: "x", at: 50 });
  });

  it("snapGrid: 1 mm off a multiple of 5 does not snap at zoom 4, snaps at zoom 0.5, with no guide", () => {
    const p = { x: 21, y: 34 };
    const close = setup(4, { snapGrid: true }).snapper.point(p, { ctrl: false });
    expect(close.p).toEqual(p);
    const far = setup(0.5, { snapGrid: true }).snapper.point(p, { ctrl: false });
    expect(far.p).toEqual({ x: 20, y: 35 });
    expect(far.guides).toEqual([]);
  });

  it("snapGrid works independently even when object/page snap is off", () => {
    const p = { x: 21, y: 34 };
    const res = setup(0.5, { snap: false, snapGrid: true }).snapper.point(p, { ctrl: false });
    expect(res.p).toEqual({ x: 20, y: 35 });
    expect(res.guides).toEqual([]);
  });

  it("snapGrid off: no grid snapping even when visual grid is shown", () => {
    const p = { x: 21, y: 34 };
    expect(setup(0.5, { grid: true }).snapper.point(p, { ctrl: false }).p).toEqual(p);
  });
});

describe("view.grid and view.snap actions", () => {
  const registry = placeholderRegistry();
  registerViewActions(registry);
  const state = (view: ViewState): EditorState => ({ doc: null as never, view: view.getSnapshot(), selection: [] });
  const key = (init: KeyboardEventInit) => registry.byShortcut(new KeyboardEvent("keydown", init));

  it("Ctrl+' toggles the grid and Ctrl+Shift+' toggles snapping, by key and by code", () => {
    expect(key({ key: "'", code: "Quote", ctrlKey: true })?.id).toBe("view.grid");
    expect(key({ key: "ñ", code: "Quote", ctrlKey: true })?.id).toBe("view.grid");
    expect(key({ key: '"', code: "Quote", ctrlKey: true, shiftKey: true })?.id).toBe("view.snap");
    expect(key({ key: "'", code: "Quote", ctrlKey: true, shiftKey: true })?.id).toBe("view.snap");
    expect(registry.get("view.grid")!.shortcut).toBe("Ctrl+'");
    expect(registry.get("view.snap")!.shortcut).toBe("Ctrl+Shift+'");
  });

  it("run toggles the state and checked follows it", () => {
    const view = new ViewState();
    const grid = registry.get("view.grid")!;
    const snap = registry.get("view.snap")!;
    expect(grid.checked!(state(view))).toBe(false);
    expect(snap.checked!(state(view))).toBe(true);
    grid.run({ view } as never);
    snap.run({ view } as never);
    expect(grid.checked!(state(view))).toBe(true);
    expect(snap.checked!(state(view))).toBe(false);
    expect(grid.enabled(state(view))).toBe(true);
  });
});

describe("Snapper with groups and move visuals", () => {
  it("snaps to children inside groups both when entered and from top level, never to parent group ghost box", () => {
    const doc = createDocument();
    const moved = createRect({ id: "m", transform: { x: 10, y: 10, rotation: 0, scaleX: 1, scaleY: 1 } });
    const sib = createRect({ id: "s", transform: { x: 100, y: 10, rotation: 0, scaleX: 1, scaleY: 1 } });
    const g = createGroup([moved, sib]);
    doc.layers[0]!.children = [g as never];
    const view = new ViewState();
    view.viewport.setSize(1000, 800);
    const at = (scope: string | null) =>
      new Snapper(doc, ["m"], view.viewport, view.getSnapshot(), measureFrame, scope).point({ x: 100.1, y: 70 }, { ctrl: false });
    expect(at(g.id).p.x).toBe(100);
    expect(at(null).p.x).toBe(100); // top level now snaps to group children too
  });

  it("move: snaps a circle onto a rect's edge and midpoint with smart visuals and Ctrl disables both", () => {
    const doc = createDocument();
    const target = createRect({ id: "r", width: 40, height: 40, transform: { x: 60, y: 60, rotation: 0, scaleX: 1, scaleY: 1 } });
    const circle = createEllipse({ id: "c", width: 20, height: 20, transform: { x: 39.2, y: 63, rotation: 0, scaleX: 1, scaleY: 1 } });
    doc.layers[0]!.children = [target, circle as never];
    const view = new ViewState();
    view.viewport.setSize(1000, 800);
    const snapper = new Snapper(doc, [circle.id], view.viewport, view.getSnapshot(), measureFrame);
    const src = snapSource(doc, [circle.id], measureFrame)!;

    // Along the rect's left edge away from midpoint/corners -> "borde" contact marker.
    const snapped = snapper.move(src, 0, 0, { ctrl: false });
    expect(src.box.x + src.box.width + snapped.dx).toBeCloseTo(60, 6);
    expect(snapped.visuals.segments.length).toBeGreaterThan(0);
    expect(snapped.visuals.markers.some((m) => m.label === "borde")).toBe(true);
    expect(snapped.visuals.centers.length).toBeGreaterThanOrEqual(1);

    // Sliding down 7 mm aligns the circle's center with the rect's left-edge midpoint (60, 80) -> "punto medio".
    const snappedMid = snapper.move(src, 0, 7, { ctrl: false });
    expect(src.box.x + src.box.width + snappedMid.dx).toBeCloseTo(60, 6);
    expect(snappedMid.visuals.markers.some((m) => m.kind === "midpoint" && m.label === "punto medio")).toBe(true);
    expect(snappedMid.visuals.centers.some((c) => c.active)).toBe(true);

    const free = snapper.move(src, 0, 0, { ctrl: true });
    expect(free.dx).toBe(0);
    expect(free.dy).toBe(0);
    expect(free.visuals.centers).toEqual([]);
    expect(free.visuals.markers).toEqual([]);
  });
});
