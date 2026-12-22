import { describe, it, expect } from "vitest";
import { createDocument, createEllipse, createGroup, createPath, createRect } from "../src/model/factory";
import { findNode } from "../src/model/tree";
import type { PathNode, RectNode, VectorDocument } from "../src/model/types";
import { applyCommand } from "../src/commands/apply";
import { nodeWorldMatrix } from "../src/geometry/bounds";
import { applyToPoint } from "../src/geometry/matrix";
import { toPathNode } from "../src/edit/path";
import {
  cornerRadiusCommands,
  cornerWidgets,
  dragPathCornerRadius,
  dragRadius,
  pathCornerWidgets,
  rectCornerOf,
  roundPathCornersCommands,
} from "../src/edit/corners";

type R4 = [number, number, number, number];
function make(p: Partial<RectNode> = {}) {
  const rect = createRect({ transform: { x: 10, y: 10, rotation: 0, scaleX: 1, scaleY: 1 }, width: 40, height: 20, ...p });
  const doc: VectorDocument = createDocument();
  doc.layers[0]!.children = [rect];
  return { rect, doc, id: rect.id };
}

describe("corners", () => {
  it("rectCornerOf maps toPathNode refs to tl,tr,br,bl, also with rounded corners", () => {
    const { rect } = make();
    expect([0, 1, 2, 3].map((point) => rectCornerOf(rect, { subpath: 0, point }))).toEqual([0, 1, 2, 3]);
    const round = { ...rect, radius: [5, 5, 5, 5] as R4 };
    expect(
      toPathNode(round).subpaths[0]!.points.map((_, point) => rectCornerOf(round, { subpath: 0, point })).sort(),
    ).toEqual([0, 0, 1, 1, 2, 2, 3, 3]);
  });

  it("cornerWidgets: inside each corner at max(r, minPage in local units)", () => {
    const { doc, id } = make();
    expect(cornerWidgets(doc, id, [0, 2], 3)).toEqual([
      { corner: 0, p: { x: 13, y: 13 } },
      { corner: 2, p: { x: 47, y: 27 } },
    ]);
  });

  it("cornerWidgets uses the effective radius when the stored one is too large", () => {
    const { doc, id } = make({ radius: [50, 0, 0, 0] });
    expect(cornerWidgets(doc, id, [0], 3)[0]!.p).toEqual({ x: 20, y: 20 });
  });

  it("cornerWidgets is [] for a rect with a radius binding, and for a non-rect", () => {
    const { doc, id } = make({ bindings: [{ property: "radius", variable: "v" }] });
    expect(cornerWidgets(doc, id, [0], 3)).toEqual([]);
    const e = createEllipse({ width: 10, height: 10 });
    doc.layers[0]!.children.push(e);
    expect(cornerWidgets(doc, e.id, [0], 3)).toEqual([]);
  });

  it("dragRadius: toward the center grows, outward shrinks, clamped to [0, 10]", () => {
    const { doc, id } = make();
    expect(dragRadius(doc, id, 0, 0, { x: 4, y: 4 })).toBe(4);
    expect(dragRadius(doc, id, 2, 0, { x: -4, y: -4 })).toBe(4);
    expect(dragRadius(doc, id, 0, 4, { x: -10, y: -10 })).toBe(0);
    expect(dragRadius(doc, id, 0, 0, { x: 100, y: 100 })).toBe(10);
  });

  it("dragRadius and cornerWidgets follow rotation 90 and scaleX 2", () => {
    const { doc, id } = make({ transform: { x: 10, y: 10, rotation: 90, scaleX: 2, scaleY: 1 } });
    const m = nodeWorldMatrix(doc, id);
    // minPage 3 is 1.5 local units along x (scaleX 2) and 3 along y
    const want = applyToPoint(m, { x: 1.5, y: 3 });
    const got = cornerWidgets(doc, id, [0], 3)[0]!.p;
    expect(got.x).toBeCloseTo(want.x);
    expect(got.y).toBeCloseTo(want.y);
    // page delta for local (+2,+2): linear part only
    const d = { x: m[0] * 2 + m[2] * 2, y: m[1] * 2 + m[3] * 2 };
    expect(dragRadius(doc, id, 0, 0, d)).toBeCloseTo(2);
  });

  it("cornerWidgets keeps minPage in page mm inside a group scaled 0.5", () => {
    const { doc, id, rect } = make({ transform: { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 } });
    const g = createGroup([rect], { transform: { x: 10, y: 10, rotation: 0, scaleX: 0.5, scaleY: 0.5 } });
    doc.layers[0]!.children = [g];
    // tl corner at page (10,10), br at (30,20): the widget is 3 mm from each along both axes
    expect(cornerWidgets(doc, id, [0, 2], 3)).toEqual([
      { corner: 0, p: { x: 13, y: 13 } },
      { corner: 2, p: { x: 27, y: 17 } },
    ]);
    // a radius larger than the minimum wins: r 8 local is 4 page mm
    const r = findNode(doc, id)!.node as RectNode;
    r.radius = [8, 0, 0, 0];
    expect(cornerWidgets(doc, id, [0], 3)[0]!.p).toEqual({ x: 14, y: 14 });
  });

  it("cornerRadiusCommands patches only the given corners; [] when unchanged or radius-bound", () => {
    const { doc, id } = make();
    expect(cornerRadiusCommands(doc, id, [0, 3], 4)).toEqual([{ type: "updateNode", id, patch: { radius: [4, 0, 0, 4] } }]);
    expect(cornerRadiusCommands(doc, id, [1], 0)).toEqual([]);
    const b = make({ bindings: [{ property: "radius", variable: "v" }] });
    expect(cornerRadiusCommands(b.doc, b.id, [0], 4)).toEqual([]);
  });

  it("pathCornerWidgets & roundPathCornersCommands round sharp straight vertices of a PathNode", () => {
    const doc = createDocument();
    const squarePath = createPath({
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
    doc.layers[0]!.children = [squarePath];

    const widgets = pathCornerWidgets(doc, squarePath.id, 4);
    expect(widgets).toHaveLength(4);
    // Corner 0 is at page (10,10); inward bisector points (+1,+1)/sqrt(2), distance 4 mm
    expect(widgets[0]!.p.x).toBeCloseTo(10 + 4 / Math.SQRT2, 3);
    expect(widgets[0]!.p.y).toBeCloseTo(10 + 4 / Math.SQRT2, 3);

    // Drag inward along bisector by (5, 5) => delta along bisector = 5*sqrt(2), r = 5*sqrt(2)*sin(45°) = 5 mm
    const r = dragPathCornerRadius(doc, squarePath.id, { subpath: 0, point: 0 }, { x: 5, y: 5 });
    expect(r).toBeCloseTo(5, 3);

    // Round only corner 0 with radius 5 mm -> replaces 1 sharp vertex with 2 tangent points + cubic arc handles
    const cmds = roundPathCornersCommands(doc, squarePath.id, [{ subpath: 0, point: 0 }], 5);
    expect(cmds).toHaveLength(1);
    const { doc: after } = applyCommand(doc, cmds[0]!);
    const updated = findNode(after, squarePath.id)!.node as PathNode;
    expect(updated.subpaths[0]!.points).toHaveLength(5);
    const t1 = updated.subpaths[0]!.points[0]!;
    const t2 = updated.subpaths[0]!.points[1]!;
    expect(t1.x).toBeCloseTo(0, 4);
    expect(t1.y).toBeCloseTo(5, 4);
    expect(t2.x).toBeCloseTo(5, 4);
    expect(t2.y).toBeCloseTo(0, 4);
    expect(t1.out).not.toBeNull();
    expect(t2.in).not.toBeNull();
    // Exact circular-arc handle length K * 5 ≈ 2.7614
    expect(t1.out!.y).toBeCloseTo(5 - 0.55228475 * 5, 3);
    expect(t2.in!.x).toBeCloseTo(5 - 0.55228475 * 5, 3);
  });
});
