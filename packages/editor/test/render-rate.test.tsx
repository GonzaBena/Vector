import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createRect } from "@vector/core";
import { App } from "../src/App";
import { ROTATE_CURSOR } from "../src/view/cursors";
import { fakeStore, idleApi } from "./fake-hub";

// Counts the toolbar's renders: it stands for the layout around the canvas (menus, panels).
const renders = vi.hoisted(() => ({ toolbar: 0 }));
vi.mock("../src/ui/Toolbar", async (importActual) => {
  const actual = await importActual<typeof import("../src/ui/Toolbar")>();
  return {
    ...actual,
    Toolbar: (props: Parameters<typeof actual.Toolbar>[0]) => {
      renders.toolbar++;
      return actual.Toolbar(props);
    },
  };
});

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    width: 1000,
    height: 800,
    right: 1000,
    bottom: 800,
    toJSON: () => ({}),
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("pointer moves over the canvas", () => {
  it("update the status bar's position without re-rendering the layout", async () => {
    const { store, hub } = fakeStore();
    render(<App store={store} api={idleApi} />);
    await act(async () => {
      await store.open(hub.path);
    });
    const canvas = screen.getByLabelText("Lienzo");
    const status = () => /X -?\d+,\d\d · Y -?\d+,\d\d mm/.exec(screen.getByRole("contentinfo").textContent!)?.[0];
    fireEvent.pointerMove(canvas, { clientX: 100, clientY: 100 });
    const first = status();
    expect(first).toBeDefined();
    const before = renders.toolbar;
    for (let i = 1; i <= 5; i++) fireEvent.pointerMove(canvas, { clientX: 100 + 40 * i, clientY: 100 + 30 * i });
    expect(status()).not.toBe(first);
    expect(renders.toolbar).toBe(before);
  });

  it("dragging an object previews on the canvas without re-rendering the layout", async () => {
    const { store, hub } = fakeStore();
    // A rect over the whole page: the canvas' center is on it.
    hub.document.layers[0]!.children = [createRect({ width: 210, height: 297 })];
    render(<App store={store} api={idleApi} />);
    await act(async () => {
      await store.open(hub.path);
    });
    const canvas = screen.getByLabelText("Lienzo");
    fireEvent.pointerDown(canvas, { clientX: 500, clientY: 400, button: 0, pointerId: 1 });
    fireEvent.pointerMove(canvas, { clientX: 510, clientY: 400, pointerId: 1 });
    expect(store.getSnapshot().preview).not.toBeNull();
    const before = renders.toolbar;
    for (let i = 2; i <= 6; i++) fireEvent.pointerMove(canvas, { clientX: 500 + 10 * i, clientY: 400, pointerId: 1 });
    expect(renders.toolbar).toBe(before);
    await act(async () => {
      fireEvent.pointerUp(canvas, { clientX: 560, clientY: 400, button: 0, pointerId: 1 });
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(hub.requests.find((r) => r.op === "commands")).toMatchObject({ label: "Mover" });
  });

  it("hovering over the selection's handles and inside it sets cursors without re-rendering the layout", async () => {
    const { store, hub } = fakeStore();
    hub.document.layers[0]!.children = [createRect({ width: 210, height: 297 })];
    render(<App store={store} api={idleApi} />);
    await act(async () => {
      await store.open(hub.path);
    });
    fireEvent.keyDown(document.body, { key: "a", code: "KeyA", ctrlKey: true });
    const canvas = screen.getByLabelText("Lienzo");
    const frame = () => act(() => new Promise<void>((r) => requestAnimationFrame(() => r())));
    fireEvent.pointerMove(canvas, { clientX: 500, clientY: 400 });
    await frame();
    expect(canvas.style.cursor).toBe("move");
    const before = renders.toolbar;
    const seen = new Set<string>();
    // No ResizeObserver here, so no fit: 100 %, the page's corner at the canvas'. Sweep across the
    // top edge's middle (the rotation circle, the n handle, the inside).
    const midX = (210 * 96) / 25.4 / 2;
    for (let y = -30; y <= 30; y += 3) {
      fireEvent.pointerMove(canvas, { clientX: midX, clientY: y });
      await frame();
      seen.add(canvas.style.cursor);
    }
    expect(seen).toContain(ROTATE_CURSOR);
    expect(seen).toContain("ns-resize");
    expect(seen).toContain("move");
    expect(renders.toolbar).toBe(before);
  });
});
