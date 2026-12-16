import { describe, expect, it } from "vitest";
import {
  applyCommand,
  contentBounds,
  createDocument,
  createLayer,
  createLine,
  createRect,
  fitPageToContentCommands,
  History,
  MIN_PAGE_MM,
  resizePageAnchorCommands,
  resizePageRectCommands,
} from "../src";

describe("page resize commands", () => {
  it("resizes from nw anchor without moving objects", () => {
    const doc = createDocument({ width: 100, height: 80 });
    const r = createRect({ width: 20, height: 10, transform: { x: 10, y: 15, rotation: 0, scaleX: 1, scaleY: 1 } });
    doc.layers[0]!.children.push(r);

    const cmds = resizePageAnchorCommands(doc, 200, 120, "nw");
    expect(cmds).toHaveLength(1);
    const next = applyCommand(doc, { type: "batch", commands: cmds }).doc;
    expect(next.page).toEqual({ width: 200, height: 120 });
    expect(next.layers[0]!.children[0]!.transform).toMatchObject({ x: 10, y: 15 });
  });

  it("resizes from center and se anchors, translating all root nodes (including locked and hidden)", () => {
    const doc = createDocument({ width: 100, height: 80 });
    const visible = createRect({ width: 20, height: 10, transform: { x: 10, y: 15, rotation: 0, scaleX: 1, scaleY: 1 } });
    const lockedLayer = createLayer("Calco");
    lockedLayer.locked = true;
    lockedLayer.visible = false;
    const lockedNode = createRect({ width: 50, height: 50, locked: true, visible: false, transform: { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 } });
    lockedLayer.children.push(lockedNode);
    doc.layers[0]!.children.push(visible);
    doc.layers.push(lockedLayer);

    // Center: 100x80 -> 200x120 expands +50 left/right and +20 top/bottom.
    const hist = new History(doc);
    hist.execute({ type: "batch", label: "Tamaño de página", commands: resizePageAnchorCommands(doc, 200, 120, "center") });
    expect(hist.doc.page).toEqual({ width: 200, height: 120 });
    expect(hist.doc.layers[0]!.children[0]!.transform).toMatchObject({ x: 60, y: 35 });
    expect(hist.doc.layers[1]!.children[0]!.transform).toMatchObject({ x: 50, y: 20 });

    // Undo restores both page and every node in a single step.
    hist.undo();
    expect(hist.doc.page).toEqual({ width: 100, height: 80 });
    expect(hist.doc.layers[0]!.children[0]!.transform).toMatchObject({ x: 10, y: 15 });
    expect(hist.doc.layers[1]!.children[0]!.transform).toMatchObject({ x: 0, y: 0 });

    // Bottom-right (se): 100x80 -> 150x60 shifts x by +50, y by -20.
    const seDoc = applyCommand(doc, { type: "batch", commands: resizePageAnchorCommands(doc, 150, 60, "se") }).doc;
    expect(seDoc.page).toEqual({ width: 150, height: 60 });
    expect(seDoc.layers[0]!.children[0]!.transform).toMatchObject({ x: 60, y: -5 });
    expect(seDoc.layers[1]!.children[0]!.transform).toMatchObject({ x: 50, y: -20 });
  });

  it("returns [] on no-op or invalid dimensions", () => {
    const doc = createDocument({ width: 100, height: 80 });
    expect(resizePageAnchorCommands(doc, 100, 80, "center")).toEqual([]);
    expect(resizePageRectCommands(doc, { x: 0, y: 0, width: 0, height: 80 })).toEqual([]);
    expect(resizePageRectCommands(doc, { x: 0, y: 0, width: -10, height: 80 })).toEqual([]);
    expect(resizePageRectCommands(doc, { x: Number.NaN, y: 0, width: 10, height: 10 })).toEqual([]);
  });

  it("computes contentBounds over visible artwork and fits the page to it (clamping flat shapes)", () => {
    const doc = createDocument({ width: 297, height: 210 });
    expect(contentBounds(doc)).toBeNull();
    expect(fitPageToContentCommands(doc)).toEqual([]);

    const a = createRect({ width: 40, height: 20, transform: { x: 30, y: 50, rotation: 0, scaleX: 1, scaleY: 1 } });
    const hidden = createRect({ width: 500, height: 500, visible: false, transform: { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 } });
    doc.layers[0]!.children.push(a, hidden);

    expect(contentBounds(doc)).toEqual({ x: 30, y: 50, width: 40, height: 20 });

    const fit = applyCommand(doc, { type: "batch", commands: fitPageToContentCommands(doc, { margin: 5 }) }).doc;
    expect(fit.page).toEqual({ width: 50, height: 30 });
    // Rect was at (30, 50) -> with 5 mm margin around it, origin moved to (25, 45) -> rect lands at (5, 5).
    expect(fit.layers[0]!.children[0]!.transform).toMatchObject({ x: 5, y: 5 });

    // Flat horizontal line (height 0) clamps page height to MIN_PAGE_MM and centers it.
    const flatDoc = createDocument({ width: 100, height: 100 });
    flatDoc.layers[0]!.children.push(
      createLine({ points: [{ x: 0, y: 0 }, { x: 40, y: 0 }], transform: { x: 10, y: 20, rotation: 0, scaleX: 1, scaleY: 1 } }),
    );
    const flatFit = applyCommand(flatDoc, { type: "batch", commands: fitPageToContentCommands(flatDoc) }).doc;
    expect(flatFit.page.width).toBeCloseTo(40, 6);
    expect(flatFit.page.height).toBeCloseTo(MIN_PAGE_MM, 6);
  });
});
