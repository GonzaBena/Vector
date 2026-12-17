import { describe, it, expect } from "vitest";
import { createDocument, createEllipse, createGroup, createLine, createRect } from "../src/model/factory";
import { snapBox, snapMove, snapPoint, snapSource, snapTargets } from "../src/edit/snap";

const rect = (x: number, y: number, w: number, h: number) => createRect({ transform: { x, y, rotation: 0, scaleX: 1, scaleY: 1 }, width: w, height: h });
const docOf = (...n: ReturnType<typeof rect>[]) => {
  const d = createDocument({ width: 297, height: 210 });
  d.layers[0]!.children = n;
  return d;
};

describe("snapTargets", () => {
  it("has page lines and object edges/centers", () => {
    const r = rect(10, 10, 20, 20);
    const t = snapTargets(docOf(r), []);
    for (const x of [0, 148.5, 297, 10, 20, 30]) expect(t.x).toContain(x);
    for (const y of [0, 105, 210, 10, 20, 30]) expect(t.y).toContain(y);
  });
  it("skips hidden and excluded objects", () => {
    const hidden = rect(50, 50, 10, 10);
    hidden.visible = false;
    const ex = rect(70, 70, 10, 10);
    const t = snapTargets(docOf(hidden, ex), [ex.id]);
    expect(t.x).not.toContain(50);
    expect(t.x).not.toContain(70);
  });
  it("skips hidden layers and counts locked objects and group children as one object", () => {
    const locked = rect(5, 5, 10, 10);
    locked.locked = true;
    const inner = rect(100, 0, 10, 10);
    const g = createGroup([inner]);
    const d = docOf(locked, g as never);
    expect(snapTargets(d, []).x).toContain(5);
    expect(snapTargets(d, []).x).toContain(110);
    d.layers[0]!.visible = false;
    expect(snapTargets(d, []).x).not.toContain(5);
  });
});

describe("snapTargets with a scope", () => {
  it("targets the entered group's children, not the group, and keeps the page", () => {
    const moved = rect(10, 10, 10, 10);
    const sibling = rect(40, 40, 10, 10);
    const g = createGroup([moved, sibling]);
    const other = rect(200, 5, 10, 10);
    const d = docOf(g as never, other);
    const t = snapTargets(d, [moved.id], undefined, g.id);
    expect(t.x).toContain(40);
    expect(t.x).toContain(50);
    expect(t.x).toContain(148.5);
    expect(t.x).not.toContain(10);
    expect(t.x).not.toContain(200);
    const flat = snapTargets(d, [moved.id]);
    expect(flat.x).toContain(200);
  });
});

describe("snapPoint / snapBox", () => {
  const t = { x: [10, 148.5], y: [0] };
  it("snaps within tol with a guide", () => {
    const r = snapPoint({ x: 10.3, y: 50 }, t, 0.5);
    expect(r.p).toEqual({ x: 10, y: 50 });
    expect(r.guides).toEqual([{ axis: "x", at: 10 }]);
  });
  it("leaves the point alone beyond tol", () => {
    const r = snapPoint({ x: 10.3, y: 50 }, t, 0.2);
    expect(r.p).toEqual({ x: 10.3, y: 50 });
    expect(r.guides).toEqual([]);
  });
  it("snaps to the grid", () => {
    expect(snapPoint({ x: 14.7, y: 9.8 }, { x: [], y: [] }, 0.5, 5).p).toEqual({ x: 15, y: 10 });
    expect(snapPoint({ x: 12.4, y: 7.6 }, { x: [], y: [] }, 0.5, 5).p).toEqual({ x: 12.4, y: 7.6 });
  });
  it("snapBox aligns the center", () => {
    const r = snapBox({ x: 138.2 + 0.3, y: 50, width: 20, height: 10 }, t, 0.5);
    expect(r.dx).toBeCloseTo(148.5 - (138.5 + 10), 9);
    expect(r.guides).toContainEqual({ axis: "x", at: 148.5 });
  });
  it("snapBox picks the smallest displacement", () => {
    const r = snapBox({ x: 9.7, y: 50, width: 138.9, height: 10 }, t, 0.5);
    expect(r.dx).toBeCloseTo(-0.1, 9);
  });
  it("snapBox with nothing in range is zero", () => {
    expect(snapBox({ x: 50, y: 50, width: 5, height: 5 }, t, 0.5)).toEqual({ dx: 0, dy: 0, guides: [] });
  });
});

