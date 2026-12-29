import { describe, expect, it } from "vitest";
import {
  applyCommand,
  applyHomography,
  blendCommands,
  buildShapeBuilderRegions,
  createDocument,
  createEllipse,
  createRect,
  distortCommands,
  evalAppearanceShift,
  evalBlendEasing,
  expandBlendCommands,
  findBlendVertex,
  findNode,
  hitShapeBuilderRegion,
  isBlendGroup,
  nodeBounds,
  perspectiveQuad,
  releaseBlendCommands,
  rgb,
  shapeBuilderCommands,
  shearQuad,
  solveHomography,
  syncLiveBlendsCommands,
  updateBlendCommands,
  type Command,
  type GroupNode,
  type PathNode,
  type Quad,
  type VectorDocument,
} from "@vector/core";

function applyAll(doc: VectorDocument, cmds: readonly Command[]): VectorDocument {
  let cur = doc;
  for (const c of cmds) cur = applyCommand(cur, c).doc;
  return cur;
}

describe("Plan 9 core — Shape Builder", () => {
  it("detects 3 atomic regions for two overlapping rectangles, merges 2, or erases 1", () => {
    const doc = createDocument();
    doc.layers[0]!.children.push(
      createRect({
        id: "a",
        transform: { x: 10, y: 10, rotation: 0, scaleX: 1, scaleY: 1 },
        width: 30,
        height: 20,
        style: { fill: rgb(255, 0, 0), stroke: null },
      }),
      createRect({
        id: "b",
        transform: { x: 25, y: 10, rotation: 0, scaleX: 1, scaleY: 1 },
        width: 30,
        height: 20,
        style: { fill: rgb(0, 0, 255), stroke: null },
      }),
    );

    const session = buildShapeBuilderRegions(doc, ["a", "b"])!;
    expect(session).not.toBeNull();
    expect(session.regions).toHaveLength(3);

    const leftIdx = hitShapeBuilderRegion(session.regions, { x: 15, y: 20 });
    const midIdx = hitShapeBuilderRegion(session.regions, { x: 32, y: 20 });
    const rightIdx = hitShapeBuilderRegion(session.regions, { x: 48, y: 20 });
    expect(leftIdx).toBeGreaterThanOrEqual(0);
    expect(midIdx).toBeGreaterThanOrEqual(0);
    expect(rightIdx).toBeGreaterThanOrEqual(0);
    expect(new Set([leftIdx, midIdx, rightIdx]).size).toBe(3);

    // Merge left + middle -> 2 shapes total (merged left+mid, and untouched right)
    const merged = shapeBuilderCommands(doc, ["a", "b"], [leftIdx, midIdx], "merge");
    expect(merged.createdIds).toHaveLength(2);
    const docMerged = applyAll(doc, merged.commands);
    expect(docMerged.layers[0]!.children).toHaveLength(2);

    // Erase middle overlap -> 2 shapes left (left wing + right wing)
    const erased = shapeBuilderCommands(doc, ["a", "b"], [midIdx], "erase");
    expect(erased.createdIds).toHaveLength(2);
    const docErased = applyAll(doc, erased.commands);
    expect(docErased.layers[0]!.children).toHaveLength(2);
  });
});

