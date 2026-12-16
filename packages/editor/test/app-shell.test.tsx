import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { App } from "../src/App";
import { fakeStore, idleApi } from "./fake-hub";

afterEach(cleanup);

const renderApp = () => render(<App store={fakeStore().store} api={idleApi} />);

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

  it("shows the six menus", () => {
    renderApp();
    const nav = screen.getByRole("navigation", { name: "Menú principal" });
    const names = within(nav).getAllByRole("button").map((b) => b.textContent);
    expect(names).toEqual(["Archivo", "Editar", "Ver", "Objeto", "Configuración", "Ayuda"]);
  });

  it("shows the tools with their letter", () => {
    renderApp();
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

  it("shows the Propiedades and Variables tabs; Variables switches the panel", () => {
    renderApp();
    const props = screen.getByRole("tab", { name: "Propiedades" });
    const vars = screen.getByRole("tab", { name: "Variables" });
    expect(props.getAttribute("aria-selected")).toBe("true");
    expect((vars as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(vars);
    expect(vars.getAttribute("aria-selected")).toBe("true");
    expect(props.getAttribute("aria-selected")).toBe("false");
  });

  it("lays out the design regions", () => {
    renderApp();
    expect(screen.getByRole("main")).toBeTruthy();
    expect(screen.getByRole("complementary")).toBeTruthy();
    expect(screen.getByRole("contentinfo")).toBeTruthy();
    expect(screen.getByText("Capas")).toBeTruthy();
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
});
