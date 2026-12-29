import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  createDocument,
  createEllipse,
  createRect,
  findNode,
  isBlendGroup,
  rgb,
  type GroupNode,
  type PathNode,
  type Point,
  type VectorDocument,
} from "@vector/core";
import { ActionRegistry, type ActionContext } from "../src/actions/registry";
import { registerViewActions } from "../src/actions/view";
import type { DocStore } from "../src/doc/doc-store";
import { DocStoreContext } from "../src/doc/store-context";
import { Selection } from "../src/edit/selection";
import { Snapper } from "../src/edit/snapper";
import { blendTool } from "../src/tools/blend";
import { freeTransformTool } from "../src/tools/free-transform";
import { shapeBuilderTool } from "../src/tools/shape-builder";
import type { Overlay, ToolContext, ToolPointer } from "../src/tools/types";
import { ContextBar } from "../src/ui/ContextBar";
import { PropertiesPanel } from "../src/ui/PropertiesPanel";
import { Toolbar } from "../src/ui/Toolbar";
import { ViewContext, ViewState } from "../src/view/view-state";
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
    freeTransformMode: () => view.getSnapshot().freeTransformMode,
    blendOptions: () => view.getSnapshot().blendOptions,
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

describe("Plan 9 — Shape Builder tool (Shift+M)", () => {
  it("merges dragged regions and erases regions with Alt+click", async () => {
    const doc = createDocument();
    doc.layers[0]!.children.push(
      createRect({ id: "r1", transform: { x: 10, y: 10, rotation: 0, scaleX: 1, scaleY: 1 }, width: 30, height: 20 }),
      createRect({ id: "r2", transform: { x: 25, y: 10, rotation: 0, scaleX: 1, scaleY: 1 }, width: 30, height: 20 }),
    );
    const s = setup(doc);
    s.selection.set(["r1", "r2"]);
    const tool = shapeBuilderTool();

    // Drag from left wing (15, 20) into overlap (32, 20) to merge them
    tool.onPointerDown(s.at({ x: 15, y: 20 }), s.ctx);
    tool.onPointerMove(s.at({ x: 32, y: 20 }), s.ctx);
    tool.onPointerUp(s.at({ x: 32, y: 20 }), s.ctx);
    await tick();

    expect(s.fake.execs).toHaveLength(1);
    expect(s.fake.execs[0]!.label).toBe("Creador de formas");
    const docAfterMerge = s.store.getSnapshot().document!;
    expect(docAfterMerge.layers[0]!.children).toHaveLength(2);
    expect(s.selection.ids).toHaveLength(2);

    // Alt+click right wing (48, 20) to erase it
    tool.onPointerDown(s.at({ x: 48, y: 20 }, { alt: true }), s.ctx);
    tool.onPointerUp(s.at({ x: 48, y: 20 }, { alt: true }), s.ctx);
    await tick();

    expect(s.fake.execs).toHaveLength(2);
    const docAfterErase = s.store.getSnapshot().document!;
    expect(docAfterErase.layers[0]!.children).toHaveLength(1);
  });
});

describe("Plan 9 — Free Transform / Perspective tool (E)", () => {
  it("distorts a selected rectangle in perspective mode", async () => {
    const doc = createDocument();
    doc.layers[0]!.children.push(
      createRect({ id: "r1", transform: { x: 20, y: 20, rotation: 0, scaleX: 1, scaleY: 1 }, width: 40, height: 30 }),
    );
    const s = setup(doc);
    s.selection.set(["r1"]);
    s.view.setFreeTransformMode("perspective");

    const tool = freeTransformTool();
    // Grab top-left corner (20, 20) and drag inward +8 mm horizontally
    tool.onPointerDown(s.at({ x: 20, y: 20 }), s.ctx);
    tool.onPointerMove(s.at({ x: 28, y: 20 }), s.ctx);
    tool.onPointerUp(s.at({ x: 28, y: 20 }), s.ctx);
    await tick();

    expect(s.fake.execs).toHaveLength(1);
    expect(s.fake.execs[0]!.label).toBe("Perspectiva");
    const after = s.store.getSnapshot().document!;
    const distorted = after.layers[0]!.children[0] as PathNode;
    expect(distorted.type).toBe("path");
    expect(s.selection.ids).toEqual([distorted.id]);
  });
});

