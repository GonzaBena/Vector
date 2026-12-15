import { describe, it, expect } from "vitest";
import { createDocument, createGroup, createRect } from "../src/model/factory";
import { snapBox, snapPoint, snapTargets } from "../src/edit/snap";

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
