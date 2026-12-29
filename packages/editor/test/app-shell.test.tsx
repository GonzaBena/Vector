import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { createRect } from "@vector/core";
import { App } from "../src/App";
import { fakeStore, idleApi } from "./fake-hub";

afterEach(cleanup);

const renderApp = () => render(<App store={fakeStore().store} api={idleApi} />);
async function openApp() {
  const { store, hub } = fakeStore();
  const view = render(<App store={store} api={idleApi} />);
  await act(async () => {
    await store.open(hub.path);
  });
  return { store, hub, view };
}

describe("App shell", () => {
  it("opens no WebSocket: the connection is built outside App (main.tsx)", () => {
    const opened = vi.fn();
    vi.stubGlobal(
      "WebSocket",
      class {
        constructor(url: string) {
          opened(url);
        }
      },
    );
    try {
      renderApp();
      expect(screen.getByRole("main")).toBeTruthy();
    } finally {
      vi.unstubAllGlobals();
    }
    expect(opened).not.toHaveBeenCalled();
  });

  it("shows the eight menus", () => {
    renderApp();
    const nav = screen.getByRole("navigation", { name: "Menú principal" });
    const names = within(nav).getAllByRole("button").map((b) => b.textContent);
    expect(names).toEqual(["Archivo", "Editar", "Ver", "Objeto", "Imagen", "Efectos", "Ventana", "Configuración", "Ayuda"]);
  });

  it("without a document hides toolbar, context bar, side panel, undo/redo and zoom, keeping menu bar and welcome hub", () => {
    renderApp();
    expect(screen.getByRole("navigation", { name: "Menú principal" })).toBeTruthy();
    expect(screen.getByRole("main")).toBeTruthy();
    expect(screen.getByRole("contentinfo")).toBeTruthy();
    expect(screen.getByText("Abrí o creá un documento")).toBeTruthy();
    expect(screen.getByText("Todavía no abriste documentos recientes")).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: "Herramientas" })).toBeNull();
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(document.querySelector(".contextbar")).toBeNull();
    expect(screen.queryByRole("button", { name: "Deshacer" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Rehacer" })).toBeNull();
    expect(document.querySelector(".zoom-ctl")).toBeNull();
  });

  it("shows the tools with their letter when a document is open", async () => {
    await openApp();
    const tools = screen.getByRole("navigation", { name: "Herramientas" });
    const expected: [string, string][] = [
      ["Seleccionar (V)", "V"],
      ["Nodos (A)", "A"],
      ["Rectángulo (M)", "M"],
      ["Elipse (L)", "L"],
      ["Línea (\\)", "\\"],
      ["Pluma (P)", "P"],
      ["Texto (T)", "T"],
      ["Mano (H o espacio)", "H"],
      ["Zoom (Z)", "Z"],
    ];
    for (const [name, letter] of expected) {
      const button = within(tools).getByRole("button", { name });
      expect(button.querySelector("small")?.textContent).toBe(letter);
    }
    expect(within(tools).getByRole("button", { name: "Seleccionar (V)" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("shows the Propiedades, Variables and Capas sections; Variables starts folded and unfolds", async () => {
    await openApp();
    const props = screen.getByRole("button", { name: "Propiedades" });
    const vars = screen.getByRole("button", { name: "Variables" });
    expect(props.getAttribute("aria-expanded")).toBe("true");
    expect(vars.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(vars);
    expect(vars.getAttribute("aria-expanded")).toBe("true");
    expect(props.getAttribute("aria-expanded")).toBe("true");
  });

  it("lays out the design regions when a document is open and omits the file path from the top navbar", async () => {
    const { hub } = await openApp();
    expect(screen.getByRole("main")).toBeTruthy();
    expect(screen.getByRole("complementary")).toBeTruthy();
    expect(screen.getByRole("contentinfo")).toBeTruthy();
    expect(screen.getByText("Capas")).toBeTruthy();

    const header = screen.getByRole("banner");
    expect(header.querySelector(".doc-dir")).toBeNull();
    const docTitle = header.querySelector(".doc-title") as HTMLElement;
    expect(docTitle.textContent).toContain("caja.vct");
    expect(docTitle.textContent).not.toContain("/home/");
    expect(docTitle.getAttribute("title")).toBe(hub.path);
  });

  it("a menu lists its actions with shortcuts; Configuración actions are enabled without 3c tags", () => {
    renderApp();
    fireEvent.click(screen.getByRole("button", { name: "Archivo" }));
    const menu = screen.getByRole("menu", { name: "Archivo" });
    const items = within(menu).getAllByRole("menuitem");
    expect(items[0]!.textContent).toBe("Nuevo…Ctrl+N");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Configuración" }));
    const prefs = within(screen.getByRole("menu", { name: "Configuración" })).getByRole("menuitem", { name: /Preferencias/ }) as HTMLButtonElement;
    expect(prefs.disabled).toBe(false);
    expect(prefs.textContent).not.toContain("3c");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("syncs Toolbar fill/stroke swatches with selection (color, none, mixed)", async () => {
    const { store, hub } = fakeStore();
    const r1 = createRect({
      name: "rojo",
      style: {
        fill: { space: "rgb", r: 255, g: 0, b: 0, a: 1 },
        stroke: { color: { space: "rgb", r: 0, g: 0, b: 255, a: 1 }, width: 1, cap: "butt", join: "miter", dash: [] },
      },
    });
    const r2 = createRect({
      name: "sin-relleno",
      style: { fill: null, stroke: null },
    });
    hub.document.layers[0]!.children = [r1, r2];
    render(<App store={store} api={idleApi} />);
    await act(async () => {
      await store.open(hub.path);
    });

    const swatches = screen.getByRole("group", { name: "Relleno y trazo" });
    const fillEl = swatches.querySelector(".fill") as HTMLElement;
    const strokeEl = swatches.querySelector(".stroke") as HTMLElement;

    // Select r1 -> red fill, blue stroke.
    const layers = screen.getByRole("tree", { name: "Capas" });
    fireEvent.click(within(layers).getByText("rojo"));
    expect(fillEl.style.background).toMatch(/rgb\(255,\s*0,\s*0\)|#ff0000/i);
    expect(strokeEl.style.borderColor).toMatch(/rgb\(0,\s*0,\s*255\)|#0000ff/i);
    expect(fillEl.classList.contains("none")).toBe(false);
    expect(fillEl.classList.contains("mixed")).toBe(false);

    // Select r2 -> fill none & stroke none.
    fireEvent.click(within(layers).getByText("sin-relleno"));
    expect(fillEl.classList.contains("none")).toBe(true);
    expect(strokeEl.classList.contains("none")).toBe(true);

    // Multi-select r1 + r2 -> mixed fill & mixed stroke.
    fireEvent.click(within(layers).getByText("rojo"), { shiftKey: true });
    expect(fillEl.classList.contains("mixed")).toBe(true);
    expect(strokeEl.classList.contains("mixed")).toBe(true);
  });
});