describe("Plan 9 — Blend tool (W)", () => {
  it("clicking shape A then shape B creates an editable live Blend group", async () => {
    const doc = createDocument();
    doc.layers[0]!.children.push(
      createRect({
        id: "a",
        transform: { x: 10, y: 10, rotation: 0, scaleX: 1, scaleY: 1 },
        width: 20,
        height: 20,
        style: { fill: rgb(255, 0, 0), stroke: null },
      }),
      createEllipse({
        id: "b",
        transform: { x: 80, y: 10, rotation: 0, scaleX: 1, scaleY: 1 },
        width: 20,
        height: 20,
        style: { fill: rgb(0, 0, 255), stroke: null },
      }),
    );
    const s = setup(doc);
    s.view.setBlendOptions({ mode: "steps", steps: 5 });

    const tool = blendTool();
    // Click body of A (center) then body of B (center)
    tool.onPointerDown(s.at({ x: 20, y: 20 }), s.ctx);
    expect(tool.overlay?.(s.ctx)?.blendHighlight?.firstOutline).toBeTruthy();

    tool.onPointerDown(s.at({ x: 90, y: 20 }), s.ctx);
    await tick();

    expect(s.fake.execs).toHaveLength(1);
    expect(s.fake.execs[0]!.label).toBe("Crear fusión");
    const after = s.store.getSnapshot().document!;
    const blendGroup = findNode(after, s.selection.ids[0]!)?.node as GroupNode;
    expect(isBlendGroup(blendGroup)).toBe(true);
    expect(blendGroup.children).toHaveLength(7); // a + 5 steps + b

    // PropertiesPanel shows Steps controls: Orientation, Direction, Easing, Appearance, Expand, Soltar
    const { rerender } = render(
      <DocStoreContext.Provider value={s.store}>
        <ViewContext.Provider value={s.view}>
          <PropertiesPanel selection={s.selection} />
        </ViewContext.Provider>
      </DocStoreContext.Provider>,
    );
    expect(screen.getByLabelText("Pasos de fusión")).toBeTruthy();
    expect(screen.getByLabelText("Alinear con la página")).toBeTruthy();
    expect(screen.getByLabelText("Invertir dirección")).toBeTruthy();
    expect(screen.getByLabelText("Tipo de easing")).toBeTruthy();
    expect(screen.getByLabelText("Desplazamiento de apariencia")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Expandir fusión" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Soltar" })).toBeTruthy();

    // Switching to "smooth" hides Easing and Appearance while keeping Orientation and Direction
    fireEvent.change(screen.getByLabelText("Modo de espaciado"), { target: { value: "smooth" } });
    await tick();
    rerender(
      <DocStoreContext.Provider value={s.store}>
        <ViewContext.Provider value={s.view}>
          <PropertiesPanel selection={s.selection} />
        </ViewContext.Provider>
      </DocStoreContext.Provider>,
    );
    expect(screen.getByLabelText("Alinear con la página")).toBeTruthy();
    expect(screen.getByLabelText("Invertir dirección")).toBeTruthy();
    expect(screen.queryByLabelText("Tipo de easing")).toBeNull();
    expect(screen.queryByLabelText("Desplazamiento de apariencia")).toBeNull();

    // Switching to "distance" shows Orientation, Direction, and Appearance (no Easing)
    fireEvent.change(screen.getByLabelText("Modo de espaciado"), { target: { value: "distance" } });
    await tick();
    rerender(
      <DocStoreContext.Provider value={s.store}>
        <ViewContext.Provider value={s.view}>
          <PropertiesPanel selection={s.selection} />
        </ViewContext.Provider>
      </DocStoreContext.Provider>,
    );
    expect(screen.getByLabelText("Distancia de fusión")).toBeTruthy();
    expect(screen.getByLabelText("Desplazamiento de apariencia")).toBeTruthy();
    expect(screen.queryByLabelText("Tipo de easing")).toBeNull();
  });

  it("clicking two specific vertices on shapes A and B records vertex fractions for rotated/twisted blend", async () => {
    const doc = createDocument();
    doc.layers[0]!.children.push(
      createRect({ id: "sq1", transform: { x: 10, y: 10, rotation: 0, scaleX: 1, scaleY: 1 }, width: 20, height: 20 }),
      createRect({ id: "sq2", transform: { x: 70, y: 10, rotation: 0, scaleX: 1, scaleY: 1 }, width: 20, height: 20 }),
    );
    const s = setup(doc);
    const tool = blendTool();

    // Click top-left vertex of sq1 (10, 10), then bottom-right vertex of sq2 (90, 30)
    tool.onPointerDown(s.at({ x: 10, y: 10 }), s.ctx);
    expect(tool.overlay?.(s.ctx)?.blendHighlight?.firstVertex).toBeTruthy();
    tool.onPointerDown(s.at({ x: 90, y: 30 }), s.ctx);
    await tick();

    const after = s.store.getSnapshot().document!;
    const blendGroup = findNode(after, s.selection.ids[0]!)?.node as GroupNode;
    expect(isBlendGroup(blendGroup)).toBe(true);
    expect(blendGroup.blend?.startFractionA).toBeDefined();
    expect(blendGroup.blend?.startFractionB).toBeDefined();
    expect(Math.abs(blendGroup.blend!.startFractionA! - blendGroup.blend!.startFractionB!)).toBeGreaterThan(0.2);
  });
});

