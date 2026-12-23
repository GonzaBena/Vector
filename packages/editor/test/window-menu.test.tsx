import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { App } from "../src/App";
import { fakeStore, idleApi } from "./fake-hub";

beforeEach(() => localStorage.clear());
afterEach(cleanup);

async function renderApp() {
  const { store, hub } = fakeStore();
  const view = render(<App store={store} api={idleApi} />);
  await act(async () => {
    await store.open(hub.path);
  });
  return view;
}
const nav = () => screen.getByRole("navigation", { name: "Menú principal" });

function openVentana() {
  fireEvent.click(within(nav()).getByRole("button", { name: "Ventana" }));
  return screen.getByRole("menu", { name: "Ventana" });
}

const item = (menu: HTMLElement, name: string) => within(menu).getByRole("menuitem", { name: new RegExp(name) });

describe("Ventana menu", () => {
  it("sits between Imagen and Configuración", async () => {
    await renderApp();
    const names = within(nav()).getAllByRole("button").map((b) => b.textContent);
    expect(names).toEqual(["Archivo", "Editar", "Ver", "Objeto", "Imagen", "Efectos", "Ventana", "Configuración", "Ayuda"]);
  });

  it("lists the sections, checked while shown, and a reset", async () => {
    await renderApp();
    const menu = openVentana();
    for (const name of ["Propiedades", "Variables", "Capas", "Alinear"]) expect(item(menu, name).textContent).toContain("✓");
    expect(item(menu, "Restablecer disposición")).toBeTruthy();
  });

  it("hides a section from the panel and brings it back", async () => {
    await renderApp();
    expect(screen.getByRole("tree", { name: "Capas" })).toBeTruthy();
    fireEvent.click(item(openVentana(), "Capas"));
    expect(screen.queryByRole("tree", { name: "Capas" })).toBeNull();
    expect(item(openVentana(), "Capas").textContent).not.toContain("✓");
    fireEvent.click(item(screen.getByRole("menu", { name: "Ventana" }), "Capas"));
    expect(screen.getByRole("tree", { name: "Capas" })).toBeTruthy();
  });

  it("remembers what was hidden after a reload", async () => {
    const first = await renderApp();
    fireEvent.click(item(openVentana(), "Capas"));
    first.unmount();
    await renderApp();
    expect(screen.queryByRole("tree", { name: "Capas" })).toBeNull();
  });

  it("still opens with every section hidden, and Restablecer shows them all", async () => {
    await renderApp();
    for (const name of ["Propiedades", "Variables", "Capas", "Alinear"]) fireEvent.click(item(openVentana(), name));
    expect(screen.queryByRole("tree", { name: "Capas" })).toBeNull();
    fireEvent.click(item(openVentana(), "Restablecer disposición"));
    expect(screen.getByRole("tree", { name: "Capas" })).toBeTruthy();
  });

  it("folds a section from its header without hiding it", async () => {
    await renderApp();
    const head = screen.getByRole("button", { name: /^Capas$/ });
    expect(head.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(head);
    expect(head.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("tree", { name: "Capas" })).toBeNull();
    fireEvent.click(head);
    expect(screen.getByRole("tree", { name: "Capas" })).toBeTruthy();
  });

  it("turns the floating toolbar off and on", async () => {
    await renderApp();
    expect(item(openVentana(), "Barra flotante").textContent).toContain("✓");
    fireEvent.click(item(screen.getByRole("menu", { name: "Ventana" }), "Barra flotante"));
    expect(item(openVentana(), "Barra flotante").textContent).not.toContain("✓");
  });
});
