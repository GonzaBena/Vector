import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { applyCommand, createDocument, createRect, findNode, rgb, type SceneNode, type VectorDocument } from "@vector/core";
import { App } from "../src/App";
import type { DocStore } from "../src/doc/doc-store";
import { DocStoreContext } from "../src/doc/store-context";
import { Selection } from "../src/edit/selection";
import { createCommands, pickTarget } from "../src/tools/shape";
import { ColorPanel } from "../src/ui/ColorPanel";
import { PalettesPanel } from "../src/ui/PalettesPanel";
import { hslToRgb, rgbToHsl, SwatchesStore } from "../src/ui/swatches-store";
import { ViewContext, ViewState } from "../src/view/view-state";
import { FakeDocStore } from "./fake-doc-store";
import { idleApi } from "./fake-hub";

beforeEach(() => localStorage.clear());
afterEach(cleanup);

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k) => map.get(k) ?? null,
    key: (i) => [...map.keys()][i] ?? null,
    removeItem: (k) => void map.delete(k),
    setItem: (k, v) => void map.set(k, v),
  };
}

function docWith(nodes: SceneNode[]): VectorDocument {
  const doc = createDocument({ width: 200, height: 100 });
  doc.layers[0]!.children = nodes;
  return doc;
}

describe("Toolbar Fill/Stroke widget & Drawing Modes", () => {
  it("supports swap, default B&W reset, gradient, none, and draw modes on selected shapes", async () => {
    const r = createRect({
      width: 40,
      height: 20,
      style: { fill: rgb(255, 0, 0), stroke: { color: rgb(0, 0, 255), width: 2, cap: "butt", join: "miter", dash: [] } },
    });
    const store = new FakeDocStore(docWith([r]));
    render(<App store={store as never} api={idleApi} />);

    // Select the rect via Select All shortcut (Ctrl+A).
    fireEvent.keyDown(window, { key: "a", ctrlKey: true });

    // Swap fill & stroke.
    fireEvent.click(screen.getByRole("button", { name: "Intercambiar relleno y trazo" }));
    await waitFor(() => expect(findNode(store.doc, r.id)!.node.type === "rect" && (findNode(store.doc, r.id)!.node as typeof r).style.fill).toEqual(rgb(0, 0, 255)));
    expect((findNode(store.doc, r.id)!.node as typeof r).style.stroke?.color).toEqual(rgb(255, 0, 0));

    // Reset default B&W.
    fireEvent.click(screen.getByRole("button", { name: "Relleno y trazo por defecto" }));
    await waitFor(() => expect((findNode(store.doc, r.id)!.node as typeof r).style.fill).toEqual(rgb(255, 255, 255)));
    expect((findNode(store.doc, r.id)!.node as typeof r).style.stroke?.color).toEqual(rgb(0, 0, 0));

    // Gradient fill.
    fireEvent.click(screen.getByRole("button", { name: "Degradado" }));
    await waitFor(() => expect((findNode(store.doc, r.id)!.node as typeof r).style.fillGradient).toBeTruthy());

    // Clear fill (None).
    fireEvent.click(screen.getByRole("button", { name: "Sin relleno ni trazo" }));
    await waitFor(() => {
      const style = (findNode(store.doc, r.id)!.node as typeof r).style;
      expect(style.fill).toBeNull();
      expect(style.fillGradient ?? null).toBeNull();
    });

    // Draw inside becomes enabled when a single clippable shape is selected.
    const drawInside = screen.getByRole("button", { name: "Dibujar dentro" }) as HTMLButtonElement;
    expect(drawInside.disabled).toBe(false);
    fireEvent.click(drawInside);
    expect(drawInside.getAttribute("aria-pressed")).toBe("true");

    // Collapsing the toolbar to 1 column hides the paint-kind & draw-mode rows while keeping Fill/Stroke.
    const toolbar = screen.getByRole("navigation", { name: "Herramientas" });
    expect(toolbar.getAttribute("data-columns")).toBe("2");
    fireEvent.click(screen.getByRole("button", { name: "Colapsar herramientas a 1 columna" }));
    expect(toolbar.getAttribute("data-columns")).toBe("1");
    expect(screen.queryByRole("group", { name: "Tipo de pintura" })).toBeNull();
    expect(screen.queryByRole("group", { name: "Modo de dibujo" })).toBeNull();
    expect(screen.getByRole("group", { name: "Relleno y trazo" })).toBeTruthy();

    // Expanding back to 2 columns brings the rows back.
    fireEvent.click(screen.getByRole("button", { name: "Expandir herramientas a 2 columnas" }));
    expect(toolbar.getAttribute("data-columns")).toBe("2");
    expect(screen.getByRole("group", { name: "Tipo de pintura" })).toBeTruthy();
    expect(screen.getByRole("group", { name: "Modo de dibujo" })).toBeTruthy();
  });

  it("pickTarget + createCommands honors drawMode behind and inside (wrapping into a clipping group)", () => {
    const base = createRect({ id: "base", width: 50, height: 50 });
    const doc = docWith([base]);
    const selection = new Selection();
    selection.set([base.id]);

    // Behind: inserts at index 0 (before base).
    const behindTarget = pickTarget(doc, selection, "behind");
    const behindNode = createRect({ id: "behind" });
    const afterBehind = applyCommand(doc, { type: "batch", commands: createCommands(behindTarget, behindNode, doc) }).doc;
    expect(afterBehind.layers[0]!.children.map((c) => c.id)).toEqual(["behind", "base"]);

    // Inside: wraps base (mask) + new shape into a clipping group.
    const insideTarget = pickTarget(doc, selection, "inside");
    const innerNode = createRect({ id: "inner", width: 20, height: 20 });
    const afterInside = applyCommand(doc, { type: "batch", commands: createCommands(insideTarget, innerNode, doc) }).doc;
    expect(afterInside.layers[0]!.children).toHaveLength(1);
    const clipGroup = afterInside.layers[0]!.children[0]!;
    expect(clipGroup.type).toBe("group");
    if (clipGroup.type === "group") {
      expect(clipGroup.clip).toBe(true);
      expect(clipGroup.children.map((c) => c.id)).toEqual(["base", "inner"]);
    }

    // Drawing a second shape while innerNode is selected appends into the same clip group!
    selection.set(["inner"]);
    const secondTarget = pickTarget(afterInside, selection, "inside");
    const inner2 = createRect({ id: "inner2", width: 10, height: 10 });
    const afterSecond = applyCommand(afterInside, { type: "batch", commands: createCommands(secondTarget, inner2, afterInside) }).doc;
    const updatedClip = afterSecond.layers[0]!.children[0]!;
    if (updatedClip.type === "group") {
      expect(updatedClip.children.map((c) => c.id)).toEqual(["base", "inner", "inner2"]);
    }
  });
});

