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
  it("renders default widths for the main column (320px) and compact secondary rail (42px)", async () => {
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

  it("resizes Capas and Propiedades via the section splitter (drag, keyboard, double-click reset) and persists", async () => {
    const first = await renderApp();
    const resizer = screen.getByRole("separator", { name: "Redimensionar Capas y Propiedades" });
    const capasSection = mainCol().querySelector<HTMLElement>('[data-section="capas"]')!;

    // Drag down by 120px from fallback 240px -> 360px
    fireEvent.pointerDown(resizer, { button: 0, pointerId: 1, clientY: 200 });
    fireEvent.pointerMove(window, { pointerId: 1, clientY: 320 });
    fireEvent.pointerUp(window, { pointerId: 1, clientY: 320 });
    expect(capasSection.style.flex).toContain("360px");
    expect(resizer.getAttribute("aria-valuenow")).toBe("360");

    // Keyboard ArrowUp shrinks by 20px -> 340px
    fireEvent.keyDown(resizer, { key: "ArrowUp" });
    expect(capasSection.style.flex).toContain("340px");

    // Persists across reload
    first.unmount();
    await renderApp();
    const reloadedCapas = mainCol().querySelector<HTMLElement>('[data-section="capas"]')!;
    expect(reloadedCapas.style.flex).toContain("340px");

    // Double-click resets back to automatic sizing
    const reloadedResizer = screen.getByRole("separator", { name: "Redimensionar Capas y Propiedades" });
    fireEvent.doubleClick(reloadedResizer);
    expect(reloadedCapas.style.flex).toBe("");
    expect(reloadedResizer.getAttribute("aria-valuenow")).toBeNull();
  });

  it("resizes the main column via drag, outer compact edge drag, keyboard, Escape cancel, and double-click reset", async () => {
    const first = await renderApp();
    const resizer = screen.getByRole("separator", { name: "Ancho del panel principal" });

    // Drag left by 80px: 320 -> 400
    fireEvent.pointerDown(resizer, { button: 0, pointerId: 1, clientX: 700 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 620 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 620 });
    expect(mainCol().style.width).toBe("400px");
    expect(resizer.getAttribute("aria-valuenow")).toBe("400");

    // Dragging the outer edge of the compact secondary rail also resizes main 1:1
    const outerResizer = secondaryCol().querySelector<HTMLElement>('[data-outer-resizer="main"]')!;
    expect(outerResizer).toBeTruthy();
    fireEvent.pointerDown(outerResizer, { button: 0, pointerId: 2, clientX: 600 });
    fireEvent.pointerMove(window, { pointerId: 2, clientX: 640 });
    fireEvent.pointerUp(window, { pointerId: 2, clientX: 640 });
    expect(mainCol().style.width).toBe("360px");

    // Escape during drag restores width to before the drag
    fireEvent.pointerDown(resizer, { button: 0, pointerId: 3, clientX: 700 });
    fireEvent.pointerMove(window, { pointerId: 3, clientX: 550 });
    expect(mainCol().style.width).toBe("510px");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(mainCol().style.width).toBe("360px");

    // Keyboard ArrowLeft widens by 16px -> 376px, persists across reload
    fireEvent.keyDown(resizer, { key: "ArrowLeft" });
    expect(mainCol().style.width).toBe("376px");

    first.unmount();
    await renderApp();
    expect(mainCol().style.width).toBe("376px");

    // Double-click resets back to default 320px
    const reloadedResizer = screen.getByRole("separator", { name: "Ancho del panel principal" });
    fireEvent.doubleClick(reloadedResizer);
    expect(mainCol().style.width).toBe(`${MAIN_PANEL_WIDTH}px`);
  });

  it("resizes the expanded secondary column and persists across reload", async () => {
    const first = await renderApp();
    fireEvent.click(screen.getByRole("button", { name: "Expandir columna secundaria" }));

    const secResizer = screen.getByRole("separator", { name: "Ancho de la columna secundaria" });
    fireEvent.pointerDown(secResizer, { button: 0, pointerId: 1, clientX: 500 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 440 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 440 });
    expect(secondaryCol().style.width).toBe("324px");

    first.unmount();
    await renderApp();
    expect(secondaryCol().style.width).toBe("324px");

    const reloadedSecResizer = screen.getByRole("separator", { name: "Ancho de la columna secundaria" });
    fireEvent.keyDown(reloadedSecResizer, { key: "Home" });
    expect(secondaryCol().style.width).toBe(`${SECONDARY_EXPANDED_WIDTH}px`);
  });
});
