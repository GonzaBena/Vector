import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyCommand,
  createDocument,
  createRect,
  findNode,
  rgb,
  type GroupNode,
  type PathNode,
  type Point,
  type TextNode,
  type VectorDocument,
} from "@vector/core";
import { ActionRegistry, type ActionContext } from "../src/actions/registry";
import { registerViewActions } from "../src/actions/view";
import type { DocStore } from "../src/doc/doc-store";
import { DocStoreContext } from "../src/doc/store-context";
import { createDimensionGroup, readDimensionInfo, updateDimensionOffsetCommands, withSyncedDimensions } from "../src/edit/dimension";
import { Selection } from "../src/edit/selection";
import { Snapper } from "../src/edit/snapper";
import { brushTool, fitCubicPathPoints, simplifyPolyline } from "../src/tools/brush";
import { eraserTool } from "../src/tools/eraser";
import { boxIntersectsPolygon, hitNodesInLasso, lassoTool, pointInPolygon } from "../src/tools/lasso";
import { computeMeasurement, measureTool } from "../src/tools/measure";
import { selectTool } from "../src/tools/select";
import type { Overlay, ToolContext, ToolPointer } from "../src/tools/types";
import { ContextBar } from "../src/ui/ContextBar";
import { PropertiesPanel } from "../src/ui/PropertiesPanel";
import { Toolbar } from "../src/ui/Toolbar";
import { ViewContext, ViewState, type Measurement } from "../src/view/view-state";
import { FakeDocStore } from "./fake-doc-store";

afterEach(cleanup);

