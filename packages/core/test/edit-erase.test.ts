import { describe, expect, it } from "vitest";
import {
  applyCommand,
  createDocument,
  createEllipse,
  createPath,
  createRect,
  eraseCommands,
  findNode,
  nodeBounds,
  rgb,
  strokeToCapsuleSubpaths,
  type Command,
  type PathNode,
  type VectorDocument,
} from "@vector/core";

function applyAll(doc: VectorDocument, cmds: readonly Command[]): VectorDocument {
  let cur = doc;
  for (const c of cmds) {
    cur = applyCommand(cur, c).doc;
  }
  return cur;
}

describe("strokeToCapsuleSubpaths", () => {
  it("builds a closed circular subpath for a single point", () => {
    const caps = strokeToCapsuleSubpaths([{ x: 10, y: 10 }], 3);
    expect(caps).toHaveLength(1);
    expect(caps[0]![0]!.at(0)?.type).toBe("M");
    expect(caps[0]![0]!.at(-1)?.type).toBe("Z");
  });

  it("builds capsule polygons for multi-segment strokes", () => {
    const caps = strokeToCapsuleSubpaths(
      [
        { x: 0, y: 0 },
        { x: 20, y: 0 },
        { x: 20, y: 20 },
      ],
      2,
    );
    expect(caps.length).toBeGreaterThanOrEqual(2);
  });
});

describe("eraseCommands", () => {
  it("partially erases a rectangle into a PathNode preserving style, opacity, and blendMode", () => {
    const doc = createDocument();
    const rect = createRect({
      id: "r1",
      name: "Caja",
      transform: { x: 10, y: 10, rotation: 0, scaleX: 1, scaleY: 1 },
      width: 40,
      height: 40,
      opacity: 0.75,
      blendMode: "multiply",
      style: { fill: rgb(220, 40, 40), stroke: null },
    });
    doc.layers[0]!.children.push(rect);

    // Bite into the right edge of the rect
    const res = eraseCommands(
      doc,
      [],
      [
        { x: 45, y: 25 },
        { x: 55, y: 25 },
      ],
      5,
    );
    expect(res.deletedIds).toEqual(["r1"]);
    expect(res.createdIds).toHaveLength(1);

    const next = applyAll(doc, res.commands);
    expect(findNode(next, "r1")).toBeNull();
    const created = findNode(next, res.createdIds[0]!)?.node as PathNode | undefined;
    expect(created?.type).toBe("path");
    expect(created?.name).toBe("Caja");
    expect(created?.opacity).toBe(0.75);
    expect(created?.blendMode).toBe("multiply");
    expect(created?.style.fill).toEqual(rgb(220, 40, 40));
  });

  it("splits a rectangle completely sliced in half into two separate PathNodes", () => {
    const doc = createDocument();
    const rect = createRect({
      id: "r1",
      transform: { x: 10, y: 10, rotation: 0, scaleX: 1, scaleY: 1 },
      width: 40,
      height: 20,
    });
    doc.layers[0]!.children.push(rect);

    // Slice vertically right through x = 30
    const res = eraseCommands(
      doc,
      [],
      [
        { x: 30, y: 0 },
        { x: 30, y: 40 },
      ],
      3,
    );
    expect(res.deletedIds).toEqual(["r1"]);
    expect(res.createdIds).toHaveLength(2);

    const next = applyAll(doc, res.commands);
    expect(next.layers[0]!.children).toHaveLength(2);
    const boxes = res.createdIds.map((id) => nodeBounds(next, id)!).sort((a, b) => a.x - b.x);
    expect(boxes[0]!.x).toBeCloseTo(10, 1);
    expect(boxes[0]!.x + boxes[0]!.width).toBeCloseTo(27, 1);
    expect(boxes[1]!.x).toBeCloseTo(33, 1);
    expect(boxes[1]!.x + boxes[1]!.width).toBeCloseTo(50, 1);
  });

  it("completely deletes a small shape swallowed by the eraser", () => {
    const doc = createDocument();
    doc.layers[0]!.children.push(
      createRect({
        id: "tiny",
        transform: { x: 20, y: 20, rotation: 0, scaleX: 1, scaleY: 1 },
        width: 4,
        height: 4,
      }),
    );

    const res = eraseCommands(doc, [], [{ x: 22, y: 22 }], 10);
    expect(res.deletedIds).toEqual(["tiny"]);
    expect(res.createdIds).toEqual([]);
    const next = applyAll(doc, res.commands);
    expect(next.layers[0]!.children).toHaveLength(0);
  });

  it("skips shapes not geometrically touched by the eraser", () => {
    const doc = createDocument();
    // Circle centered at (50, 50) radius 20; top-left corner of bbox is (30, 30) which is outside the circle.
    doc.layers[0]!.children.push(
      createEllipse({
        id: "e1",
        transform: { x: 30, y: 30, rotation: 0, scaleX: 1, scaleY: 1 },
        width: 40,
        height: 40,
      }),
    );

    const res = eraseCommands(doc, [], [{ x: 31, y: 31 }], 1);
    expect(res.commands).toEqual([]);
    expect(res.deletedIds).toEqual([]);
  });

  it("only erases selected shapes when targetIds is non-empty", () => {
    const doc = createDocument();
    doc.layers[0]!.children.push(
      createRect({ id: "a", transform: { x: 10, y: 10, rotation: 0, scaleX: 1, scaleY: 1 }, width: 30, height: 30 }),
      createRect({ id: "b", transform: { x: 10, y: 10, rotation: 0, scaleX: 1, scaleY: 1 }, width: 30, height: 30 }),
    );

    const res = eraseCommands(doc, ["a"], [{ x: 25, y: 25 }], 20);
    expect(res.deletedIds).toEqual(["a"]);
    const next = applyAll(doc, res.commands);
    expect(findNode(next, "a")).toBeNull();
    expect(findNode(next, "b")).not.toBeNull();
  });

  it("trims and splits an open PathNode (such as a brush stroke)", () => {
    const doc = createDocument();
    doc.layers[0]!.children.push(
      createPath({
        id: "stroke1",
        transform: { x: 0, y: 20, rotation: 0, scaleX: 1, scaleY: 1 },
        style: { fill: null, stroke: { color: rgb(0, 0, 0), width: 2, cap: "round", join: "round", dash: [] } },
        subpaths: [
          {
            closed: false,
            points: [
              { x: 0, y: 0, in: null, out: null, kind: "corner" },
              { x: 50, y: 0, in: null, out: null, kind: "corner" },
            ],
          },
        ],
      }),
    );

    const res = eraseCommands(
      doc,
      [],
      [
        { x: 25, y: 10 },
        { x: 25, y: 30 },
      ],
      4,
    );
    expect(res.deletedIds).toEqual(["stroke1"]);
    expect(res.createdIds).toHaveLength(2);
    const next = applyAll(doc, res.commands);
    for (const id of res.createdIds) {
      const node = findNode(next, id)?.node as PathNode | undefined;
      expect(node?.type).toBe("path");
      expect(node?.subpaths[0]?.closed).toBe(false);
    }
  });
});