describe("Plan 9 — Shortcuts, Toolbar, and ContextBar", () => {
  it("registers Shift+M, E, and W shortcuts and renders Toolbar buttons & ContextBar strips", () => {
    const s = setup();
    const reg = new ActionRegistry();
    registerViewActions(reg);
    const actx: ActionContext = { store: s.store, view: s.view, selection: s.selection };
    const state = () => ({ doc: s.store.getSnapshot(), view: s.view.getSnapshot(), selection: s.selection.ids });

    for (const [actionId, toolId] of [
      ["tool.shapeBuilder", "shapeBuilder"],
      ["tool.freeTransform", "freeTransform"],
      ["tool.blend", "blend"],
    ] as const) {
      const a = reg.get(actionId)!;
      expect(a).toBeDefined();
      expect(a.enabled(state())).toBe(true);
      a.run(actx);
      expect(s.view.getSnapshot().tool).toBe(toolId);
    }

    render(<Toolbar active="select" />);
    expect(screen.getByRole("button", { name: "Creador de formas (Shift+M)" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Transformación libre (E)" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Fusión (W)" })).toBeTruthy();

    const measureRef = { current: (n: { width: number; height: number }) => ({ x: 0, y: 0, width: n.width, height: n.height }) };
    s.view.setTool("freeTransform");
    const { rerender } = render(
      <DocStoreContext.Provider value={s.store}>
        <ViewContext.Provider value={s.view}>
          <ContextBar selection={s.selection} measure={measureRef} />
        </ViewContext.Provider>
      </DocStoreContext.Provider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Perspectiva" }));
    expect(s.view.getSnapshot().freeTransformMode).toBe("perspective");

    s.view.setTool("blend");
    rerender(
      <DocStoreContext.Provider value={s.store}>
        <ViewContext.Provider value={s.view}>
          <ContextBar selection={s.selection} measure={measureRef} />
        </ViewContext.Provider>
      </DocStoreContext.Provider>,
    );
    expect(screen.getByLabelText("Pasos de fusión")).toBeTruthy();
  });
});
