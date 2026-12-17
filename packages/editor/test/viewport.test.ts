import { describe, expect, it, vi } from "vitest";
import { MAX_ZOOM, MIN_ZOOM, Viewport, wheelZoomFactor, zoomStep } from "../src/view/viewport";

const PX_PER_MM = 96 / 25.4;

function viewport(zoom: number, panX: number, panY: number): Viewport {
  const v = new Viewport();
  v.zoom = zoom;
  v.panX = panX;
  v.panY = panY;
  return v;
}

describe("Viewport", () => {
  it("at zoom 1 there are 96/25.4 px per mm", () => {
    expect(new Viewport().pxPerMm()).toBeCloseTo(3.779527559, 8);
    expect(viewport(2.5, 0, 0).pxPerMm()).toBeCloseTo(2.5 * PX_PER_MM, 10);
  });

  it("toPage(toScreen(p)) is p for several zoom/pan", () => {
    const points = [
      { x: 0, y: 0 },
      { x: 12.5, y: -3 },
      { x: 297, y: 210 },
    ];
    for (const [z, px, py] of [
      [1, 0, 0],
      [0.02, -40, 900],
      [3.7, 120.5, -66],
      [64, 1e4, 3],
    ] as const) {
      const v = viewport(z, px, py);
      for (const p of points) {
        const back = v.toPage(v.toScreen(p));
        expect(back.x).toBeCloseTo(p.x, 9);
        expect(back.y).toBeCloseTo(p.y, 9);
      }
    }
  });

  it("toScreen places the page origin at the pan and scales by pxPerMm", () => {
    const v = viewport(2, 100, 50);
    expect(v.toScreen({ x: 0, y: 0 })).toEqual({ x: 100, y: 50 });
    const s = v.toScreen({ x: 10, y: 5 });
    expect(s.x).toBeCloseTo(100 + 20 * PX_PER_MM, 9);
    expect(s.y).toBeCloseTo(50 + 10 * PX_PER_MM, 9);
  });

  it("zoomAt keeps the page point under the cursor fixed", () => {
    const v = viewport(1.3, 37, -12);
    const cursor = { x: 412, y: 233 };
    const before = v.toPage(cursor);
    v.zoomAt(cursor, 2);
    expect(v.zoom).toBeCloseTo(2.6, 12);
    const after = v.toPage(cursor);
    expect(after.x).toBeCloseTo(before.x, 9);
    expect(after.y).toBeCloseTo(before.y, 9);
    v.zoomAt(cursor, 0.1);
    expect(v.toPage(cursor).x).toBeCloseTo(before.x, 9);
  });

  it("(Review Focus 5, limits) zoomAt past 64 or below 0.02 is clamped, keeping the point fixed", () => {
    expect(MIN_ZOOM).toBe(0.02);
    expect(MAX_ZOOM).toBe(64);
    const v = viewport(40, 10, 10);
    const cursor = { x: 300, y: 200 };
    const before = v.toPage(cursor);
    v.zoomAt(cursor, 10);
    expect(v.zoom).toBe(64);
    expect(v.toPage(cursor).x).toBeCloseTo(before.x, 9);
    v.zoomAt(cursor, 1e-6);
    expect(v.zoom).toBe(0.02);
    expect(v.toPage(cursor).y).toBeCloseTo(before.y, 9);
    v.setZoom(1000, cursor);
    expect(v.zoom).toBe(64);
    v.setZoom(0, cursor);
    expect(v.zoom).toBe(0.02);
  });

  it("setZoom sets an absolute zoom around a center", () => {
    const v = viewport(1, 0, 0);
    const c = { x: 500, y: 400 };
    const before = v.toPage(c);
    v.setZoom(1, c);
    expect(v.toPage(c)).toEqual(before);
    v.setZoom(3, c);
    expect(v.zoom).toBe(3);
    expect(v.toPage(c).x).toBeCloseTo(before.x, 9);
  });

  it("fit of a 297×210 page in a 1000×800 view with margin 40: the width takes 920 px, centered", () => {
    const v = new Viewport();
    v.fit({ width: 297, height: 210 }, { width: 1000, height: 800 }, 40);
    expect(297 * v.pxPerMm()).toBeCloseTo(920, 9);
    expect(v.panX).toBeCloseTo(40, 9);
    const pageH = 210 * v.pxPerMm();
    expect(v.panY).toBeCloseTo((800 - pageH) / 2, 9);
    // default margin is 40
    const w = new Viewport();
    w.fit({ width: 297, height: 210 }, { width: 1000, height: 800 });
    expect(w.zoom).toBe(v.zoom);
  });

  it("fit uses the limiting side (a tall page in a wide view)", () => {
    const v = new Viewport();
    v.fit({ width: 100, height: 400 }, { width: 1000, height: 500 }, 50);
    expect(400 * v.pxPerMm()).toBeCloseTo(400, 9);
    expect(v.panY).toBeCloseTo(50, 9);
    expect(v.panX + (100 * v.pxPerMm()) / 2).toBeCloseTo(500, 9);
  });

  it("fit survives degenerate pages and views (zero size, view smaller than the margins)", () => {
    const v = new Viewport();
    v.fit({ width: 0, height: 0 }, { width: 1000, height: 800 });
    expect(Number.isFinite(v.zoom)).toBe(true);
    expect(v.zoom).toBeGreaterThanOrEqual(MIN_ZOOM);
    v.fit({ width: 297, height: 210 }, { width: 30, height: 30 });
    expect(v.zoom).toBe(MIN_ZOOM);
    expect(Number.isFinite(v.panX) && Number.isFinite(v.panY)).toBe(true);
  });

  it("fitRect frames a page-space box (the zoom tool's drag)", () => {
    const v = new Viewport();
    v.fitRect({ x: 10, y: 20, width: 50, height: 25 }, { width: 1000, height: 500 }, 0);
    const a = v.toScreen({ x: 10, y: 20 });
    const b = v.toScreen({ x: 60, y: 45 });
    expect(a.x).toBeCloseTo(0, 9);
    expect(b.x).toBeCloseTo(1000, 9);
    expect((a.y + b.y) / 2).toBeCloseTo(250, 9);
  });

  it("panBy moves the page origin; every change notifies, unsubscribing stops it", () => {
    const v = new Viewport();
    const fn = vi.fn();
    const off = v.onChange(fn);
    v.panBy(5, -3);
    expect([v.panX, v.panY]).toEqual([5, -3]);
    v.zoomAt({ x: 0, y: 0 }, 2);
    v.setZoom(1, { x: 0, y: 0 });
    v.fit({ width: 10, height: 10 }, { width: 100, height: 100 });
    v.setSize(300, 200);
    expect(fn).toHaveBeenCalledTimes(5);
    off();
    v.panBy(1, 1);
    expect(fn).toHaveBeenCalledTimes(5);
    expect([v.width, v.height]).toEqual([300, 200]);
  });
});

