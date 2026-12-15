import { describe, it, expect } from "vitest";
import { createDocument, createEllipse, createRect } from "../src/model/factory";
import type { RectNode, VectorDocument } from "../src/model/types";
import { nodeWorldMatrix } from "../src/geometry/bounds";
import { applyToPoint } from "../src/geometry/matrix";
import { toPathNode } from "../src/edit/path";
import { cornerRadiusCommands, cornerWidgets, dragRadius, rectCornerOf } from "../src/edit/corners";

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

  it("cornerWidgets: inside each corner at max(r, minLocal)", () => {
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
    const want = applyToPoint(m, { x: 3, y: 3 });
    const got = cornerWidgets(doc, id, [0], 3)[0]!.p;
    expect(got.x).toBeCloseTo(want.x);
    expect(got.y).toBeCloseTo(want.y);
    // page delta for local (+2,+2): linear part only
    const d = { x: m[0] * 2 + m[2] * 2, y: m[1] * 2 + m[3] * 2 };
    expect(dragRadius(doc, id, 0, 0, d)).toBeCloseTo(2);
  });

  it("cornerRadiusCommands patches only the given corners; [] when unchanged or radius-bound", () => {
    const { doc, id } = make();
    expect(cornerRadiusCommands(doc, id, [0, 3], 4)).toEqual([{ type: "updateNode", id, patch: { radius: [4, 0, 0, 4] } }]);
    expect(cornerRadiusCommands(doc, id, [1], 0)).toEqual([]);
    const b = make({ bindings: [{ property: "radius", variable: "v" }] });
    expect(cornerRadiusCommands(b.doc, b.id, [0], 4)).toEqual([]);
  });
});
