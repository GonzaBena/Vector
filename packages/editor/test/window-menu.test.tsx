import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { App } from "../src/App";
import { fakeStore, idleApi } from "./fake-hub";

beforeEach(() => localStorage.clear());
afterEach(cleanup);

const renderApp = () => render(<App store={fakeStore().store} api={idleApi} />);
const nav = () => screen.getByRole("navigation", { name: "Menú principal" });

function openVentana() {
  fireEvent.click(within(nav()).getByRole("button", { name: "Ventana" }));
  return screen.getByRole("menu", { name: "Ventana" });
}

const item = (menu: HTMLElement, name: string) => within(menu).getByRole("menuitem", { name: new RegExp(name) });

describe("Ventana menu", () => {
  it("sits between Imagen and Configuración", () => {
    renderApp();
    const names = within(nav()).getAllByRole("button").map((b) => b.textContent);
    expect(names).toEqual(["Archivo", "Editar", "Ver", "Objeto", "Imagen", "Ventana", "Configuración", "Ayuda"]);
  });

  it("lists the sections, checked while shown, and a reset", () => {
    renderApp();
    const menu = openVentana();
    for (const name of ["Propiedades", "Variables", "Capas", "Alinear"]) expect(item(menu, name).textContent).toContain("✓");
    expect(item(menu, "Restablecer disposición")).toBeTruthy();
  });

  it("hides a section from the panel and brings it back", () => {
    renderApp();
    expect(screen.getByRole("tree", { name: "Capas" })).toBeTruthy();
    fireEvent.click(item(openVentana(), "Capas"));
    expect(screen.queryByRole("tree", { name: "Capas" })).toBeNull();
    expect(item(openVentana(), "Capas").textContent).not.toContain("✓");
    fireEvent.click(item(screen.getByRole("menu", { name: "Ventana" }), "Capas"));
    expect(screen.getByRole("tree", { name: "Capas" })).toBeTruthy();
  });

  it("remembers what was hidden after a reload", () => {
    const first = renderApp();
    fireEvent.click(item(openVentana(), "Capas"));
    first.unmount();
    renderApp();
    expect(screen.queryByRole("tree", { name: "Capas" })).toBeNull();
  });

  it("still opens with every section hidden, and Restablecer shows them all", () => {
    renderApp();
    for (const name of ["Propiedades", "Variables", "Capas", "Alinear"]) fireEvent.click(item(openVentana(), name));
    expect(screen.queryByRole("tree", { name: "Capas" })).toBeNull();
    fireEvent.click(item(openVentana(), "Restablecer disposición"));
    expect(screen.getByRole("tree", { name: "Capas" })).toBeTruthy();
  });

  it("folds a section from its header without hiding it", () => {
    renderApp();
    const head = screen.getByRole("button", { name: /^Capas$/ });
    expect(head.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(head);
    expect(head.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("tree", { name: "Capas" })).toBeNull();
    fireEvent.click(head);
    expect(screen.getByRole("tree", { name: "Capas" })).toBeTruthy();
  });
});
