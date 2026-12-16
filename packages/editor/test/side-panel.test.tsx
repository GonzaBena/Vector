import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { App } from "../src/App";
import { fakeStore, idleApi } from "./fake-hub";

beforeEach(() => {
  localStorage.clear();
  Object.defineProperty(window, "innerWidth", { value: 1600, configurable: true });
});
afterEach(cleanup);

const renderApp = () => render(<App store={fakeStore().store} api={idleApi} />);
const panel = () => screen.getByRole("complementary") as HTMLElement;
const grip = () => screen.getByRole("separator", { name: "Ancho del panel" });

describe("side panel", () => {
  it("starts 300 px wide", () => {
    renderApp();
    expect(panel().style.width).toBe("300px");
  });

  it("widens when its left edge is dragged to the left, within the limits", () => {
    renderApp();
    fireEvent.pointerDown(grip(), { button: 0, pointerId: 1, clientX: 1300 });
    fireEvent.pointerMove(grip(), { pointerId: 1, clientX: 1250 });
    expect(panel().style.width).toBe("350px");
    fireEvent.pointerMove(grip(), { pointerId: 1, clientX: 100 });
    expect(panel().style.width).toBe("480px");
    fireEvent.pointerMove(grip(), { pointerId: 1, clientX: 1500 });
    expect(panel().style.width).toBe("200px");
    fireEvent.pointerUp(grip(), { pointerId: 1, clientX: 1500 });
  });

  it("keeps the width for the next session", () => {
    const first = renderApp();
    fireEvent.pointerDown(grip(), { button: 0, pointerId: 1, clientX: 1300 });
    fireEvent.pointerMove(grip(), { pointerId: 1, clientX: 1240 });
    fireEvent.pointerUp(grip(), { pointerId: 1, clientX: 1240 });
    first.unmount();
    renderApp();
    expect(panel().style.width).toBe("360px");
  });

  it("steps 16 px with the arrow keys and resets on a double click", () => {
    renderApp();
    fireEvent.keyDown(grip(), { key: "ArrowLeft" });
    expect(panel().style.width).toBe("316px");
    fireEvent.keyDown(grip(), { key: "ArrowRight" });
    fireEvent.keyDown(grip(), { key: "ArrowRight" });
    expect(panel().style.width).toBe("284px");
    fireEvent.doubleClick(grip());
    expect(panel().style.width).toBe("300px");
  });

  it("collapses to a tab that brings it back", () => {
    renderApp();
    fireEvent.click(screen.getByRole("button", { name: "Ocultar panel" }));
    expect(screen.queryByRole("complementary")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Mostrar panel" }));
    expect(panel().style.width).toBe("300px");
  });
});