describe("Plan 9 core — Free Transform / Perspective / Shear", () => {
  it("solveHomography maps all 4 corners accurately and distortCommands preserves style and blendMode", () => {
    const src: Quad = [
      { x: 10, y: 10 },
      { x: 50, y: 10 },
      { x: 50, y: 40 },
      { x: 10, y: 40 },
    ];
    const dst = perspectiveQuad(src, 0, { x: 8, y: 0 }, "x");
    // Top-left moves right by +8 -> 18; top-right moves left by -8 -> 42
    expect(dst[0].x).toBe(18);
    expect(dst[1].x).toBe(42);

    const h = solveHomography(src, dst)!;
    expect(h).not.toBeNull();
    for (let i = 0; i < 4; i++) {
      const p = applyHomography(h, src[i]!)!;
      expect(p.x).toBeCloseTo(dst[i]!.x, 5);
      expect(p.y).toBeCloseTo(dst[i]!.y, 5);
    }

    const doc = createDocument();
    doc.layers[0]!.children.push(
      createRect({
        id: "r1",
        transform: { x: 10, y: 10, rotation: 0, scaleX: 1, scaleY: 1 },
        width: 40,
        height: 30,
        blendMode: "screen",
        style: { fill: rgb(10, 200, 100), stroke: null },
      }),
    );

    const res = distortCommands(doc, ["r1"], src, dst);
    expect(res.commands.length).toBeGreaterThan(0);
    const next = applyAll(doc, res.commands);
    const path = findNode(next, res.resultIds[0]!)?.node as PathNode;
    expect(path.type).toBe("path");
    expect(path.blendMode).toBe("screen");
    expect(path.style.fill).toEqual(rgb(10, 200, 100));
    const b = nodeBounds(next, path.id)!;
    expect(b.x).toBeCloseTo(10, 2);
    expect(b.width).toBeCloseTo(40, 2);
  });

  it("shearQuad shifts top edge horizontally without moving bottom edge", () => {
    const src: Quad = [
      { x: 0, y: 0 },
      { x: 20, y: 0 },
      { x: 20, y: 20 },
      { x: 0, y: 20 },
    ];
    const sheared = shearQuad(src, 0, { x: 10, y: 5 });
    expect(sheared[0]).toEqual({ x: 10, y: 0 });
    expect(sheared[1]).toEqual({ x: 30, y: 0 });
    expect(sheared[2]).toEqual({ x: 20, y: 20 });
    expect(sheared[3]).toEqual({ x: 0, y: 20 });
  });
});

