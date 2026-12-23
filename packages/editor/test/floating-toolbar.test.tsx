import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, createEvent, fireEvent, screen, within } from "@testing-library/react";
import { createGroup, createImage, createRect, createText } from "@vector/core";
import { LAYOUT_KEY } from "../src/view/layout-state";
import { bar, canvas, fakeLayout, mountEditor, selectAll, settle } from "./floating-support";

beforeEach(() => {
  localStorage.clear();
  fakeLayout();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const at = (x: number, y: number) => ({ x, y, rotation: 0, scaleX: 1, scaleY: 1 });
const image = () => createImage("img1", { id: "i1", width: 60, height: 40, transform: at(70, 50) });
const rect = (id = "r1") => createRect({ id, width: 60, height: 40, transform: at(70, 50) });
const button = (name: string) => within(bar()!).getByRole("button", { name });
const tool = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const saved = () => JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? "{}").floatingBar;
/** A press and click, as the browser sends them. */
const press = (el: HTMLElement) => {
  fireEvent.pointerDown(el, { button: 0 });
  fireEvent.mouseDown(el, { button: 0 });
  fireEvent.pointerUp(el, { button: 0 });
  fireEvent.click(el, { detail: 1 });
};
const drag = (el: HTMLElement, dx: number, dy: number) => {
  fireEvent.pointerDown(el, { button: 0, pointerId: 1, clientX: 100, clientY: 100 });
  fireEvent.pointerMove(el, { pointerId: 1, clientX: 100 + dx, clientY: 100 + dy });
  fireEvent.pointerUp(el, { pointerId: 1, clientX: 100 + dx, clientY: 100 + dy });
};

describe("when it shows", () => {
  it("shows the image's actions once an image is selected, without taking the focus", () => {
    mountEditor([image()]);
    expect(bar()).toBeNull();
    const before = document.activeElement;
    selectAll();
    expect(button("Calcar…")).toBeTruthy();
    expect(document.activeElement).toBe(before);
  });

  it("is never over a dialog: hides when one opens, comes back when it closes", async () => {
    mountEditor([image()]);
    selectAll();
    press(button("Calcar…"));
    const dialog = await screen.findByRole("dialog", { name: "Calco de imagen" });
    expect(document.querySelector(".floating-bar")).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancelar" }));
    await vi.waitFor(() => expect(bar()).toBeTruthy());
  });

  it("hides while something is dragged on the canvas", () => {
    mountEditor([rect()]);
    selectAll();
    fireEvent.pointerDown(canvas(), { button: 0, pointerId: 1, clientX: 500, clientY: 400 });
    fireEvent.pointerMove(canvas(), { pointerId: 1, clientX: 530, clientY: 400 });
    expect(bar()).toBeNull();
    fireEvent.pointerUp(canvas(), { pointerId: 1, clientX: 530, clientY: 400 });
    expect(bar()).toBeTruthy();
  });

  it("belongs to the Select tool, and to the Text tool for texts", () => {
    mountEditor([rect()]);
    selectAll();
    for (const name of ["Nodos (A)", "Pluma (P)", "Rectángulo (M)", "Texto (T)", "Mano (H o espacio)", "Zoom (Z)", "Mesa de trabajo (Shift+O)"]) {
      tool(name);
      expect(bar(), name).toBeNull();
    }
    cleanup();
    mountEditor([createText({ id: "t1", content: "Hola" })]);
    selectAll();
    tool("Texto (T)");
    expect(bar()).toBeTruthy();
  });

  it("goes away with its menu when the object is deleted elsewhere", async () => {
    const { store } = mountEditor([rect()]);
    selectAll();
    press(button("Más acciones"));
    expect(screen.getByRole("menu", { name: "Más acciones" })).toBeTruthy();
    await act(() => store.exec([{ type: "deleteNode", id: "r1" }], "Claude"));
    expect(bar()).toBeNull();
    expect(screen.queryByRole("menu", { name: "Más acciones" })).toBeNull();
  });

  it("can be turned off", () => {
    localStorage.setItem(LAYOUT_KEY, JSON.stringify({ floatingBar: { visible: false, pin: null } }));
    mountEditor([rect()]);
    selectAll();
    expect(bar()).toBeNull();
  });
});

describe("menus", () => {
  it("⋯ opens its menu and a second press closes it", async () => {
    mountEditor([rect()]);
    selectAll();
    press(button("Más acciones"));
    expect(within(screen.getByRole("menu", { name: "Más acciones" })).getByRole("menuitem", { name: /Duplicar/ })).toBeTruthy();
    await settle();
    press(button("Más acciones"));
    expect(screen.queryByRole("menu", { name: "Más acciones" })).toBeNull();
    await settle();
    press(button("Más acciones"));
    expect(screen.getByRole("menu", { name: "Más acciones" })).toBeTruthy();
  });

  it("the buttons that do not fit go to ⋯", () => {
    cleanup();
    fakeLayout(260);
    mountEditor([image()]);
    selectAll();
    expect(within(bar()!).queryByRole("button", { name: "Reemplazar…" })).toBeNull();
    press(button("Más acciones"));
    const names = within(screen.getByRole("menu", { name: "Más acciones" })).getAllByRole("menuitem").map((m) => m.textContent);
    const replace = names.findIndex((n) => n!.includes("Reemplazar…"));
    expect(replace).toBeGreaterThanOrEqual(0);
    expect(replace).toBeLessThan(names.findIndex((n) => n!.includes("Duplicar")));
  });
});

describe("moving it", () => {
  it("stays where it is dropped for any selection, until a double click on its handle", async () => {
    const { store } = mountEditor([rect()]);
    selectAll();
    const before = bar()!.style.transform;
    drag(button("Mover la barra"), 30, 40);
    const pinned = bar()!.style.transform;
    expect(pinned).not.toBe(before);
    expect(saved().pin).toEqual({ x: expect.any(Number), y: expect.any(Number) });
    await act(() => store.exec([{ type: "updateNode", id: "r1", patch: { transform: { x: 10, y: 10 } } }], "Mover"));
    expect(bar()!.style.transform).toBe(pinned);
    fireEvent.doubleClick(button("Mover la barra"));
    expect(saved().pin).toBeNull();
    expect(bar()!.style.transform).not.toBe(pinned);
  });

  it("a click on the handle does not pin it", () => {
    mountEditor([rect()]);
    selectAll();
    drag(button("Mover la barra"), 1, 1);
    expect(saved()?.pin ?? null).toBeNull();
  });
});

describe("keyboard and focus", () => {
  it("the arrows move between buttons, not the object; Escape leaves the bar", async () => {
    const { store } = mountEditor([image()]);
    selectAll();
    expect(within(bar()!).getAllByRole("button").filter((b) => b.tabIndex === 0)).toHaveLength(1);
    act(() => button("Calcar…").focus());
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight", code: "ArrowRight" });
    expect(document.activeElement).toBe(button("Quitar fondo…"));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowLeft", code: "ArrowLeft" });
    expect(document.activeElement).toBe(button("Calcar…"));
    await settle();
    expect(store.execs).toEqual([]);
    fireEvent.keyDown(document.activeElement!, { key: "Escape", code: "Escape" });
    expect(bar()!.contains(document.activeElement)).toBe(false);
    expect(bar()).toBeTruthy();
  });

  it("Space on a button does not turn on the hand", () => {
    mountEditor([image()]);
    selectAll();
    const cursor = canvas().style.cursor;
    act(() => button("Calcar…").focus());
    fireEvent.keyDown(document.activeElement!, { key: " ", code: "Space" });
    expect(canvas().style.cursor).toBe(cursor);
  });

  it("a mouse press on a button does not keep the focus, so the arrows still move the object", () => {
    mountEditor([rect()]);
    selectAll();
    const down = createEvent.mouseDown(button("A trayecto"), { button: 0 });
    fireEvent(button("A trayecto"), down);
    expect(down.defaultPrevented).toBe(true);
  });

  it("a menu opened with the keyboard takes the focus and gives it back", () => {
    mountEditor([rect()]);
    selectAll();
    act(() => button("Más acciones").focus());
    fireEvent.click(button("Más acciones"), { detail: 0 });
    const menu = screen.getByRole("menu", { name: "Más acciones" });
    expect(menu.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(document.activeElement).toBe(button("Más acciones"));
  });

  it("Escape in ⋯ only closes the menu, also inside a group", async () => {
    mountEditor([createGroup([rect("r1")], { id: "g1" })]);
    selectAll();
    press(button("Entrar"));
    await settle();
    selectAll();
    await settle();
    press(button("Más acciones"));
    fireEvent.keyDown(document.body, { key: "Escape", code: "Escape" });
    expect(screen.queryByRole("menu", { name: "Más acciones" })).toBeNull();
    expect(button("A trayecto")).toBeTruthy();
  });

  it("a dialog opened with the keyboard gives the focus back to its button", async () => {
    mountEditor([image()]);
    selectAll();
    act(() => button("Calcar…").focus());
    fireEvent.click(button("Calcar…"), { detail: 0 });
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Calco de imagen" })).getByRole("button", { name: "Cancelar" }));
    await vi.waitFor(() => expect(document.activeElement).toBe(button("Calcar…")));
  });

  it("so does the colour picker, also when opened from ⋯", async () => {
    fakeLayout(190);
    mountEditor([rect()]);
    selectAll();
    act(() => button("Más acciones").focus());
    fireEvent.click(button("Más acciones"), { detail: 0 });
    fireEvent.click(screen.getByRole("menuitem", { name: "Relleno…" }));
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Color de relleno" })).getByRole("button", { name: "Cancelar" }));
    await vi.waitFor(() => expect(document.activeElement).toBe(button("Más acciones")));
  });

  it("a dialog opened with the mouse leaves the focus out of the bar", async () => {
    mountEditor([image()]);
    selectAll();
    press(button("Calcar…"));
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Calco de imagen" })).getByRole("button", { name: "Cancelar" }));
    await vi.waitFor(() => expect(bar()).toBeTruthy());
    expect(bar()!.contains(document.activeElement)).toBe(false);
  });
});
