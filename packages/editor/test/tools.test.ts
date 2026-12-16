import { describe, expect, it, vi } from "vitest";
import type { Point } from "@vector/core";
import { Selection } from "../src/edit/selection";
import { handTool } from "../src/tools/hand";
import type { Overlay, ToolContext, ToolPointer } from "../src/tools/types";
import { zoomTool } from "../src/tools/zoom";
import { Viewport } from "../src/view/viewport";
import { fakeStore } from "./fake-hub";

function setup(zoom = 1, panX = 0, panY = 0) {
  const viewport = new Viewport();
  viewport.setSize(1000, 800);
  viewport.zoom = zoom;
  viewport.panX = panX;
  viewport.panY = panY;
  const overlays: (Overlay | null)[] = [];
  const ctx: ToolContext = {
    store: fakeStore().store,
    viewport,
    selection: new Selection(),
    setOverlay: (o) => overlays.push(o),
    measureText: (n) => ({ x: 0, y: 0, width: n.width, height: n.height }),
    snapper: () => {
      throw new Error("these tools do not snap");
    },
  };
  const at = (screen: Point, mods: Partial<ToolPointer> = {}): ToolPointer => ({
    screen,
    page: viewport.toPage(screen),
    shift: false,
    alt: false,
    ctrl: false,
    button: 0,
    ...mods,
  });
  return { viewport, ctx, overlays, at };
}

describe("hand tool", () => {
  it("dragging moves the page with the pointer", () => {
    const { viewport, ctx, at } = setup(1, 10, 20);
    const hand = handTool();
    expect(hand.id).toBe("hand");
    hand.onPointerDown(at({ x: 100, y: 100 }), ctx);
    hand.onPointerMove(at({ x: 130, y: 90 }), ctx);
    hand.onPointerMove(at({ x: 150, y: 95 }), ctx);
    hand.onPointerUp(at({ x: 150, y: 95 }), ctx);
    expect([viewport.panX, viewport.panY]).toEqual([60, 15]);
    // Moving without a button down does nothing.
    hand.onPointerMove(at({ x: 500, y: 500 }), ctx);
    expect([viewport.panX, viewport.panY]).toEqual([60, 15]);
  });

  it("shows grab, grabbing while dragging", () => {
    const { ctx, at } = setup();
    const hand = handTool();
    expect(hand.cursor).toBe("grab");
    hand.onPointerDown(at({ x: 0, y: 0 }), ctx);
    expect(hand.cursor).toBe("grabbing");
    hand.onPointerUp(at({ x: 0, y: 0 }), ctx);
    expect(hand.cursor).toBe("grab");
  });
});

