import { describe, expect, it } from "vitest";
import { applyCommand } from "../src/commands/apply";
import { canUngroup, ungroupCommands } from "../src/commands/helpers";
import { nodeWorldMatrix } from "../src/geometry/bounds";
import { applyToPoint, type Matrix } from "../src/geometry/matrix";
import {
  createDocument,
  createEllipse,
  createGroup,
  createImage,
  createLine,
  createPath,
  createRect,
  createReference,
  createText,
} from "../src/model/factory";
import { findNode, walkNodes } from "../src/model/tree";
import type { GroupNode, LineNode, PathNode, Point, SceneNode, Transform, VectorDocument } from "../src/model/types";

const tf = (x: number, y: number, rotation = 0, scaleX = 1, scaleY = 1): Transform => ({ x, y, rotation, scaleX, scaleY });

function docWith(group: GroupNode): VectorDocument {
  const doc = createDocument();
  doc.layers[0]!.children = [createRect({ name: "before" }), group, createRect({ name: "after" })];
  return doc;
}

/** World matrix of every non-group node, by id. */
function leafWorlds(doc: VectorDocument): Map<string, Matrix> {
  const out = new Map<string, Matrix>();
  walkNodes(doc, (n) => {
    if (n.type !== "group") out.set(n.id, nodeWorldMatrix(doc, n.id));
  });
  return out;
}

function expectMatrix(a: Matrix, b: Matrix) {
  for (let i = 0; i < 6; i++) expect(Math.abs(a[i]! - b[i]!)).toBeLessThan(1e-9);
}

/** The local points that define a path's or line's outline (anchors and handles). */
function localPoints(n: SceneNode): Point[] {
  if (n.type === "line") return [...n.points];
  if (n.type === "path") return n.subpaths.flatMap((s) => s.points.flatMap((p) => [p, ...(p.in ? [p.in] : []), ...(p.out ? [p.out] : [])]));
  return [];
}

const worldPoints = (doc: VectorDocument, id: string) =>
  localPoints(findNode(doc, id)!.node).map((p) => applyToPoint(nodeWorldMatrix(doc, id), p));

/** Ungroups `g` and checks every leaf keeps its world matrix (or, for baked paths/lines, its world points). */
function ungroupKeepsPlace(g: GroupNode, baked: string[] = []) {
  const doc = docWith(g);
  expect(canUngroup(doc, g.id)).toBe(true);
  const before = leafWorlds(doc);
  const pointsBefore = new Map(baked.map((id) => [id, worldPoints(doc, id)]));
  const after = applyCommand(doc, ungroupCommands(doc, g.id)).doc;
  expect(findNode(after, g.id)).toBeNull();
  const worlds = leafWorlds(after);
  for (const [id, m] of before) {
    if (baked.includes(id)) continue;
    expectMatrix(worlds.get(id)!, m);
  }
  for (const [id, pts] of pointsBefore) {
    const now = worldPoints(after, id);
    expect(now).toHaveLength(pts.length);
    now.forEach((p, i) => {
      expect(Math.abs(p.x - pts[i]!.x)).toBeLessThan(1e-9);
      expect(Math.abs(p.y - pts[i]!.y)).toBeLessThan(1e-9);
    });
  }
  return after;
}

const every = () => [
  createRect({ width: 10, height: 5, transform: tf(3, 4, 30, 1.5, 0.5) }),
  createEllipse({ width: 8, height: 6, transform: tf(-2, 7, -15) }),
  createText({ content: "Hola", transform: tf(1, 1, 10, 2, 2) }),
  createImage("img", { transform: tf(5, 5, 0, -1, 1) }),
  createReference("ref", { transform: tf(0, 9, 90) }),
  createLine({ points: [{ x: 0, y: 0 }, { x: 10, y: 3 }], transform: tf(2, 2, 45) }),
  createPath({
    subpaths: [
      {
        closed: true,
        points: [
          { x: 0, y: 0, in: null, out: { x: 3, y: -2 }, kind: "corner" },
          { x: 10, y: 0, in: { x: 7, y: -2 }, out: null, kind: "corner" },
          { x: 5, y: 8, in: null, out: null, kind: "corner" },
        ],
      },
    ],
    transform: tf(-4, 3, 20, 1, 2),
  }),
];

