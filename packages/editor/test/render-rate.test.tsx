import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { App } from "../src/App";
import { fakeStore } from "./fake-hub";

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
    render(<App store={store} />);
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
});
