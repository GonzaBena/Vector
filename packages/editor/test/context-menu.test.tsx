import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { createDocument, createGroup, createImage, createRect } from "@vector/core";
import { App } from "../src/App";
import { ContextMenu } from "../src/ui/ContextMenu";
import { ViewState } from "../src/view/view-state";
import { FakeDocStore } from "./fake-doc-store";
import { idleApi } from "./fake-hub";

afterEach(cleanup);

function renderAppWithRect() {
  const doc = createDocument({ name: "Caja", width: 200, height: 150, colorMode: "rgb" });
  const r = createRect({
    id: "r1",
    name: "Fondo",
    width: 60,
    height: 40,
    transform: { x: 20, y: 20, rotation: 0, scaleX: 1, scaleY: 1 },
  });
  doc.layers[0]!.children.push(r);
  const store = new FakeDocStore(doc);
  render(<App store={store as never} api={idleApi} />);
  const canvas = screen.getByRole("img", { name: "Lienzo" }) as HTMLCanvasElement;
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON: () => {} });
  return { store, doc, r, canvas };
}

describe("ContextMenu and keyboard panning (Plan 3c Task 6)", () => {
  it("ContextMenu renders items, opens submenus, and closes on Escape", () => {
    let ran = "";
    let closed = false;
    render(
      <ContextMenu
        x={40}
        y={50}
        onClose={() => {
          closed = true;
        }}
        items={[
          { id: "a", label: "Copiar", shortcut: "Ctrl+C", run: () => (ran = "copy") },
          { kind: "separator" },
          { id: "ord", label: "Ordenar", submenu: [{ id: "front", label: "Al frente", run: () => (ran = "front") }] },
        ]}
      />,
    );
    const menu = screen.getByRole("menu");
    const ord = within(menu).getByRole("menuitem", { name: /Ordenar/ });
    fireEvent.pointerEnter(ord);
    const front = screen.getByRole("menuitem", { name: "Al frente" });
    fireEvent.click(front);
    expect(ran).toBe("front");
    expect(closed).toBe(true);
  });

  it("right-click on an unselected rect on canvas selects it and runs Duplicar", async () => {
    const { store, canvas } = renderAppWithRect();
    // Wait for viewport fit or click directly inside the rect at default pan (0,0), zoom 1:
    // r1 is at (20..80, 20..60) mm -> at 96/25.4 px/mm ≈ (75..302, 75..226) px.
    fireEvent.contextMenu(canvas, { clientX: 150, clientY: 150 });
    const menu = screen.getByRole("menu", { name: "Menú contextual" });
    fireEvent.click(within(menu).getByRole("menuitem", { name: /Duplicar/ }));
    await waitFor(() => expect(store.execs.some((e) => e.label === "Duplicar")).toBe(true));
  });

  it("right-click on an image inside a group in Nodes tool picks the image instead of the group", () => {
    const doc = createDocument({ name: "Img", width: 200, height: 150, colorMode: "rgb" });
    const img = createImage("a1", {
      id: "img1",
      name: "Foto",
      width: 60,
      height: 40,
      transform: { x: 20, y: 20, rotation: 0, scaleX: 1, scaleY: 1 },
    });
    doc.layers[0]!.children.push(createGroup([img], { id: "g1", name: "Grupo" }));
    const store = new FakeDocStore(doc);
    render(<App store={store as never} api={idleApi} />);
    const canvas = screen.getByRole("img", { name: "Lienzo" }) as HTMLCanvasElement;
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON: () => {} });

    // Switch to Nodos tool
    fireEvent.click(screen.getByRole("button", { name: "Nodos (A)" }));
    fireEvent.contextMenu(canvas, { clientX: 150, clientY: 150 });
    const menu = screen.getByRole("menu", { name: "Menú contextual" });
    const trace = within(menu).getByRole("menuitem", { name: /Calco de imagen/ }) as HTMLButtonElement;
    const ungroup = within(menu).getByRole("menuitem", { name: /Desagrupar/ }) as HTMLButtonElement;
    expect(trace.disabled).toBe(false);
    expect(ungroup.disabled).toBe(true);
  });

  it("right-click on empty canvas opens view/paste menu and Escape closes it", () => {
    const { canvas } = renderAppWithRect();
    fireEvent.contextMenu(canvas, { clientX: 780, clientY: 580 });
    const menu = screen.getByRole("menu", { name: "Menú contextual" });
    expect(within(menu).getByRole("menuitem", { name: /Seleccionar todo/ })).toBeTruthy();
    expect(within(menu).getByRole("menuitem", { name: /Cuadrícula/ })).toBeTruthy();
    expect(within(menu).getByRole("menuitem", { name: /Reglas/ })).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu", { name: "Menú contextual" })).toBeNull();
  });

  it("right-click on a layer and on an object in LayersPanel runs actions", async () => {
    const { store } = renderAppWithRect();
    const layerRow = screen.getByText("Capa 1").closest("li")!;
    fireEvent.contextMenu(layerRow, { clientX: 100, clientY: 100 });
    const layerMenu = screen.getByRole("menu", { name: "Menú contextual" });
    expect(within(layerMenu).getByRole("menuitem", { name: "Nueva capa" })).toBeTruthy();
    fireEvent.click(within(layerMenu).getByRole("menuitem", { name: "Ocultar" }));
    await waitFor(() => expect(store.execs.some((e) => e.label === "Visibilidad")).toBe(true));

    const objRow = screen.getByText("Fondo").closest("li")!;
    fireEvent.contextMenu(objRow, { clientX: 100, clientY: 140 });
    const objMenu = screen.getByRole("menu", { name: "Menú contextual" });
    fireEvent.click(within(objMenu).getByRole("menuitem", { name: /Duplicar/ }));
    await waitFor(() => expect(store.execs.some((e) => e.label === "Duplicar")).toBe(true));

    // Renombrar opens the inline field
    fireEvent.contextMenu(objRow, { clientX: 100, clientY: 140 });
    fireEvent.click(within(screen.getByRole("menu", { name: "Menú contextual" })).getByRole("menuitem", { name: "Renombrar" }));
    expect(screen.getByRole("textbox", { name: "Nombre" })).toBeTruthy();
  });

  it("PageDown, Shift+PageDown, Alt+ArrowRight and arrows without selection pan the viewport", async () => {
    const { registerViewActions } = await import("../src/actions/view");
    const { registerEditActions } = await import("../src/actions/edit");
    const { ActionRegistry } = await import("../src/actions/registry");
    const { Selection } = await import("../src/edit/selection");

    const r = new ActionRegistry();
    registerViewActions(r);
    registerEditActions(r);
    const doc = createDocument({ name: "P", width: 100, height: 100, colorMode: "rgb" });
    const rect = createRect();
    doc.layers[0]!.children.push(rect);
    const store = new FakeDocStore(doc);
    const view = new ViewState();
    const selection = new Selection();
    const ctx = { store: store as never, view, selection };
    const state = () => ({ doc: store.getSnapshot(), view: view.getSnapshot(), selection: selection.ids });

    const fire = (init: KeyboardEventInit) => {
      const ev = new KeyboardEvent("keydown", init);
      const a = r.byShortcut(ev);
      expect(a, JSON.stringify(init)).toBeDefined();
      expect(a!.enabled(state())).toBe(true);
      return a!.run(ctx);
    };

    const y0 = view.viewport.panY;
    const x0 = view.viewport.panX;
    await fire({ key: "PageDown" });
    expect(view.viewport.panY).toBe(y0 - 120);
    await fire({ key: "PageDown", shiftKey: true });
    expect(view.viewport.panX).toBe(x0 - 120);
    await fire({ key: "ArrowRight", altKey: true });
    expect(view.viewport.panX).toBe(x0 - 160);
    // Bare ArrowRight with no selection pans the viewport instead of nudging
    await fire({ key: "ArrowRight" });
    expect(view.viewport.panX).toBe(x0 - 200);
    expect(store.execs).toHaveLength(0);
    // With a selection, bare ArrowRight nudges the object instead of panning
    selection.set([rect.id]);
    const xBefore = view.viewport.panX;
    await fire({ key: "ArrowRight" });
    expect(view.viewport.panX).toBe(xBefore);
    expect(store.execs).toHaveLength(1);
  });
});
