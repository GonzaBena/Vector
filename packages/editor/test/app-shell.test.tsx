import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { App } from "../src/App";

afterEach(cleanup);

describe("App shell", () => {
  it("shows the six menus", () => {
    render(<App />);
    const nav = screen.getByRole("navigation", { name: "Menú principal" });
    const names = within(nav).getAllByRole("button").map((b) => b.textContent);
    expect(names).toEqual(["Archivo", "Editar", "Ver", "Objeto", "Configuración", "Ayuda"]);
  });

  it("shows the tools with their letter", () => {
    render(<App />);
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

  it("shows the Propiedades and Variables tabs; Variables is disabled (3b)", () => {
    render(<App />);
    const props = screen.getByRole("tab", { name: "Propiedades" });
    const vars = screen.getByRole("tab", { name: /^Variables/ });
    expect(props.getAttribute("aria-selected")).toBe("true");
    expect((props as HTMLButtonElement).disabled).toBe(false);
    expect((vars as HTMLButtonElement).disabled).toBe(true);
    expect(vars.textContent).toContain("3b");
  });

  it("lays out the design regions", () => {
    render(<App />);
    expect(screen.getByRole("main")).toBeTruthy();
    expect(screen.getByRole("complementary")).toBeTruthy();
    expect(screen.getByRole("contentinfo").textContent).toContain("297 × 210 mm · CMYK");
    expect(screen.getByText("Capas")).toBeTruthy();
  });

  it("a menu lists its actions with shortcuts; 3b actions are disabled and tagged", () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Archivo" }));
    const menu = screen.getByRole("menu", { name: "Archivo" });
    const items = within(menu).getAllByRole("menuitem");
    expect(items[0]!.textContent).toBe("Nuevo…Ctrl+N");
    const importar = within(menu).getByRole("menuitem", { name: /Importar/ }) as HTMLButtonElement;
    expect(importar.disabled).toBe(true);
    expect(importar.textContent).toContain("3b");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
  });
});