describe("Plan 9 core — Blend", () => {
  it("blends geometry, fill color, and opacity between rect and ellipse, supports live step update and expand", () => {
    const doc = createDocument();
    doc.layers[0]!.children.push(
      createRect({
        id: "start",
        transform: { x: 10, y: 10, rotation: 0, scaleX: 1, scaleY: 1 },
        width: 20,
        height: 20,
        opacity: 1,
        style: { fill: rgb(255, 0, 0), stroke: null },
      }),
      createEllipse({
        id: "end",
        transform: { x: 90, y: 10, rotation: 0, scaleX: 1, scaleY: 1 },
        width: 30,
        height: 30,
        opacity: 0.2,
        style: { fill: rgb(0, 0, 255), stroke: null },
      }),
    );

    const res = blendCommands(doc, ["start", "end"], { mode: "steps", steps: 4, distanceMm: 5 });
    expect(res.resultId).not.toBeNull();
    const doc1 = applyAll(doc, res.commands);
    const group = findNode(doc1, res.resultId!)?.node as GroupNode;
    expect(isBlendGroup(group)).toBe(true);
    // start + 4 intermediate steps + end = 6 children
    expect(group.children).toHaveLength(6);

    // Midpoint child (index 2 or 3) should have blended color & opacity
    const mid = group.children[2] as PathNode;
    expect(mid.opacity).toBeGreaterThan(0.2);
    expect(mid.opacity).toBeLessThan(1);
    expect(mid.style.fill?.space).toBe("rgb");
    if (mid.style.fill?.space === "rgb") {
      expect(mid.style.fill.r).toBeGreaterThan(50);
      expect(mid.style.fill.b).toBeGreaterThan(50);
    }

    // Update steps from 4 -> 8
    const updCmds = updateBlendCommands(doc1, group.id, { mode: "steps", steps: 8, distanceMm: 5 });
    const doc2 = applyAll(doc1, updCmds);
    const group2 = findNode(doc2, group.id)?.node as GroupNode;
    expect(group2.children).toHaveLength(10); // start + 8 + end
    expect(group2.blend?.steps).toBe(8);

    // Switch to distance mode (80mm span / 20mm distance -> ~3 intermediate steps)
    const distCmds = updateBlendCommands(doc2, group.id, { mode: "distance", steps: 8, distanceMm: 20 });
    const doc3 = applyAll(doc2, distCmds);
    const group3 = findNode(doc3, group.id)?.node as GroupNode;
    expect(group3.blend?.mode).toBe("distance");
    expect(group3.children.length).toBeGreaterThanOrEqual(4);

    // Expand blend -> removes `blend` metadata and unlocks all intermediate paths
    const expCmds = expandBlendCommands(doc3, group.id);
    const doc4 = applyAll(doc3, expCmds);
    const expanded = findNode(doc4, group.id)?.node as GroupNode;
    expect(isBlendGroup(expanded)).toBe(false);
    expect(expanded.children.length).toBe(group3.children.length);
    for (const ch of expanded.children) expect(ch.locked).toBe(false);
  });

  it("locks intermediate steps while blend is live and auto-rebuilds them when an operator shape changes color or geometry", () => {
    const doc = createDocument();
    doc.layers[0]!.children.push(
      createRect({
        id: "opA",
        transform: { x: 10, y: 10, rotation: 0, scaleX: 1, scaleY: 1 },
        width: 20,
        height: 20,
        style: { fill: rgb(255, 0, 0), stroke: null },
      }),
      createRect({
        id: "opB",
        transform: { x: 90, y: 10, rotation: 0, scaleX: 1, scaleY: 1 },
        width: 20,
        height: 20,
        style: { fill: rgb(0, 0, 255), stroke: null },
      }),
    );

    const res = blendCommands(doc, ["opA", "opB"], { mode: "steps", steps: 3, distanceMm: 5 });
    const docLive = applyAll(doc, res.commands);
    const group = findNode(docLive, res.resultId!)?.node as GroupNode;

    // Endpoints are unlocked (editable); intermediate steps are locked until Expand
    expect(group.children[0]!.locked).toBe(false);
    expect(group.children[1]!.locked).toBe(true);
    expect(group.children[2]!.locked).toBe(true);
    expect(group.children[3]!.locked).toBe(true);
    expect(group.children[4]!.locked).toBe(false);

    // Recolor operator A from red (255,0,0) -> green (0,255,0) and move it
    const editCmds: Command[] = [
      {
        type: "updateNode",
        id: group.children[0]!.id,
        patch: {
          style: { fill: rgb(0, 255, 0), stroke: null },
          transform: { x: 10, y: 50, rotation: 0, scaleX: 1, scaleY: 1 },
        },
      },
    ];
    const docEdited = applyAll(docLive, editCmds);
    const syncCmds = syncLiveBlendsCommands(docLive, docEdited, editCmds);
    expect(syncCmds.length).toBeGreaterThan(0);
    const docSynced = applyAll(docEdited, syncCmds);

    const syncedGroup = findNode(docSynced, group.id)?.node as GroupNode;
    const midStep = syncedGroup.children[2] as PathNode;
    // Midpoint between green (0,255,0) and blue (0,0,255) must have r=0, g~128, b~128 and y~30
    expect(midStep.style.fill?.space).toBe("rgb");
    if (midStep.style.fill?.space === "rgb") {
      expect(midStep.style.fill.r).toBe(0);
      expect(midStep.style.fill.g).toBeGreaterThan(100);
      expect(midStep.style.fill.b).toBeGreaterThan(100);
    }
    expect(midStep.transform.y).toBeCloseTo(30, 1);
  });

  it("supports smooth mode, easing, appearance shift, direction reverse, orientation, vertex mapping, and release", () => {
    // Easing & Appearance math checks
    expect(evalBlendEasing(0.5, "linear")).toBeCloseTo(0.5, 5);
    expect(evalBlendEasing(0.5, "easeIn")).toBeLessThan(0.5);
    expect(evalBlendEasing(0.5, "easeOut")).toBeGreaterThan(0.5);
    expect(evalAppearanceShift(0.2, 20)).toBeCloseTo(0.5, 3);
    expect(evalAppearanceShift(0.8, 80)).toBeCloseTo(0.5, 3);

    const doc = createDocument();
    doc.layers[0]!.children.push(
      createRect({
        id: "sqA",
        transform: { x: 10, y: 10, rotation: 0, scaleX: 1, scaleY: 1 },
        width: 20,
        height: 20,
        style: { fill: rgb(255, 0, 0), stroke: null },
      }),
      createRect({
        id: "sqB",
        transform: { x: 80, y: 10, rotation: 0, scaleX: 1, scaleY: 1 },
        width: 20,
        height: 20,
        style: { fill: rgb(0, 0, 255), stroke: null },
      }),
    );

    // Pick top-left vertex of sqA (10, 10) and bottom-right vertex of sqB (100, 30)
    const vA = findBlendVertex(doc, "sqA", { x: 10.2, y: 10.1 }, 2)!;
    const vB = findBlendVertex(doc, "sqB", { x: 99.8, y: 29.9 }, 2)!;
    expect(vA).not.toBeNull();
    expect(vB).not.toBeNull();
    expect(Math.abs(vA.fraction - vB.fraction)).toBeGreaterThan(0.2);

    // Create smooth blend with vertex twist + reverse stacking
    const smoothRes = blendCommands(doc, ["sqA", "sqB"], {
      mode: "smooth",
      steps: 6,
      distanceMm: 5,
      orientation: "path",
      reverse: true,
      startFractionA: vA.fraction,
      startFractionB: vB.fraction,
    });
    const docSmooth = applyAll(doc, smoothRes.commands);
    const smoothGroup = findNode(docSmooth, smoothRes.resultId!)?.node as GroupNode;
    expect(smoothGroup.blend?.mode).toBe("smooth");
    expect(smoothGroup.blend?.reverse).toBe(true);
    expect(smoothGroup.blend?.orientation).toBe("path");
    expect(smoothGroup.children.length).toBeGreaterThanOrEqual(14); // start + >=12 smooth steps + end

    // Switch to steps with custom easing and 20% appearance shift (color transitions faster near start)
    const updCmds = updateBlendCommands(docSmooth, smoothGroup.id, {
      mode: "steps",
      steps: 3,
      easingType: "custom",
      easingCenter: 30,
      easingStrength: 60,
      appearanceShift: 20,
      reverse: false,
    });
    const docSteps = applyAll(docSmooth, updCmds);
    const stepsGroup = findNode(docSteps, smoothGroup.id)?.node as GroupNode;
    expect(stepsGroup.children).toHaveLength(5);
    expect(stepsGroup.blend?.reverse).toBe(false);
    expect(stepsGroup.blend?.startFractionA).toBeCloseTo(vA.fraction, 5);

    // Release blend restores just the 2 endpoint shapes
    const rel = releaseBlendCommands(docSteps, smoothGroup.id);
    expect(rel.releasedIds).toHaveLength(2);
    const docRel = applyAll(docSteps, rel.commands);
    expect(findNode(docRel, smoothGroup.id)).toBeNull();
    expect(docRel.layers[0]!.children).toHaveLength(2);
  });

  it("blending two rectangles of different aspect ratios (53x60 -> 114x83) produces exact sharp 4-corner rectangles", () => {
    const doc = createDocument();
    doc.layers[0]!.children.push(
      createRect({
        id: "rSmall",
        transform: { x: 10, y: 20, rotation: 0, scaleX: 1, scaleY: 1 },
        width: 53,
        height: 60,
      }),
      createRect({
        id: "rWide",
        transform: { x: 120, y: 10, rotation: 0, scaleX: 1, scaleY: 1 },
        width: 114,
        height: 83,
      }),
    );

    const res = blendCommands(doc, ["rSmall", "rWide"], { mode: "steps", steps: 5, distanceMm: 5 });
    const after = applyAll(doc, res.commands);
    const group = findNode(after, res.resultId!)?.node as GroupNode;
    // Check every intermediate step has exactly 4 sharp corner vertices (no chamfering/rounding)
    for (let i = 1; i < group.children.length - 1; i++) {
      const step = group.children[i] as PathNode;
      expect(step.type).toBe("path");
      expect(step.subpaths).toHaveLength(1);
      expect(step.subpaths[0]!.closed).toBe(true);
      expect(step.subpaths[0]!.points).toHaveLength(4);
      for (const pt of step.subpaths[0]!.points) {
        expect(pt.in).toBeNull();
        expect(pt.out).toBeNull();
        expect(pt.kind).toBe("corner");
      }
    }
  });
});
