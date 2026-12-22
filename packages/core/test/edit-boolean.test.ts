import { describe, expect, it } from "vitest";
import {
  applyCommand,
  booleanCommands,
  booleanSubpaths,
  canBoolean,
  createDocument,
  createEllipse,
  createRect,
  divideSubpaths,
  findNode,
  IDENTITY,
  nodeBounds,
  nodeToSubpaths,
  rgb,
  transformSubpaths,
  type GroupNode,
  type PathNode,
} from "../src/index";

function subpathArea(sp: PathNode["subpaths"][number]): number {
  const pts = sp.points;
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    area += a.x * b.y - b.x * a.y;
  }
  return Math.abs(area) * 0.5;
}

describe("Pathfinder boolean operations (unite, subtract, intersect, exclude)", () => {
  it("unites two overlapping rectangles into a single exact 8-point polygon with correct area and bounds", () => {
    const doc = createDocument({ name: "Bool", width: 200, height: 200 });
    const a = createRect({
      width: 20,
      height: 20,
      transform: { x: 10, y: 10, rotation: 0, scaleX: 1, scaleY: 1 },
      style: { fill: rgb(255, 0, 0), stroke: null },
    });
    const b = createRect({
      width: 20,
      height: 20,
      transform: { x: 20, y: 20, rotation: 0, scaleX: 1, scaleY: 1 },
      style: { fill: rgb(0, 0, 255), stroke: null },
    });
    doc.layers[0]!.children.push(a, b);

    expect(canBoolean(doc, [a.id, b.id])).toBe(true);
    const { commands, resultId } = booleanCommands(doc, [a.id, b.id], "unite");
    expect(resultId).not.toBeNull();
    const { doc: next } = applyCommand(doc, { type: "batch", commands });

    expect(next.layers[0]!.children).toHaveLength(1);
    const res = findNode(next, resultId!)!.node as PathNode;
    expect(res.type).toBe("path");
    // Inherits base shape (bottom-most) style
    expect(res.style.fill).toEqual(rgb(255, 0, 0));
    expect(res.subpaths).toHaveLength(1);
    expect(res.subpaths[0]!.points).toHaveLength(8);
    // Area = 400 + 400 - 100 = 700 mm^2
    expect(subpathArea(res.subpaths[0]!)).toBeCloseTo(700, 1);
    const bounds = nodeBounds(next, resultId!)!;
    expect(bounds.x).toBeCloseTo(10, 3);
    expect(bounds.y).toBeCloseTo(10, 3);
    expect(bounds.width).toBeCloseTo(30, 3);
    expect(bounds.height).toBeCloseTo(30, 3);
  });

  it("subtracts front shape from back shape (including cutting a hole completely inside)", () => {
    const doc = createDocument({ name: "Hole", width: 200, height: 200 });
    const outer = createRect({
      width: 40,
      height: 40,
      transform: { x: 10, y: 10, rotation: 0, scaleX: 1, scaleY: 1 },
    });
    const inner = createRect({
      width: 10,
      height: 10,
      transform: { x: 25, y: 25, rotation: 0, scaleX: 1, scaleY: 1 },
    });
    doc.layers[0]!.children.push(outer, inner);

    const { commands, resultId } = booleanCommands(doc, [outer.id, inner.id], "subtract");
    expect(resultId).not.toBeNull();
    const { doc: next } = applyCommand(doc, { type: "batch", commands });
    const res = findNode(next, resultId!)!.node as PathNode;
    // Outer ring + inner hole ring = 2 subpaths
    expect(res.subpaths).toHaveLength(2);
    const areas = res.subpaths.map(subpathArea).sort((x, y) => y - x);
    expect(areas[0]).toBeCloseTo(1600, 1);
    expect(areas[1]).toBeCloseTo(100, 1);
  });

  it("intersects two overlapping rectangles into the exact overlap square", () => {
    const doc = createDocument({ name: "Int", width: 200, height: 200 });
    const a = createRect({ width: 20, height: 20, transform: { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 } });
    const b = createRect({ width: 20, height: 20, transform: { x: 10, y: 5, rotation: 0, scaleX: 1, scaleY: 1 } });
    doc.layers[0]!.children.push(a, b);

    const { commands, resultId } = booleanCommands(doc, [a.id, b.id], "intersect");
    const { doc: next } = applyCommand(doc, { type: "batch", commands });
    const res = findNode(next, resultId!)!.node as PathNode;
    expect(res.subpaths).toHaveLength(1);
    const bounds = nodeBounds(next, resultId!)!;
    expect(bounds.x).toBeCloseTo(10, 3);
    expect(bounds.y).toBeCloseTo(5, 3);
    expect(bounds.width).toBeCloseTo(10, 3);
    expect(bounds.height).toBeCloseTo(15, 3);
  });

  it("excludes (XOR) two overlapping rectangles into two L-shaped subpaths", () => {
    const doc = createDocument({ name: "Xor", width: 200, height: 200 });
    const a = createRect({ width: 20, height: 20, transform: { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 } });
    const b = createRect({ width: 20, height: 20, transform: { x: 10, y: 10, rotation: 0, scaleX: 1, scaleY: 1 } });
    doc.layers[0]!.children.push(a, b);

    const { commands, resultId } = booleanCommands(doc, [a.id, b.id], "exclude");
    const { doc: next } = applyCommand(doc, { type: "batch", commands });
    const res = findNode(next, resultId!)!.node as PathNode;
    expect(res.subpaths).toHaveLength(2);
    const totalArea = res.subpaths.reduce((acc, s) => acc + subpathArea(s), 0);
    // 400 + 400 - 2*100 = 600
    expect(totalArea).toBeCloseTo(600, 1);
  });

  it("unites overlapping circles into a smooth fitted cubic Bezier path", () => {
    const c1 = createEllipse({ width: 40, height: 40, transform: { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 } });
    const c2 = createEllipse({ width: 40, height: 40, transform: { x: 20, y: 0, rotation: 0, scaleX: 1, scaleY: 1 } });
    const s1 = transformSubpaths(nodeToSubpaths(c1), IDENTITY);
    const s2 = transformSubpaths(nodeToSubpaths(c2), [1, 0, 0, 1, 20, 0]);
    const res = booleanSubpaths([s1, s2], "unite");
    expect(res).toHaveLength(1);
    // Fitted Bézier path should have far fewer nodes than raw flattened polygon and include curve handles
    expect(res[0]!.points.length).toBeLessThan(24);
    expect(res[0]!.points.some((p) => p.out !== null || p.in !== null)).toBe(true);
  });

  it("returns empty result without deleting nodes when intersecting disjoint shapes", () => {
    const doc = createDocument({ name: "Disjoint", width: 200, height: 200 });
    const a = createRect({ width: 10, height: 10, transform: { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 } });
    const b = createRect({ width: 10, height: 10, transform: { x: 50, y: 50, rotation: 0, scaleX: 1, scaleY: 1 } });
    doc.layers[0]!.children.push(a, b);

    const { commands, resultId } = booleanCommands(doc, [a.id, b.id], "intersect");
    expect(resultId).toBeNull();
    expect(commands).toEqual([]);
  });

  it("divides two overlapping rectangles into a GroupNode of 3 separate PathNodes inheriting topmost styles", () => {
    const doc = createDocument({ name: "Divide", width: 200, height: 200 });
    const red = rgb(255, 0, 0);
    const blue = rgb(0, 0, 255);
    const a = createRect({
      width: 20,
      height: 20,
      transform: { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 },
      style: { fill: red, stroke: null },
    });
    const b = createRect({
      width: 20,
      height: 20,
      transform: { x: 10, y: 10, rotation: 0, scaleX: 1, scaleY: 1 },
      style: { fill: blue, stroke: null },
    });
    doc.layers[0]!.children.push(a, b);

    const { commands, resultId } = booleanCommands(doc, [a.id, b.id], "divide");
    expect(resultId).not.toBeNull();
    const { doc: next } = applyCommand(doc, { type: "batch", commands });
    expect(next.layers[0]!.children).toHaveLength(1);

    const group = findNode(next, resultId!)!.node as GroupNode;
    expect(group.type).toBe("group");
    expect(group.children).toHaveLength(3);
    expect(group.children.every((c) => c.type === "path")).toBe(true);

    // 1 piece only from bottom shape A (red, area 300), 2 pieces covered by top shape B (blue, areas 100 and 300)
    const pieces = group.children as PathNode[];
    const redPieces = pieces.filter((p) => JSON.stringify(p.style.fill) === JSON.stringify(red));
    const bluePieces = pieces.filter((p) => JSON.stringify(p.style.fill) === JSON.stringify(blue));
    expect(redPieces).toHaveLength(1);
    expect(bluePieces).toHaveLength(2);

    const areas = pieces.map((p) => subpathArea(p.subpaths[0]!)).sort((x, y) => x - y);
    expect(areas[0]).toBeCloseTo(100, 1);
    expect(areas[1]).toBeCloseTo(300, 1);
    expect(areas[2]).toBeCloseTo(300, 1);
  });

  it("divides an enclosed rectangle inside an outer rectangle into a group of 2 pieces (frame with hole + inner piece)", () => {
    const doc = createDocument({ name: "DivHole", width: 200, height: 200 });
    const outer = createRect({
      width: 40,
      height: 40,
      transform: { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 },
      style: { fill: rgb(255, 0, 0), stroke: null },
    });
    const inner = createRect({
      width: 10,
      height: 10,
      transform: { x: 15, y: 15, rotation: 0, scaleX: 1, scaleY: 1 },
      style: { fill: rgb(0, 255, 0), stroke: null },
    });
    doc.layers[0]!.children.push(outer, inner);

    const { commands, resultId } = booleanCommands(doc, [outer.id, inner.id], "divide");
    const { doc: next } = applyCommand(doc, { type: "batch", commands });
    const group = findNode(next, resultId!)!.node as GroupNode;
    expect(group.type).toBe("group");
    expect(group.children).toHaveLength(2);
    const frame = group.children[0] as PathNode;
    const center = group.children[1] as PathNode;
    // Frame has outer ring + hole ring = 2 subpaths; inner piece has 1 subpath
    expect(frame.subpaths).toHaveLength(2);
    expect(center.subpaths).toHaveLength(1);
    expect(subpathArea(center.subpaths[0]!)).toBeCloseTo(100, 1);
  });

  it("divides two overlapping circles into 3 separate curved pieces", () => {
    const c1 = createEllipse({ width: 40, height: 40 });
    const c2 = createEllipse({ width: 40, height: 40 });
    const s1 = transformSubpaths(nodeToSubpaths(c1), IDENTITY);
    const s2 = transformSubpaths(nodeToSubpaths(c2), [1, 0, 0, 1, 20, 0]);
    const pieces = divideSubpaths([s1, s2]);
    expect(pieces).toHaveLength(3);
  });
});
