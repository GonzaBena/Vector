import { describe, expect, it } from "vitest";
import { artboardsBounds, createDocument, createRect, isoSceneBounds, prepareIsoScene, projectIsoScene, type IsoCamera } from "@vector/core";
import { IsoCameraMotion } from "../src/view/iso-camera";
import { Viewport } from "../src/view/viewport";
import { ViewState } from "../src/view/view-state";

function setup(still = false) {
  const doc = createDocument({ width: 200, height: 100 });
  doc.layers[0]!.children = [createRect({ width: 50, height: 50, extrude: { height: 30, base: 0 } })];
  const scene = prepareIsoScene(doc);
  const viewport = new Viewport();
  viewport.setSize(1000, 800);
  viewport.fitRect(artboardsBounds(doc));
  const see = (c: IsoCamera) => projectIsoScene(scene, c);
  const motion = new IsoCameraMotion({ viewport, bounds: (c) => isoSceneBounds(see(c)), ground: (c) => see(c).ground, still: () => still });
  viewport.onChange(() => motion.viewportChanged());
  const plan = { zoom: viewport.zoom, panX: viewport.panX, panY: viewport.panY };
  const cam = () => ({ zoom: viewport.zoom, panX: viewport.panX, panY: viewport.panY });
  return { viewport, motion, see, plan, cam };
}

describe("3D camera", () => {
  it("goes smoothly to the isometric view, with everything in sight, and back to the same plan", () => {
    const { viewport, motion, see, plan, cam } = setup();
    motion.show("se", 0, true);
    expect(cam()).toEqual({ zoom: expect.closeTo(plan.zoom, 9), panX: expect.closeTo(plan.panX, 6), panY: expect.closeTo(plan.panY, 6) });
    let last = 0;
    for (let t = 0; t <= 640; t += 16) {
      motion.step(t);
      expect(motion.current.tilt).toBeGreaterThanOrEqual(last);
      expect(motion.current.tilt - last).toBeLessThan(0.1);
      last = motion.current.tilt;
    }
    motion.step(1000);
    expect(motion.moving).toBe(false);
    expect(motion.current).toMatchObject({ yaw: 45, tilt: 1 });
    const b = isoSceneBounds(see(motion.current));
    const p = viewport.toScreen(b), q = viewport.toScreen({ x: b.x + b.width, y: b.y + b.height });
    expect(Math.min(p.x, p.y)).toBeGreaterThanOrEqual(39.9);
    expect(q.x).toBeLessThanOrEqual(960.1);
    expect(q.y).toBeLessThanOrEqual(760.1);

    motion.show(null, 1000, false);
    motion.step(3000);
    expect(motion.active).toBe(false);
    expect(cam()).toEqual({ zoom: expect.closeTo(plan.zoom, 9), panX: expect.closeTo(plan.panX, 6), panY: expect.closeTo(plan.panY, 6) });
  });

  it("changing its mind half way does not jump", () => {
    const { motion, viewport, see } = setup();
    const mark = () => {
      const [a, b, c, d, e, f] = see(motion.current).ground;
      return viewport.toScreen({ x: a * 20 + c * 30 + e, y: b * 20 + d * 30 + f });
    };
    motion.show("se", 0, true);
    motion.step(300);
    const before = mark();
    motion.show(null, 300, false);
    motion.step(300);
    expect(Math.hypot(mark().x - before.x, mark().y - before.y)).toBeLessThan(1e-6);
  });

  it("a view the user moved is kept on leaving", () => {
    const { motion, viewport, plan } = setup();
    motion.show("se", 0, true);
    motion.step(1000);
    viewport.zoomAt({ x: 500, y: 400 }, 2);
    const zoom = viewport.zoom;
    motion.show(null, 1000, false);
    motion.step(3000);
    expect(viewport.zoom).toBeCloseTo(zoom, 9);
    expect(viewport.zoom).not.toBeCloseTo(plan.zoom, 3);
  });

  it("turns the short way, and at once with reduced motion", () => {
    const { motion } = setup(true);
    motion.show("se", 0, true);
    expect(motion.current).toMatchObject({ yaw: 45, tilt: 1 });
    const slow = setup().motion;
    slow.show("se", 0, true);
    slow.step(1000);
    slow.show("sw", 1000, false);
    slow.step(1225);
    expect(slow.current.yaw).toBeCloseTo(0, 6);
  });

  it("gives the plan point under the pointer", () => {
    const { motion, viewport, see } = setup();
    motion.show("ne", 0, true);
    motion.step(1000);
    const [a, b, c, d, e, f] = see(motion.current).ground;
    const p = motion.toPlan(viewport.toScreen({ x: a * 12 + c * 34 + e, y: b * 12 + d * 34 + f }));
    expect(p.x).toBeCloseTo(12, 6);
    expect(p.y).toBeCloseTo(34, 6);
  });
});

describe("3D view state", () => {
  it("drawing tools go back to the plan; turning remembers the corner", () => {
    const view = new ViewState();
    view.setTool("pen");
    view.toggleView3d();
    expect(view.getSnapshot()).toMatchObject({ view3d: "se", tool: "select" });
    view.turnView3d(1);
    view.setTool("hand");
    expect(view.getSnapshot().view3d).toBe("ne");
    view.setTool("rect");
    expect(view.getSnapshot()).toMatchObject({ view3d: null, tool: "rect" });
    view.toggleView3d();
    expect(view.getSnapshot().view3d).toBe("ne");
  });
});
