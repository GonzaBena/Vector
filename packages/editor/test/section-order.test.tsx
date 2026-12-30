import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { App } from "../src/App";
import { LAYOUT_KEY } from "../src/view/layout-state";
import { fakeStore, idleApi } from "./fake-hub";

const realRect = Element.prototype.getBoundingClientRect;

async function openApp() {
  const { store, hub } = fakeStore();
  const view = render(<App store={store} api={idleApi} />);
  await act(async () => {
    await store.open(hub.path);
  });
  return view;
}

beforeEach(() => {
  localStorage.clear();
  // Assign predictable geometry: secondary column at x=[0..264], main column at x=[264..584],
  // with each section 100 px tall stacked in column DOM order from y=0.
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const el = this as HTMLElement;
    const colAttr = el.dataset?.dockColumn;
    if (colAttr === "secondary") {
      return { top: 0, bottom: 600, height: 600, left: 0, right: 264, width: 264, x: 0, y: 0, toJSON: () => ({}) };
    }
    if (colAttr === "main") {
      return { top: 0, bottom: 600, height: 600, left: 264, right: 584, width: 320, x: 264, y: 0, toJSON: () => ({}) };
    }
    const id = el.dataset?.section;
    if (id === undefined) return realRect.call(this);
    const col = el.dataset.column ?? "main";
    const siblings = [...document.querySelectorAll(`[data-section][data-column="${col}"]`)];
    const top = siblings.indexOf(this) * 100;
    const left = col === "secondary" ? 0 : 264;
    const width = col === "secondary" ? 264 : 320;
    return { top, bottom: top + 100, height: 100, left, right: left + width, width, x: left, y: top, toJSON: () => ({}) };
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const columnOrder = (col: "main" | "secondary") =>
  [...document.querySelectorAll(`[data-section][data-column="${col}"]`)].map((s) => (s as HTMLElement).dataset.section);
const head = (name: string) => screen.getByRole("button", { name: new RegExp(`^${name}$`) });

describe("section order and cross-column docking", () => {
  it("starts with Capas above Propiedades in main, and Color + Paletas + Alinear + Variables + Historial in secondary", async () => {
    await openApp();
    expect(columnOrder("main")).toEqual(["capas", "propiedades"]);
    expect(columnOrder("secondary")).toEqual(["color", "paletas", "transparencia", "efectos", "alinear", "volumen", "variables", "historial"]);
  });

  it("dragging a header above another moves its section there on release", async () => {
    await openApp();
    fireEvent.pointerDown(head("Propiedades"), { button: 0, pointerId: 1, clientX: 350, clientY: 150 });
    fireEvent.pointerMove(head("Propiedades"), { pointerId: 1, clientX: 350, clientY: 20 });
    fireEvent.pointerUp(head("Propiedades"), { pointerId: 1, clientX: 350, clientY: 20 });
    expect(columnOrder("main")).toEqual(["propiedades", "capas"]);
  });

  it("dragging a section horizontally docks it into the other column", async () => {
    await openApp();
    fireEvent.pointerDown(head("Alinear"), { button: 0, pointerId: 1, clientX: 20, clientY: 20 });
    fireEvent.pointerMove(head("Alinear"), { pointerId: 1, clientX: 350, clientY: 250 });
    fireEvent.pointerUp(head("Alinear"), { pointerId: 1, clientX: 350, clientY: 250 });
    expect(columnOrder("main")).toEqual(["capas", "propiedades", "alinear"]);
    expect(columnOrder("secondary")).toEqual(["color", "paletas", "transparencia", "efectos", "volumen", "variables", "historial"]);
  });

  it("Escape cancels an active section drag without reordering", async () => {
    await openApp();
    fireEvent.pointerDown(head("Propiedades"), { button: 0, pointerId: 1, clientX: 350, clientY: 150 });
    fireEvent.pointerMove(head("Propiedades"), { pointerId: 1, clientX: 350, clientY: 20 });
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.pointerUp(head("Propiedades"), { pointerId: 1, clientX: 350, clientY: 20 });
    expect(columnOrder("main")).toEqual(["capas", "propiedades"]);
  });

  it("keeps the new order after a reload", async () => {
    const first = await openApp();
    fireEvent.pointerDown(head("Propiedades"), { button: 0, pointerId: 1, clientX: 350, clientY: 150 });
    fireEvent.pointerMove(head("Propiedades"), { pointerId: 1, clientX: 350, clientY: 20 });
    fireEvent.pointerUp(head("Propiedades"), { pointerId: 1, clientX: 350, clientY: 20 });
    first.unmount();
    await openApp();
    expect(columnOrder("main")).toEqual(["propiedades", "capas"]);
  });

  it("a drag does not also fold the section, a plain click still does", async () => {
    await openApp();
    fireEvent.pointerDown(head("Capas"), { button: 0, pointerId: 1, clientX: 350, clientY: 20 });
    fireEvent.pointerMove(head("Capas"), { pointerId: 1, clientX: 350, clientY: 180 });
    fireEvent.pointerUp(head("Capas"), { pointerId: 1, clientX: 350, clientY: 180 });
    fireEvent.click(head("Capas"));
    expect(head("Capas").getAttribute("aria-expanded")).toBe("true");

    fireEvent.pointerDown(head("Capas"), { button: 0, pointerId: 2, clientX: 350, clientY: 120 });
    fireEvent.pointerUp(head("Capas"), { pointerId: 2, clientX: 350, clientY: 120 });
    fireEvent.click(head("Capas"));
    expect(head("Capas").getAttribute("aria-expanded")).toBe("false");
  });

  it("Alt+ArrowUp/Down reorders within a column and Alt+ArrowLeft/Right moves between columns", async () => {
    await openApp();
    fireEvent.keyDown(head("Propiedades"), { key: "ArrowUp", altKey: true });
    expect(columnOrder("main")).toEqual(["propiedades", "capas"]);
    fireEvent.keyDown(head("Propiedades"), { key: "ArrowDown", altKey: true });
    expect(columnOrder("main")).toEqual(["capas", "propiedades"]);
    fireEvent.keyDown(head("Propiedades"), { key: "ArrowLeft", altKey: true });
    expect(columnOrder("main")).toEqual(["capas"]);
    expect(columnOrder("secondary")).toEqual(["color", "paletas", "transparencia", "efectos", "alinear", "volumen", "variables", "historial", "propiedades"]);
    fireEvent.keyDown(head("Propiedades"), { key: "ArrowRight", altKey: true });
    expect(columnOrder("main")).toEqual(["capas", "propiedades"]);
  });

  it("moves past a hidden section without counting it as a place", async () => {
    localStorage.setItem(
      LAYOUT_KEY,
      JSON.stringify({ main: ["capas", "variables", "propiedades"], secondary: ["alinear"], hidden: ["variables"] }),
    );
    await openApp();
    expect(columnOrder("main")).toEqual(["capas", "propiedades"]);
    fireEvent.keyDown(head("Propiedades"), { key: "ArrowUp", altKey: true });
    expect(columnOrder("main")).toEqual(["propiedades", "capas"]);
  });
});