describe("ColorPanel & PalettesPanel", () => {
  it("converts RGB <-> HSL cleanly", () => {
    expect(rgbToHsl({ r: 255, g: 0, b: 0 })).toEqual({ h: 0, s: 100, l: 50 });
    expect(hslToRgb({ h: 120, s: 100, l: 50 })).toEqual({ r: 0, g: 255, b: 0 });
    expect(hslToRgb({ h: 240, s: 100, l: 50 })).toEqual({ r: 0, g: 0, b: 255 });
  });

  it("switches between circular, rectangular, and triangular pickers and edits HEX/RGB/HSL", async () => {
    const r = createRect({ width: 30, height: 30, style: { fill: rgb(255, 0, 0), stroke: null } });
    const store = new FakeDocStore(docWith([r]));
    const selection = new Selection();
    selection.set([r.id]);
    const view = new ViewState();
    render(
      <ViewContext.Provider value={view}>
        <DocStoreContext.Provider value={store as unknown as DocStore}>
          <ColorPanel selection={selection} />
        </DocStoreContext.Provider>
      </ViewContext.Provider>,
    );

    expect(screen.getByLabelText("Rueda de color")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Rectangular" }));
    expect(screen.getByLabelText("Selector rectangular")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Triangular" }));
    expect(screen.getByLabelText("Selector triangular")).toBeTruthy();

    // Edit HEX directly -> commits to selected shape.
    const hexInput = screen.getByLabelText("Color HEX") as HTMLInputElement;
    fireEvent.change(hexInput, { target: { value: "#00ff00" } });
    fireEvent.keyDown(hexInput, { key: "Enter" });
    await waitFor(() => expect((findNode(store.doc, r.id)!.node as typeof r).style.fill).toEqual(rgb(0, 255, 0)));

    // Switch to HSL tab and adjust Hue -> blue (240°).
    fireEvent.click(screen.getByRole("tab", { name: "HSL" }));
    const hNum = screen.getByLabelText("Valor H") as HTMLInputElement;
    fireEvent.change(hNum, { target: { value: "240" } });
    await waitFor(() => expect((findNode(store.doc, r.id)!.node as typeof r).style.fill).toEqual(rgb(0, 0, 255)));
  });

  it("PalettesPanel applies document/preset colors and saves/removes custom swatches", async () => {
    const r = createRect({ width: 30, height: 30, style: { fill: rgb(255, 0, 0), stroke: null } });
    const store = new FakeDocStore(docWith([r]));
    const selection = new Selection();
    selection.set([r.id]);
    const view = new ViewState();
    const swatches = new SwatchesStore(memoryStorage());

    render(
      <ViewContext.Provider value={view}>
        <DocStoreContext.Provider value={store as unknown as DocStore}>
          <PalettesPanel selection={selection} swatches={swatches} />
        </DocStoreContext.Provider>
      </ViewContext.Provider>,
    );

    // Save current document fill (#ff0000) into Mis muestras.
    fireEvent.click(screen.getByRole("button", { name: "+ Guardar" }));
    expect(swatches.getSnapshot()).toHaveLength(1);
    expect(swatches.getSnapshot()[0]!.hex).toBe("#ff0000");

    // Apply a preset color (#1e88e5) from Básicos.
    fireEvent.click(screen.getByRole("button", { name: "Color #1e88e5" }));
    await waitFor(() => expect((findNode(store.doc, r.id)!.node as typeof r).style.fill).toEqual(rgb(0x1e, 0x88, 0xe5)));

    // Apply to stroke with Shift+click.
    fireEvent.click(screen.getByRole("button", { name: "Color #000000" }), { shiftKey: true });
    await waitFor(() => expect((findNode(store.doc, r.id)!.node as typeof r).style.stroke?.color).toEqual(rgb(0, 0, 0)));

    // Remove custom swatch.
    act(() => {
      fireEvent.click(within(screen.getByRole("list", { name: "Mis muestras" })).getByRole("button", { name: "Quitar muestra #ff0000" }));
    });
    expect(swatches.getSnapshot()).toHaveLength(0);
  });
});
