import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { App } from "../src/App";
import { MAIN_PANEL_WIDTH, SECONDARY_COMPACT_WIDTH, SECONDARY_EXPANDED_WIDTH } from "../src/view/layout-state";
import { fakeStore, idleApi } from "./fake-hub";

beforeEach(() => {
  localStorage.clear();
});
afterEach(cleanup);

async function renderApp() {
  const { store, hub } = fakeStore();
  const view = render(<App store={store} api={idleApi} />);
  await act(async () => {
    await store.open(hub.path);
  });
  return view;
}
const mainCol = () => document.querySelector<HTMLElement>('[data-dock-column="main"]')!;
const secondaryCol = () => document.querySelector<HTMLElement>('[data-dock-column="secondary"]')!;

describe("side dock (Illustrator two-column layout)", () => {
  it("renders fixed widths for the main column (320px) and compact secondary rail (42px)", async () => {
    await renderApp();
    expect(mainCol().style.width).toBe(`${MAIN_PANEL_WIDTH}px`);
    expect(secondaryCol().style.width).toBe(`${SECONDARY_COMPACT_WIDTH}px`);
    expect(secondaryCol().classList.contains("is-compact")).toBe(true);
  });

  it("expands the secondary column to 264px and compacts it back, persisting across reload", async () => {
    const first = await renderApp();
    fireEvent.click(screen.getByRole("button", { name: "Expandir columna secundaria" }));
    expect(secondaryCol().style.width).toBe(`${SECONDARY_EXPANDED_WIDTH}px`);
    expect(secondaryCol().classList.contains("is-expanded")).toBe(true);
    expect(screen.getByRole("group", { name: "Alinear objetos" })).toBeTruthy();

    first.unmount();
    await renderApp();
    expect(secondaryCol().style.width).toBe(`${SECONDARY_EXPANDED_WIDTH}px`);

    fireEvent.click(screen.getByRole("button", { name: "Compactar columna secundaria" }));
    expect(secondaryCol().style.width).toBe(`${SECONDARY_COMPACT_WIDTH}px`);
  });

  it("opens a flyout when clicking a compact rail icon and closes it on second click or Escape", async () => {
    await renderApp();
    const alignBtn = within(secondaryCol()).getByRole("button", { name: "Alinear" });
    expect(alignBtn.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(alignBtn);
    expect(alignBtn.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("group", { name: "Alinear objetos" })).toBeTruthy();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(alignBtn.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("group", { name: "Alinear objetos" })).toBeNull();
  });

  it("moves a section between columns using the section dock button", async () => {
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: "Mover Propiedades a columna secundaria" }));
    expect(within(mainCol()).queryByRole("button", { name: /^Propiedades$/ })).toBeNull();
    expect(within(secondaryCol()).getByRole("button", { name: "Propiedades" })).toBeTruthy();
  });

  it("collapses to a tab that brings it back", async () => {
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: "Ocultar panel" }));
    expect(screen.queryByRole("complementary")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Mostrar panel" }));
    expect(mainCol().style.width).toBe(`${MAIN_PANEL_WIDTH}px`);
  });
});