describe("zoom tool", () => {
  it("shows zoom-in, zoom-out while Alt is held (with or without the pointer on the canvas)", () => {
    const { ctx } = setup();
    const zoom = zoomTool();
    expect(zoom.cursorAt!({ screen: null, alt: false }, ctx)).toBe("zoom-in");
    expect(zoom.cursorAt!({ screen: null, alt: true }, ctx)).toBe("zoom-out");
    expect(zoom.cursorAt!({ screen: { x: 10, y: 10 }, alt: true }, ctx)).toBe("zoom-out");
  });

  it("a click zooms in ×2 keeping the clicked point; Alt+click zooms out", () => {
    const { viewport, ctx, at } = setup(1, 30, 40);
    const zoom = zoomTool();
    const p = { x: 400, y: 300 };
    const page = viewport.toPage(p);
    zoom.onPointerDown(at(p), ctx);
    zoom.onPointerUp(at(p), ctx);
    expect(viewport.zoom).toBe(2);
    expect(viewport.toPage(p).x).toBeCloseTo(page.x, 9);
    zoom.onPointerDown(at(p, { alt: true }), ctx);
    zoom.onPointerUp(at(p, { alt: true }), ctx);
    expect(viewport.zoom).toBe(1);
    expect(viewport.toPage(p).y).toBeCloseTo(page.y, 9);
  });

  it("a small jitter is still a click", () => {
    const { viewport, ctx, at } = setup();
    const zoom = zoomTool();
    zoom.onPointerDown(at({ x: 100, y: 100 }), ctx);
    zoom.onPointerMove(at({ x: 102, y: 101 }), ctx);
    zoom.onPointerUp(at({ x: 102, y: 101 }), ctx);
    expect(viewport.zoom).toBe(2);
  });

  it("a drag shows the box and then zooms to it", () => {
    const { viewport, ctx, overlays, at } = setup(1, 0, 0);
    const zoom = zoomTool();
    zoom.onPointerDown(at({ x: 300, y: 200 }), ctx);
    zoom.onPointerMove(at({ x: 200, y: 150 }), ctx);
    zoom.onPointerMove(at({ x: 100, y: 100 }), ctx);
    const last = overlays.at(-1)!;
    const mm = 1 / viewport.pxPerMm();
    expect(last.marquee!.x).toBeCloseTo(100 * mm, 9);
    expect(last.marquee!.width).toBeCloseTo(200 * mm, 9);
    expect(last.marquee!.height).toBeCloseTo(100 * mm, 9);
    zoom.onPointerUp(at({ x: 100, y: 100 }), ctx);
    expect(overlays.at(-1)).toBeNull();
    // The 200×100 px box now fills the 1000×800 view's width.
    expect(viewport.zoom).toBeCloseTo(5, 9);
    const a = viewport.toScreen({ x: 100 * mm, y: 100 * mm });
    const b = viewport.toScreen({ x: 300 * mm, y: 200 * mm });
    expect(a.x).toBeCloseTo(0, 6);
    expect(b.x).toBeCloseTo(1000, 6);
    expect((a.y + b.y) / 2).toBeCloseTo(400, 6);
  });

  it("a pointercancel ends the gesture without zooming", () => {
    const { viewport, ctx, overlays, at } = setup();
    const zoom = zoomTool();
    zoom.onPointerDown(at({ x: 300, y: 200 }), ctx);
    zoom.onPointerMove(at({ x: 100, y: 100 }), ctx);
    zoom.onPointerCancel!(ctx);
    expect(overlays.at(-1)).toBeNull();
    zoom.onPointerUp(at({ x: 100, y: 100 }), ctx);
    expect(viewport.zoom).toBe(1);
  });

  it("Esc during a drag cancels the box", () => {
    const { viewport, ctx, overlays, at } = setup();
    const zoom = zoomTool();
    zoom.onPointerDown(at({ x: 300, y: 200 }), ctx);
    zoom.onPointerMove(at({ x: 100, y: 100 }), ctx);
    expect(zoom.onKey!(new KeyboardEvent("keydown", { key: "Escape" }), ctx)).toBe(true);
    expect(overlays.at(-1)).toBeNull();
    zoom.onPointerUp(at({ x: 100, y: 100 }), ctx);
    expect(viewport.zoom).toBe(1);
    expect(zoom.onKey!(new KeyboardEvent("keydown", { key: "Escape" }), ctx)).toBe(false);
  });

  it("zooms out when alt was held on pointerdown (even if lost on pointerup), with shift, or in out mode", () => {
    const { viewport, ctx, at } = setup(2, 0, 0);
    const zoom = zoomTool();
    const p = { x: 400, y: 300 };

    // Alt held on pointerdown, released before pointerup (Linux/Hyprland quirk).
    zoom.onPointerDown(at(p, { alt: true }), ctx);
    zoom.onPointerUp(at(p, { alt: false }), ctx);
    expect(viewport.zoom).toBe(1);

    // Shift+click also zooms out.
    zoom.onPointerDown(at(p, { shift: true }), ctx);
    zoom.onPointerUp(at(p, { shift: true }), ctx);
    expect(viewport.zoom).toBe(0.5);

    // zoomMode === "out" zooms out on plain click and shows zoom-out cursor.
    const outCtx: ToolContext = { ...ctx, zoomMode: () => "out" };
    expect(zoom.cursorAt!({ screen: p, alt: false }, outCtx)).toBe("zoom-out");
    viewport.zoom = 2;
    zoom.onPointerDown(at(p), outCtx);
    zoom.onPointerUp(at(p), outCtx);
    expect(viewport.zoom).toBe(1);
  });
});

describe("Selection (basic)", () => {
  it("set, toggle and clear; listeners hear each change", () => {
    const s = new Selection();
    const fn = vi.fn();
    const off = s.onChange(fn);
    s.set(["a", "b"]);
    expect(s.ids).toEqual(["a", "b"]);
    s.toggle("a");
    expect(s.ids).toEqual(["b"]);
    s.toggle("c");
    expect(s.ids).toEqual(["b", "c"]);
    s.clear();
    expect(s.ids).toEqual([]);
    expect(fn).toHaveBeenCalledTimes(4);
    s.clear(); // already empty: no news
    expect(fn).toHaveBeenCalledTimes(4);
    off();
    s.set(["x"]);
    expect(fn).toHaveBeenCalledTimes(4);
  });
});