describe("zoomStep", () => {
  it("goes to the next preset up or down, within the limits", () => {
    expect(zoomStep(1, 1)).toBe(1.5);
    expect(zoomStep(1, -1)).toBeCloseTo(2 / 3, 3);
    expect(zoomStep(1.2, 1)).toBe(1.5);
    expect(zoomStep(1.2, -1)).toBe(1);
    expect(zoomStep(64, 1)).toBe(64);
    expect(zoomStep(0.02, -1)).toBe(0.02);
    expect(zoomStep(0.025, -1)).toBe(0.02);
  });
});

describe("wheelZoomFactor", () => {
  it("is responsive on small trackpad pinch deltas and smooth on large mouse notches", () => {
    expect(wheelZoomFactor(0)).toBe(1);
    // Small trackpad pinch (-10 px) zooms ~8.3% (4x faster than the old 0.002 rate)
    expect(wheelZoomFactor(-10)).toBeCloseTo(Math.exp(0.08), 6);
    expect(wheelZoomFactor(10)).toBeCloseTo(Math.exp(-0.08), 6);
    // Discrete mouse wheel notch (-100 px) is clamped to a smooth ~1.32x step
    expect(wheelZoomFactor(-100)).toBeCloseTo(Math.exp(35 * 0.008), 6);
    expect(wheelZoomFactor(100)).toBeCloseTo(Math.exp(-35 * 0.008), 6);
    // Strictly monotonic as pinch speed increases
    expect(wheelZoomFactor(-20)).toBeGreaterThan(wheelZoomFactor(-10));
    expect(wheelZoomFactor(-100)).toBeGreaterThanOrEqual(wheelZoomFactor(-35));
  });
});