function setup(doc: VectorDocument = createDocument()) {
  const fake = new FakeDocStore(doc);
  const store = fake as unknown as DocStore;
  const view = new ViewState();
  const viewport = view.viewport;
  viewport.setSize(1000, 800);
  const selection = new Selection();
  const overlays: (Overlay | null)[] = [];
  const measureText = (n: { width: number; height: number }) => ({ x: 0, y: 0, width: n.width, height: n.height });
  const ctx: ToolContext = {
    store,
    viewport,
    selection,
    setOverlay: (o) => overlays.push(o),
    measureText,
    drawMode: () => view.getSnapshot().drawMode,
    activePaint: () => view.getSnapshot().activePaint,
    brushSize: () => view.getSnapshot().brushSize,
    brushSmooth: () => view.getSnapshot().brushSmooth,
    eraserSize: () => view.getSnapshot().eraserSize,
    measurement: () => view.getSnapshot().measurement,
    setMeasurement: (m: Measurement | null) => view.setMeasurement(m),
    snapper: (exclude) => new Snapper(store.getSnapshot().document!, exclude, viewport, view.getSnapshot(), measureText),
  };
  const at = (page: Point, mods: Partial<ToolPointer> = {}): ToolPointer => ({
    page,
    screen: viewport.toScreen(page),
    shift: false,
    alt: false,
    ctrl: false,
    button: 0,
    ...mods,
  });
  return { fake, store, view, viewport, selection, overlays, ctx, at };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("Plan 8 — Lasso tool (Q)", () => {
  it("pointInPolygon and boxIntersectsPolygon detect containment and intersections", () => {
    const square = [
      { x: 0, y: 0 },
      { x: 20, y: 0 },
      { x: 20, y: 20 },
      { x: 0, y: 20 },
    ];
    expect(pointInPolygon({ x: 10, y: 10 }, square)).toBe(true);
    expect(pointInPolygon({ x: 25, y: 10 }, square)).toBe(false);
    expect(boxIntersectsPolygon({ x: 15, y: 15, width: 10, height: 10 }, square)).toBe(true);
    expect(boxIntersectsPolygon({ x: 30, y: 30, width: 5, height: 5 }, square)).toBe(false);
  });

  it("selects touched nodes, adds with Shift, subtracts with Alt", () => {
    const doc = createDocument();
    doc.layers[0]!.children.push(
      createRect({ id: "a", transform: { x: 10, y: 10, rotation: 0, scaleX: 1, scaleY: 1 }, width: 10, height: 10 }),
      createRect({ id: "b", transform: { x: 50, y: 10, rotation: 0, scaleX: 1, scaleY: 1 }, width: 10, height: 10 }),
    );
    const s = setup(doc);
    const lasso = lassoTool();

    // Encircle rect "a"
    lasso.onPointerDown(s.at({ x: 5, y: 5 }), s.ctx);
    lasso.onPointerMove(s.at({ x: 25, y: 5 }), s.ctx);
    lasso.onPointerMove(s.at({ x: 25, y: 25 }), s.ctx);
    lasso.onPointerMove(s.at({ x: 5, y: 25 }), s.ctx);
    lasso.onPointerUp(s.at({ x: 5, y: 25 }), s.ctx);
    expect(s.selection.ids).toEqual(["a"]);

    // Shift+lasso around "b" adds it
    lasso.onPointerDown(s.at({ x: 45, y: 5 }, { shift: true }), s.ctx);
    lasso.onPointerMove(s.at({ x: 65, y: 5 }, { shift: true }), s.ctx);
    lasso.onPointerMove(s.at({ x: 65, y: 25 }, { shift: true }), s.ctx);
    lasso.onPointerMove(s.at({ x: 45, y: 25 }, { shift: true }), s.ctx);
    lasso.onPointerUp(s.at({ x: 45, y: 25 }, { shift: true }), s.ctx);
    expect(s.selection.ids).toEqual(["a", "b"]);

    // Alt+lasso around "a" removes it
    lasso.onPointerDown(s.at({ x: 5, y: 5 }, { alt: true }), s.ctx);
    lasso.onPointerMove(s.at({ x: 25, y: 5 }, { alt: true }), s.ctx);
    lasso.onPointerMove(s.at({ x: 25, y: 25 }, { alt: true }), s.ctx);
    lasso.onPointerMove(s.at({ x: 5, y: 25 }, { alt: true }), s.ctx);
    lasso.onPointerUp(s.at({ x: 5, y: 25 }, { alt: true }), s.ctx);
    expect(s.selection.ids).toEqual(["b"]);
  });

  it("hitNodesInLasso skips locked layers", () => {
    const doc = createDocument();
    doc.layers[0]!.locked = true;
    doc.layers[0]!.children.push(createRect({ id: "locked", width: 10, height: 10 }));
    const hits = hitNodesInLasso(
      doc,
      [
        { x: -5, y: -5 },
        { x: 20, y: -5 },
        { x: 20, y: 20 },
        { x: -5, y: 20 },
      ],
      (n) => ({ x: 0, y: 0, width: n.width, height: n.height }),
    );
    expect(hits).toEqual([]);
  });
});

describe("Plan 8 — Vector Brush tool (B)", () => {
  it("simplifyPolyline reduces collinear intermediate points", () => {
    const line = [
      { x: 0, y: 0 },
      { x: 5, y: 0.02 },
      { x: 10, y: -0.01 },
      { x: 20, y: 0 },
    ];
    expect(simplifyPolyline(line, 0.2)).toEqual([
      { x: 0, y: 0 },
      { x: 20, y: 0 },
    ]);
  });

  it("fitCubicPathPoints creates smooth handles on interior vertices", () => {
    const fitted = fitCubicPathPoints([
      { x: 0, y: 0 },
      { x: 10, y: 10 },
      { x: 20, y: 0 },
    ]);
    expect(fitted).toHaveLength(3);
    expect(fitted[1]!.kind).toBe("smooth");
    expect(fitted[1]!.in).not.toBeNull();
    expect(fitted[1]!.out).not.toBeNull();
  });

  it("dragging creates a round-capped PathNode using brushSize and activePaint", async () => {
    const s = setup();
    s.view.setBrushSize(3.5);
    s.view.setBrushSmooth(40);
    s.view.setActivePaint({
      fill: null,
      stroke: { color: rgb(20, 100, 220), width: 1, cap: "butt", join: "miter", dash: [] },
    });

    const brush = brushTool();
    brush.onPointerDown(s.at({ x: 10, y: 10 }), s.ctx);
    brush.onPointerMove(s.at({ x: 25, y: 18 }), s.ctx);
    brush.onPointerMove(s.at({ x: 40, y: 12 }), s.ctx);
    brush.onPointerUp(s.at({ x: 40, y: 12 }), s.ctx);
    await tick();

    expect(s.fake.execs).toHaveLength(1);
    expect(s.fake.execs[0]!.label).toBe("Pincel");
    const doc = s.store.getSnapshot().document!;
    const created = doc.layers[0]!.children[0] as PathNode;
    expect(created.type).toBe("path");
    expect(created.style.fill).toBeNull();
    expect(created.style.stroke?.width).toBe(3.5);
    expect(created.style.stroke?.cap).toBe("round");
    expect(created.style.stroke?.join).toBe("round");
    expect(created.style.stroke?.color).toEqual(rgb(20, 100, 220));
    expect(s.selection.ids).toEqual([created.id]);
  });
});

describe("Plan 8 — Vector Eraser tool (Shift+E)", () => {
  it("slices a selected rectangle into two pieces and selects the resulting paths", async () => {
    const doc = createDocument();
    doc.layers[0]!.children.push(
      createRect({
        id: "r1",
        transform: { x: 10, y: 10, rotation: 0, scaleX: 1, scaleY: 1 },
        width: 40,
        height: 20,
      }),
    );
    const s = setup(doc);
    s.selection.set(["r1"]);
    s.view.setEraserSize(4);

    const eraser = eraserTool();
    eraser.onPointerDown(s.at({ x: 30, y: 0 }), s.ctx);
    eraser.onPointerMove(s.at({ x: 30, y: 40 }), s.ctx);
    eraser.onPointerUp(s.at({ x: 30, y: 40 }), s.ctx);
    await tick();

    expect(s.fake.execs).toHaveLength(1);
    expect(s.fake.execs[0]!.label).toBe("Borrar");
    const after = s.store.getSnapshot().document!;
    expect(findNode(after, "r1")).toBeNull();
    expect(after.layers[0]!.children).toHaveLength(2);
    expect(s.selection.ids).toHaveLength(2);
  });
});

describe("Plan 8 — Measure tool (K)", () => {
  it("computes distance, ΔX, ΔY, and angle accurately", () => {
    const m = computeMeasurement({ x: 10, y: 20 }, { x: 40, y: 60 });
    expect(m.dxMm).toBe(30);
    expect(m.dyMm).toBe(40);
    expect(m.distMm).toBeCloseTo(50, 6);
    expect(m.angleDeg).toBeCloseTo(-53.13, 1);
  });

  it("constrains to 45° with Shift and clears with Escape", () => {
    const s = setup();
    s.view.toggleSnap(); // disable snapping so coordinates are exact
    const measure = measureTool();

    measure.onPointerDown(s.at({ x: 10, y: 10 }), s.ctx);
    measure.onPointerMove(s.at({ x: 30, y: 12 }, { shift: true }), s.ctx);
    measure.onPointerUp(s.at({ x: 30, y: 12 }, { shift: true }), s.ctx);

    const reading = s.view.getSnapshot().measurement;
    expect(reading).not.toBeNull();
    expect(reading!.dxMm).toBeCloseTo(20, 4);
    expect(reading!.dyMm).toBeCloseTo(0, 4);
    expect(reading!.distMm).toBeCloseTo(20, 4);

    const handled = measure.onKey?.(new KeyboardEvent("keydown", { key: "Escape" }), s.ctx);
    expect(handled).toBe(true);
    expect(s.view.getSnapshot().measurement).toBeNull();
  });

  it("shows live vertex/anchor snap markers on hover before the first click", () => {
    const doc = createDocument();
    doc.layers[0]!.children.push(
      createRect({
        id: "r1",
        transform: { x: 20, y: 20, rotation: 0, scaleX: 1, scaleY: 1 },
        width: 40,
        height: 30,
      }),
    );
    const s = setup(doc);
    const measure = measureTool();

    // Hover near top-left corner (20, 20)
    measure.onHover?.(s.at({ x: 20.5, y: 20.5 }), s.ctx);
    const hoverOverlay = s.overlays.at(-1);
    expect(hoverOverlay?.snapVisuals?.markers.length).toBeGreaterThan(0);
    expect(hoverOverlay?.snapVisuals?.markers[0]!.x).toBeCloseTo(20, 4);
    expect(hoverOverlay?.snapVisuals?.markers[0]!.y).toBeCloseTo(20, 4);
    expect(hoverOverlay?.snapVisuals?.markers[0]!.kind).toBe("vertex");

    // Hover far from any target clears snap visuals
    measure.onHover?.(s.at({ x: 130, y: 180 }), s.ctx);
    expect(s.overlays.at(-1)).toBeNull();
  });

  it("creates an editable vector dimension (cota) and lets you lengthen/shorten its offset", async () => {
    const s = setup();
    s.view.toggleSnap(); // exact coordinates
    const measure = measureTool("dimension");

    // 1. Drag from (20, 40) to (80, 40) -> 60 mm horizontal dimension
    measure.onPointerDown(s.at({ x: 20, y: 40 }), s.ctx);
    measure.onPointerMove(s.at({ x: 80, y: 40 }), s.ctx);
    measure.onPointerUp(s.at({ x: 80, y: 40 }), s.ctx);

    // 2. Move perpendicular upward by 15 mm (y = 25 -> offsetMm = -15) and click to commit
    measure.onHover?.(s.at({ x: 50, y: 25 }), s.ctx);
    expect(s.overlays.at(-1)?.dimensionPreview?.offsetMm).toBeCloseTo(-15, 2);

    measure.onPointerDown(s.at({ x: 50, y: 25 }), s.ctx);
    measure.onPointerUp(s.at({ x: 50, y: 25 }), s.ctx);
    await tick();

    expect(s.fake.execs).toHaveLength(1);
    expect(s.fake.execs[0]!.label).toBe("Crear cota");
    const doc1 = s.store.getSnapshot().document!;
    const group = doc1.layers[0]!.children[0] as GroupNode;
    expect(group.type).toBe("group");
    expect(group.name).toBe("Cota 1");
    expect(s.selection.ids).toEqual([group.id]);

    const info1 = readDimensionInfo(doc1, group.id)!;
    expect(info1).not.toBeNull();
    expect(info1.lengthMm).toBeCloseTo(60, 4);
    expect(info1.offsetMm).toBeCloseTo(-15, 2);
    expect(info1.handleWorld.x).toBeCloseTo(50, 2);
    expect(info1.handleWorld.y).toBeCloseTo(25, 2);

    // 3. Drag the canvas handle down to y = 62 (offsetMm = +22) to lengthen/flip the cota
    measure.onPointerDown(s.at({ x: 50, y: 25 }), s.ctx);
    measure.onPointerMove(s.at({ x: 50, y: 62 }), s.ctx);
    measure.onPointerUp(s.at({ x: 50, y: 62 }), s.ctx);
    await tick();

    expect(s.fake.execs).toHaveLength(2);
    expect(s.fake.execs[1]!.label).toBe("Ajustar cota");
    const doc2 = s.store.getSnapshot().document!;
    const info2 = readDimensionInfo(doc2, group.id)!;
    expect(info2.offsetMm).toBeCloseTo(22, 2);
    expect(info2.handleWorld.y).toBeCloseTo(62, 2);
  });

  it("flips dimension text 180° when drawn right-to-left so it never reads upside down", () => {
    const doc = createDocument();
    const g = createDimensionGroup({ x: 80, y: 40 }, { x: 20, y: 40 }, -12, doc);
    doc.layers[0]!.children.push(g);
    const text = g.children.find((c): c is TextNode => c.type === "text")!;
    expect(text.transform.rotation).toBe(180);

    // Updating offset preserves child IDs and updates extension lines cleanly
    const cmds = updateDimensionOffsetCommands(doc, g.id, -28);
    expect(cmds).toHaveLength(5);
    let next = doc;
    for (const c of cmds) next = applyCommand(next, c).doc;
    const info = readDimensionInfo(next, g.id)!;
    expect(info.offsetMm).toBeCloseTo(-28, 2);
  });

  it("associative cota automatically updates length, text, and position when its anchored shape is resized or moved", () => {
    const doc = createDocument();
    doc.layers[0]!.children.push(
      createRect({
        id: "box1",
        transform: { x: 20, y: 30, rotation: 0, scaleX: 1, scaleY: 1 },
        width: 50,
        height: 25,
      }),
    );

    // Create cota anchored to top-left (20, 30) and top-right (70, 30) of box1
    const cota = createDimensionGroup({ x: 20, y: 30 }, { x: 70, y: 30 }, -10, doc);
    doc.layers[0]!.children.push(cota);
    expect(cota.dimension?.anchorA?.nodeId).toBe("box1");
    expect(cota.dimension?.anchorB?.nodeId).toBe("box1");

    // Resize box1 width from 50 -> 85 and move it by (+10, +5)
    const resizeAndMove = withSyncedDimensions(doc, [
      {
        type: "updateNode",
        id: "box1",
        patch: { width: 85, transform: { x: 30, y: 35, rotation: 0, scaleX: 1, scaleY: 1 } },
      },
    ]);
    let after = doc;
    for (const c of resizeAndMove) after = applyCommand(after, c).doc;

    const info = readDimensionInfo(after, cota.id)!;
    expect(info.lengthMm).toBeCloseTo(85, 3);
    expect(info.fromWorld.x).toBeCloseTo(30, 3);
    expect(info.fromWorld.y).toBeCloseTo(35, 3);
    expect(info.toWorld.x).toBeCloseTo(115, 3);
    expect(info.offsetMm).toBeCloseTo(-10, 3);
    const updatedGroup = findNode(after, cota.id)!.node as GroupNode;
    expect(updatedGroup.name).toBe("Cota 1");
    const updatedText = updatedGroup.children.find((c): c is TextNode => c.type === "text")!;
    expect(updatedText.content).toBe("85 mm");

    // A second dimension created in the same document gets numbered "Cota 2"
    const cota2 = createDimensionGroup({ x: 30, y: 35 }, { x: 30, y: 60 }, -10, after);
    expect(cota2.name).toBe("Cota 2");
  });

  it("associative cota between two separate shapes updates when one of them moves", () => {
    const doc = createDocument();
    doc.layers[0]!.children.push(
      createRect({ id: "left", transform: { x: 10, y: 20, rotation: 0, scaleX: 1, scaleY: 1 }, width: 20, height: 20 }),
      createRect({ id: "right", transform: { x: 60, y: 20, rotation: 0, scaleX: 1, scaleY: 1 }, width: 20, height: 20 }),
    );
    // Measure gap between right edge of "left" (30, 20) and left edge of "right" (60, 20) -> 30 mm
    const cota = createDimensionGroup({ x: 30, y: 20 }, { x: 60, y: 20 }, -8, doc);
    doc.layers[0]!.children.push(cota);
    expect(cota.dimension?.anchorA?.nodeId).toBe("left");
    expect(cota.dimension?.anchorB?.nodeId).toBe("right");

    // Move "right" 25 mm further to the right -> gap becomes 55 mm
    const cmds = withSyncedDimensions(doc, [
      { type: "updateNode", id: "right", patch: { transform: { x: 85, y: 20, rotation: 0, scaleX: 1, scaleY: 1 } } },
    ]);
    let after = doc;
    for (const c of cmds) after = applyCommand(after, c).doc;
    const info = readDimensionInfo(after, cota.id)!;
    expect(info.lengthMm).toBeCloseTo(55, 3);
    const updatedText = (findNode(after, cota.id)!.node as GroupNode).children.find((c): c is TextNode => c.type === "text")!;
    expect(updatedText.content).toBe("55 mm");
  });

  it("selectTool locks dimension move/scale/rotate and only lets you extend/shorten by dragging its number", async () => {
    const doc = createDocument();
    doc.layers[0]!.children.push(
      createRect({ id: "r1", transform: { x: 20, y: 40, rotation: 0, scaleX: 1, scaleY: 1 }, width: 60, height: 20 }),
    );
    const cota = createDimensionGroup({ x: 20, y: 40 }, { x: 80, y: 40 }, -12, doc);
    doc.layers[0]!.children.push(cota);

    const s = setup(doc);
    const select = selectTool();
    const beforeInfo = readDimensionInfo(doc, cota.id)!;

    // 1. Clicking and dragging an extension line (at x=20, y=32) selects the cota but does NOT move it
    select.onPointerDown(s.at({ x: 20, y: 32 }), s.ctx);
    select.onPointerMove(s.at({ x: 50, y: 50 }), s.ctx);
    select.onPointerUp(s.at({ x: 50, y: 50 }), s.ctx);
    await tick();
    expect(s.selection.ids).toEqual([cota.id]);
    expect(s.fake.execs).toHaveLength(0);

    // 2. Double-clicking does NOT enter the cota group
    select.onPointerDown(s.at({ x: 20, y: 32 }, { detail: 2 }), s.ctx);
    select.onPointerUp(s.at({ x: 20, y: 32 }, { detail: 2 }), s.ctx);
    expect(s.selection.scope).toBeNull();

    // 3. Dragging the number upward by 18 mm only extends the lateral lines (offsetMm: -12 -> -30), group transform unchanged
    const num = beforeInfo.textCenterWorld;
    select.onPointerDown(s.at(num), s.ctx);
    select.onPointerMove(s.at({ x: num.x + 25, y: num.y - 18 }), s.ctx);
    select.onPointerUp(s.at({ x: num.x + 25, y: num.y - 18 }), s.ctx);
    await tick();

    expect(s.fake.execs).toHaveLength(1);
    expect(s.fake.execs[0]!.label).toBe("Ajustar cota");
    const afterDoc = s.store.getSnapshot().document!;
    const afterInfo = readDimensionInfo(afterDoc, cota.id)!;
    expect(afterInfo.offsetMm).toBeCloseTo(-30, 1);
    expect(afterInfo.fromWorld.x).toBeCloseTo(20, 4);
    expect(afterInfo.fromWorld.y).toBeCloseTo(40, 4);
    expect(afterInfo.toWorld.x).toBeCloseTo(80, 4);
    expect(afterInfo.lengthMm).toBeCloseTo(60, 4);
  });
});

describe("Plan 8 — Shortcuts, Toolbar, and ContextBar", () => {
  it("registers Q, B, Shift+E, K and [ / ] size shortcuts", () => {
    const s = setup();
    const reg = new ActionRegistry();
    registerViewActions(reg);
    const actx: ActionContext = { store: s.store, view: s.view, selection: s.selection };
    const state = () => ({ doc: s.store.getSnapshot(), view: s.view.getSnapshot(), selection: s.selection.ids });

    const run = (id: string) => {
      const a = reg.get(id);
      expect(a).toBeDefined();
      expect(a!.enabled(state())).toBe(true);
      a!.run(actx);
    };

    run("tool.lasso");
    expect(s.view.getSnapshot().tool).toBe("lasso");

    run("tool.brush");
    expect(s.view.getSnapshot().tool).toBe("brush");
    const beforeBrush = s.view.getSnapshot().brushSize;
    run("tool.sizeUp");
    expect(s.view.getSnapshot().brushSize).toBeGreaterThan(beforeBrush);
    run("tool.sizeDown");
    expect(s.view.getSnapshot().brushSize).toBe(beforeBrush);

    run("tool.eraser");
    expect(s.view.getSnapshot().tool).toBe("eraser");
    const beforeEraser = s.view.getSnapshot().eraserSize;
    run("tool.sizeUp");
    expect(s.view.getSnapshot().eraserSize).toBeGreaterThan(beforeEraser);

    run("tool.measure");
    expect(s.view.getSnapshot().tool).toBe("measure");

    run("tool.dimension");
    expect(s.view.getSnapshot().tool).toBe("dimension");
  });

  it("Toolbar groups Medidas and Cota in an Illustrator-style hold/right-click flyout", () => {
    const chosen: string[] = [];
    render(<Toolbar active="select" onSelect={(id) => chosen.push(id)} />);
    expect(screen.getByRole("button", { name: "Lazo (Q)" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Pincel (B)" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Goma (Shift+E)" })).toBeTruthy();

    const measureBtn = screen.getByRole("button", { name: "Medidas (K)" });
    expect(measureBtn).toBeTruthy();

    // Right-click opens stacked subtools flyout showing Medidas and Cota
    fireEvent.contextMenu(measureBtn);
    const cotaItem = screen.getByRole("menuitemradio", { name: /Cota/ });
    expect(cotaItem).toBeTruthy();
    fireEvent.click(cotaItem);
    expect(chosen).toEqual(["dimension"]);
    // Button face switches to the chosen subtool
    expect(screen.getByRole("button", { name: "Cota (Shift+K)" })).toBeTruthy();
  });

  it("ContextBar shows brush, eraser, and measure controls per active tool", () => {
    const s = setup();
    const measureRef = { current: (n: { width: number; height: number }) => ({ x: 0, y: 0, width: n.width, height: n.height }) };

    s.view.setTool("brush");
    const { rerender } = render(
      <DocStoreContext.Provider value={s.store}>
        <ViewContext.Provider value={s.view}>
          <ContextBar selection={s.selection} measure={measureRef} />
        </ViewContext.Provider>
      </DocStoreContext.Provider>,
    );
    expect(screen.getByLabelText("Grosor de pincel")).toBeTruthy();
    expect(screen.getByLabelText("Suavizado de pincel")).toBeTruthy();

    s.view.setTool("eraser");
    rerender(
      <DocStoreContext.Provider value={s.store}>
        <ViewContext.Provider value={s.view}>
          <ContextBar selection={s.selection} measure={measureRef} />
        </ViewContext.Provider>
      </DocStoreContext.Provider>,
    );
    expect(screen.getByLabelText("Tamaño de goma")).toBeTruthy();

    s.view.setTool("measure");
    s.view.setMeasurement(computeMeasurement({ x: 0, y: 0 }, { x: 30, y: 40 }));
    rerender(
      <DocStoreContext.Provider value={s.store}>
        <ViewContext.Provider value={s.view}>
          <ContextBar selection={s.selection} measure={measureRef} />
        </ViewContext.Provider>
      </DocStoreContext.Provider>,
    );
    expect(screen.getByText(/50 mm/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Limpiar" }));
    expect(s.view.getSnapshot().measurement).toBeNull();
  });

  it("PropertiesPanel for a selected cota only shows Separación (no width/height/transform fields)", () => {
    const doc = createDocument();
    const cota = createDimensionGroup({ x: 10, y: 20 }, { x: 70, y: 20 }, -15, doc);
    doc.layers[0]!.children.push(cota);
    const s = setup(doc);
    s.selection.set([cota.id]);

    render(
      <DocStoreContext.Provider value={s.store}>
        <ViewContext.Provider value={s.view}>
          <PropertiesPanel selection={s.selection} />
        </ViewContext.Provider>
      </DocStoreContext.Provider>,
    );

    expect(screen.getByLabelText("Separación de cota")).toBeTruthy();
    expect(screen.queryByLabelText("Ancho")).toBeNull();
    expect(screen.queryByLabelText("Alto")).toBeNull();
    expect(screen.queryByLabelText("X")).toBeNull();
    expect(screen.queryByLabelText("Y")).toBeNull();
  });
});
