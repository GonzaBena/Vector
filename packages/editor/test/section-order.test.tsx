import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { App } from "../src/App";
import { fakeStore, idleApi } from "./fake-hub";

const realRect = Element.prototype.getBoundingClientRect;

beforeEach(() => {
  localStorage.clear();
  // Every section is 100 px tall, stacked in DOM order from y = 0.
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const id = (this as HTMLElement).dataset?.section;
    if (id === undefined) return realRect.call(this);
    const top = [...document.querySelectorAll("[data-section]")].indexOf(this) * 100;
    return { top, bottom: top + 100, height: 100, left: 0, right: 300, width: 300, x: 0, y: top, toJSON: () => ({}) };
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const order = () => [...document.querySelectorAll("[data-section]")].map((s) => (s as HTMLElement).dataset.section);
const head = (name: string) => screen.getByRole("button", { name: new RegExp(`^${name}$`) });

describe("section order", () => {
  it("starts as Propiedades, Variables, Capas", () => {
    render(<App store={fakeStore().store} api={idleApi} />);
    expect(order()).toEqual(["propiedades", "variables", "capas", "alinear"]);
  });

  it("dragging a header above another moves its section there", () => {
    render(<App store={fakeStore().store} api={idleApi} />);
    fireEvent.pointerDown(head("Capas"), { button: 0, pointerId: 1, clientY: 210 });
    fireEvent.pointerMove(head("Capas"), { pointerId: 1, clientY: 20 });
    fireEvent.pointerUp(head("Capas"), { pointerId: 1, clientY: 20 });
    expect(order()).toEqual(["capas", "propiedades", "variables", "alinear"]);
  });

  it("keeps the new order after a reload", () => {
    const first = render(<App store={fakeStore().store} api={idleApi} />);
    fireEvent.pointerDown(head("Capas"), { button: 0, pointerId: 1, clientY: 210 });
    fireEvent.pointerMove(head("Capas"), { pointerId: 1, clientY: 20 });
    fireEvent.pointerUp(head("Capas"), { pointerId: 1, clientY: 20 });
    first.unmount();
    render(<App store={fakeStore().store} api={idleApi} />);
    expect(order()).toEqual(["capas", "propiedades", "variables", "alinear"]);
  });

  it("a drag does not also fold the section, a plain click still does", () => {
    render(<App store={fakeStore().store} api={idleApi} />);
    fireEvent.pointerDown(head("Propiedades"), { button: 0, pointerId: 1, clientY: 10 });
    fireEvent.pointerMove(head("Propiedades"), { pointerId: 1, clientY: 150 });
    fireEvent.pointerUp(head("Propiedades"), { pointerId: 1, clientY: 150 });
    fireEvent.click(head("Propiedades"));
    expect(head("Propiedades").getAttribute("aria-expanded")).toBe("true");
    fireEvent.pointerDown(head("Propiedades"), { button: 0, pointerId: 2, clientY: 10 });
    fireEvent.pointerUp(head("Propiedades"), { pointerId: 2, clientY: 10 });
    fireEvent.click(head("Propiedades"));
    expect(head("Propiedades").getAttribute("aria-expanded")).toBe("false");
  });

  it("Alt+ArrowUp and Alt+ArrowDown on a header move the section one place", () => {
    render(<App store={fakeStore().store} api={idleApi} />);
    fireEvent.keyDown(head("Capas"), { key: "ArrowUp", altKey: true });
    expect(order()).toEqual(["propiedades", "capas", "variables", "alinear"]);
    fireEvent.keyDown(head("Propiedades"), { key: "ArrowDown", altKey: true });
    expect(order()).toEqual(["capas", "propiedades", "variables", "alinear"]);
    fireEvent.keyDown(head("Capas"), { key: "ArrowUp", altKey: true });
    expect(order()).toEqual(["capas", "propiedades", "variables", "alinear"]);
  });

  it("moves past a hidden section without counting it as a place", () => {
    localStorage.setItem("vector.layout.v1", JSON.stringify({ hidden: ["variables"] }));
    render(<App store={fakeStore().store} api={idleApi} />);
    expect(order()).toEqual(["propiedades", "capas", "alinear"]);
    fireEvent.keyDown(head("Capas"), { key: "ArrowUp", altKey: true });
    expect(order()).toEqual(["capas", "propiedades", "alinear"]);
  });
});