describe("ungroupCommands bakes the group's transform", () => {
  it("translate + rotate + uniform scale: every kind keeps its world matrix", () => {
    const g = createGroup(every(), { transform: tf(40, 60, 35, 1.75, 1.75) });
    const after = ungroupKeepsPlace(g);
    // rotations add and scales multiply
    const rect = after.layers[0]!.children[1]!;
    expect(rect.transform.rotation).toBeCloseTo(65, 9);
    expect(rect.transform.scaleX).toBeCloseTo(1.5 * 1.75, 9);
    expect(rect.transform.scaleY).toBeCloseTo(0.5 * 1.75, 9);
  });

  it("non-uniform group scale with children at multiples of 90° relative to it", () => {
    const kids = [0, 90, 180, 270, -90].map((r, i) => createRect({ width: 10, height: 4, transform: tf(i * 3, i, r, 1, 1.5) }));
    const after = ungroupKeepsPlace(createGroup(kids, { transform: tf(10, 20, 30, 2, 0.5) }));
    // at 90°, the group's x scale lands on the child's y axis
    const at90 = after.layers[0]!.children[2]!.transform;
    expect(Math.abs(at90.scaleX)).toBeCloseTo(0.5, 9);
    expect(Math.abs(at90.scaleY)).toBeCloseTo(1.5 * 2, 9);
  });

  it("a mirrored group (negative scale) keeps every child in place", () => {
    ungroupKeepsPlace(createGroup(every(), { transform: tf(5, 5, 15, -1, 1) }));
  });

  it("path and line under skew: their points take the shear and keep their world positions", () => {
    const path = every()[6] as PathNode;
    const line = every()[5] as LineNode;
    const after = ungroupKeepsPlace(createGroup([path, line], { transform: tf(10, 10, 0, 2, 1) }), [path.id, line.id]);
    expect(findNode(after, path.id)!.node.type).toBe("path");
  });

  it("nested group: representable → only its transform changes", () => {
    const inner = createGroup([createRect({ transform: tf(1, 2, 30) })], { transform: tf(5, 5, 45, 2, 2) });
    const after = ungroupKeepsPlace(createGroup([inner], { transform: tf(10, 0, 30, 3, 3) }));
    expect(findNode(after, inner.id)!.node.type).toBe("group");
  });

  it("nested group under skew: its leaves take the transform, the group gets identity", () => {
    const leaf = createRect({ transform: tf(1, 2, 60) }); // 30 + 60 = 90° relative to the stretch
    const inner = createGroup([leaf], { transform: tf(5, 5, 30) });
    const after = ungroupKeepsPlace(createGroup([inner], { transform: tf(0, 0, 0, 2, 1) }));
    expect(findNode(after, inner.id)!.node.transform).toEqual(tf(0, 0));
  });

  it("a rect under skew cannot be ungrouped: canUngroup is false and ungroupCommands throws", () => {
    const g = createGroup([createRect({ transform: tf(0, 0, 30) })], { transform: tf(0, 0, 0, 2, 1) });
    const doc = docWith(g);
    expect(canUngroup(doc, g.id)).toBe(false);
    expect(() => ungroupCommands(doc, g.id)).toThrow(expect.objectContaining({ code: "INVALID_VALUE" }));
  });

  it("canUngroup is false for something that is not a group", () => {
    const g = createGroup([createRect()]);
    const doc = docWith(g);
    expect(canUngroup(doc, doc.layers[0]!.children[0]!.id)).toBe(false);
    expect(canUngroup(doc, "nope")).toBe(false);
  });

  it("stored rotation and scales are snapped to whole numbers within 1e-9", () => {
    const r = createRect({ transform: tf(1, 2) });
    const after = ungroupKeepsPlace(createGroup([r], { transform: tf(10, 10, 30, 2, 1) }));
    const t = findNode(after, r.id)!.node.transform;
    expect(t.rotation).toBe(30);
    expect(t.scaleX).toBe(2);
    expect(t.scaleY).toBe(1);
  });

  it("a mirrored child under a stretched group keeps its negative scaleX and its rotation", () => {
    const r = createRect({ transform: tf(1, 2, 0, -1, 1) });
    const after = ungroupKeepsPlace(createGroup([r], { transform: tf(10, 10, 0, 2, 1) }));
    expect(findNode(after, r.id)!.node.transform).toEqual(tf(12, 12, 0, -2, 1));
  });

  it("the skew bake keeps each subpath's closed flag and each point's kind", () => {
    const path = createPath({
      subpaths: [
        { closed: true, points: [{ x: 0, y: 0, in: null, out: null, kind: "corner" }, { x: 4, y: 0, in: { x: 3, y: 1 }, out: { x: 5, y: -1 }, kind: "symmetric" }] },
        { closed: false, points: [{ x: 0, y: 5, in: null, out: { x: 1, y: 6 }, kind: "smooth" }, { x: 4, y: 5, in: null, out: null, kind: "corner" }] },
      ],
      transform: tf(0, 0, 30),
    });
    const after = ungroupKeepsPlace(createGroup([path], { transform: tf(0, 0, 0, 2, 1) }), [path.id]);
    const baked = findNode(after, path.id)!.node as PathNode;
    expect(baked.subpaths.map((s) => s.closed)).toEqual([true, false]);
    expect(baked.subpaths.map((s) => s.points.map((p) => p.kind))).toEqual([["corner", "symmetric"], ["smooth", "corner"]]);
  });

  it("the inverse of the ungroup batch restores the document exactly (representable and skew bake)", () => {
    for (const g of [
      createGroup(every(), { transform: tf(40, 60, 35, 1.75, 1.75) }),
      createGroup([every()[6]!, every()[5]!], { transform: tf(10, 10, 0, 2, 1) }),
      createGroup([createGroup([createRect({ transform: tf(1, 2, 60) })], { transform: tf(5, 5, 30) })], { transform: tf(0, 0, 0, 2, 1) }),
    ]) {
      const doc = docWith(g);
      const { doc: after, inverse } = applyCommand(doc, ungroupCommands(doc, g.id));
      expect(after).not.toEqual(doc);
      expect(applyCommand(after, inverse).doc).toEqual(doc);
    }
  });
});