describe("geometric object snapping (snapMove & snapTargets)", () => {
  it("snaps to children inside groups from top level without snapping to ancestor group ghost box", () => {
    const childA = rect(10, 10, 10, 10);
    const childB = rect(80, 10, 10, 10);
    const g = createGroup([childA, childB]);
    const free = rect(50, 50, 10, 10);
    const doc = docOf(g as never, free);

    // Moving `free` at top level sees childB's edges (80, 85, 90) and corners.
    const tFree = snapTargets(doc, [free.id]);
    expect(tFree.x).toContain(80);
    expect(tFree.x).toContain(85);
    expect(tFree.points?.some((p) => p.x === 80 && p.y === 10 && p.kind === "vertex")).toBe(true);

    // Moving `childA` (with scope=null) excludes its ancestor group's center (50) and own edges (10..20), keeping sibling childB (80..90).
    const tChild = snapTargets(doc, [childA.id]);
    expect(tChild.x).toContain(80);
    expect(tChild.x).not.toContain(10);
    expect(tChild.x).not.toContain(15);
  });

  it("excludes ruler guides when includeGuides is false", () => {
    const doc = docOf();
    doc.guides = [{ id: "g1", axis: "x", at: 42 }];
    expect(snapTargets(doc, [], undefined, null, { includeGuides: true }).x).toContain(42);
    expect(snapTargets(doc, [], undefined, null, { includeGuides: false }).x).not.toContain(42);
  });

  it("snaps a circle's outer rim tangentially onto a rotated rectangle's slanted edge", () => {
    // 45° rotated 40×20 rect centered around (100, 100):
    // Top edge goes from (100, 100) in local (0,0)->(40,0) rotated 45°:
    // A = (100, 100), B = (100 + 28.284, 100 + 28.284), unit normal = (-√2/2, √2/2) or (√2/2, -√2/2).
    const rotatedRect = createRect({
      width: 40,
      height: 20,
      transform: { x: 100, y: 100, rotation: 45, scaleX: 1, scaleY: 1 },
    });
    const r = 10;
    const invSqrt2 = Math.SQRT1_2;
    // Midpoint of top edge: (100 + 20*invSqrt2, 100 + 20*invSqrt2) = (114.142, 114.142).
    // Normal pointing "up-right" (outside top edge): (invSqrt2, -invSqrt2).
    // Exact tangent center is midpoint + r * (invSqrt2, -invSqrt2).
    const midX = 100 + 20 * invSqrt2;
    const midY = 100 + 20 * invSqrt2;
    const exactCx = midX + r * invSqrt2;
    const exactCy = midY - r * invSqrt2;
    // Place circle 0.8 mm further out along the normal (within tol = 2 mm).
    const circle = createEllipse({
      width: 2 * r,
      height: 2 * r,
      transform: { x: exactCx - r + 0.8 * invSqrt2, y: exactCy - r - 0.8 * invSqrt2, rotation: 0, scaleX: 1, scaleY: 1 },
    });
    const doc = docOf(rotatedRect, circle as never);
    const t = snapTargets(doc, [circle.id]);
    const src = snapSource(doc, [circle.id])!;
    const res = snapMove(src, 0, 0, t, 2);

    const finalCx = src.center.x + res.dx;
    const finalCy = src.center.y + res.dy;
    // Distance from circle center to line y = x (through (100,100) at 45°) must equal radius r = 10!
    const distToEdge = Math.abs(finalCx - finalCy) * invSqrt2;
    expect(distToEdge).toBeCloseTo(r, 4);
    expect(res.visuals.segments.some((s) => s.kind === "edge")).toBe(true);
    expect(res.visuals.markers.some((m) => m.kind === "edge" && m.label === "borde")).toBe(true);
  });

  it("snaps a circle's center directly onto a diagonal line and activates the center indicator", () => {
    const diag = createLine({
      points: [{ x: 20, y: 20 }, { x: 80, y: 80 }],
      transform: { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 },
    });
    // Circle of radius 5 with center at (50.6, 49.4) — near (50, 50) on y = x (which is also midpoint).
    const circle = createEllipse({
      width: 10,
      height: 10,
      transform: { x: 45.6, y: 44.4, rotation: 0, scaleX: 1, scaleY: 1 },
    });
    const doc = docOf(diag as never, circle as never);
    const t = snapTargets(doc, [circle.id]);
    const src = snapSource(doc, [circle.id])!;
    const res = snapMove(src, 0, 0, t, 2);

    expect(src.center.x + res.dx).toBeCloseTo(50, 5);
    expect(src.center.y + res.dy).toBeCloseTo(50, 5);
    expect(res.visuals.centers.some((c) => c.active)).toBe(true);
  });

  it("snaps to equal horizontal spacing between two objects and repeating neighbor gaps", () => {
    // Two 10×10 boxes at x=10..20 and x=50..60.
    // Moving 10×10 box centered between them lands at x=30..40 (gap 10 on both sides).
    const left = rect(10, 50, 10, 10);
    const right = rect(50, 50, 10, 10);
    const mid = rect(30.6, 50, 10, 10);
    const doc = docOf(left, right, mid);
    const t = snapTargets(doc, [mid.id]);
    const src = snapSource(doc, [mid.id])!;
    const res = snapMove(src, 0, 0, t, 1.5);

    expect(src.box.x + res.dx).toBeCloseTo(30, 5);
    expect(res.visuals.spacings).toHaveLength(2);
    expect(res.visuals.spacings[0]!.gap).toBeCloseTo(10, 5);
    expect(res.visuals.spacings[1]!.gap).toBeCloseTo(10, 5);

    // Repeating gap: A at x=10..20, B at x=35..45 (gap 15) -> C near x=60.5 snaps to x=60!
    const a = rect(10, 100, 10, 10);
    const b = rect(35, 100, 10, 10);
    const c = rect(60.5, 100, 10, 10);
    const doc2 = docOf(a, b, c);
    const t2 = snapTargets(doc2, [c.id]);
    const src2 = snapSource(doc2, [c.id])!;
    const res2 = snapMove(src2, 0, 0, t2, 1.5);

    expect(src2.box.x + res2.dx).toBeCloseTo(60, 5);
    expect(res2.visuals.spacings).toHaveLength(2);
    expect(res2.visuals.spacings[0]!.gap).toBeCloseTo(15, 5);
  });

  it("always emits the moving object center indicator and highlights target center when center-aligned", () => {
    const target = rect(100, 100, 40, 40); // center (120, 120)
    const mover = createEllipse({
      width: 20,
      height: 20,
      transform: { x: 110.5, y: 110.5, rotation: 0, scaleX: 1, scaleY: 1 }, // center (120.5, 120.5)
    });
    const doc = docOf(target, mover as never);
    const t = snapTargets(doc, [mover.id]);
    const src = snapSource(doc, [mover.id])!;
    const res = snapMove(src, 0, 0, t, 2);

    expect(src.center.x + res.dx).toBeCloseTo(120, 5);
    expect(src.center.y + res.dy).toBeCloseTo(120, 5);
    expect(res.visuals.centers.some((c) => Math.abs(c.x - 120) < 1e-4 && Math.abs(c.y - 120) < 1e-4 && c.active)).toBe(true);
    expect(res.visuals.markers.some((m) => m.kind === "center" && m.label === "centro")).toBe(true);
  });

  it("respects Shift axis locks (lockX / lockY) during 2D geometric snapping", () => {
    const target = createRect({
      width: 40,
      height: 20,
      transform: { x: 100, y: 100, rotation: 30, scaleX: 1, scaleY: 1 },
    });
    const mover = rect(99.5, 99.5, 10, 10);
    const doc = docOf(target, mover);
    const t = snapTargets(doc, [mover.id]);
    const src = snapSource(doc, [mover.id])!;
    const res = snapMove(src, 0, 0, t, 2, { lockX: true });

    expect(res.dx).toBe(0);
  });
});
