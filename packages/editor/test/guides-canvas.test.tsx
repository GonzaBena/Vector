import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { App } from "../src/App";
import { createDocument } from "@vector/core";
import { FakeDocStore } from "./fake-doc-store";
import { idleApi } from "./fake-hub";
import { recordingContext } from "./recording-ctx";

class FakeResizeObserver {
  constructor(private readonly fn: ResizeObserverCallback) {}
  observe() {
    this.fn([], this as unknown as ResizeObserver);
  }
  unobserve() {}
  disconnect() {}
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    x: 0, y: 0, left: 0, top: 0, width: 1000, height: 800, right: 1000, bottom: 800, toJSON: () => ({}),
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => recordingContext() as never);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function openApp() {
  const store = new FakeDocStore(createDocument());
  const view = render(<App store={store as never} api={idleApi} />);
  const canvas = view.getByLabelText("Lienzo");
  const guides = () => store.doc.guides ?? [];
  return { store, canvas, guides, view };
}

describe("dragging guides", () => {
  it("dragging out of the left ruler adds a vertical guide in one edit", async () => {
    const { store, canvas, guides } = await openApp();
    const ruler = document.querySelector(".ruler-left") as HTMLElement;
    fireEvent.pointerDown(ruler, { clientX: 10, clientY: 300, button: 0, pointerId: 1 });
    fireEvent.pointerMove(canvas, { clientX: 200, clientY: 300, pointerId: 1 });
    fireEvent.pointerUp(canvas, { clientX: 200, clientY: 300, button: 0, pointerId: 1 });
    await waitFor(() => expect(guides()).toHaveLength(1));
    expect(guides()[0]).toMatchObject({ axis: "x" });
    expect(store.execs.map((x) => x.label)).toEqual(["Añadir guía"]);
  });

  it("dropping it back on the ruler adds nothing", async () => {
    const { canvas, guides } = await openApp();
    const ruler = document.querySelector(".ruler-top") as HTMLElement;
    fireEvent.pointerDown(ruler, { clientX: 300, clientY: 10, button: 0, pointerId: 1 });
    fireEvent.pointerUp(canvas, { clientX: 300, clientY: -4, button: 0, pointerId: 1 });
    await act(async () => {});
    expect(guides()).toHaveLength(0);
  });

  it("grabbing a saved guide moves it, and dropping it on the ruler deletes it", async () => {
    const { canvas, guides } = await openApp();
    const ruler = document.querySelector(".ruler-left") as HTMLElement;
    fireEvent.pointerDown(ruler, { clientX: 10, clientY: 300, button: 0, pointerId: 1 });
    fireEvent.pointerUp(canvas, { clientX: 200, clientY: 300, button: 0, pointerId: 1 });
    await waitFor(() => expect(guides()).toHaveLength(1));
    const first = guides()[0]!.at;

    fireEvent.pointerDown(canvas, { clientX: 201, clientY: 500, button: 0, pointerId: 1 });
    fireEvent.pointerUp(canvas, { clientX: 300, clientY: 500, button: 0, pointerId: 1 });
    await waitFor(() => expect(guides()[0]!.at).not.toBe(first));
    expect(guides()).toHaveLength(1);

    fireEvent.pointerDown(canvas, { clientX: 300, clientY: 500, button: 0, pointerId: 1 });
    fireEvent.pointerUp(canvas, { clientX: -6, clientY: 500, button: 0, pointerId: 1 });
    await waitFor(() => expect(guides()).toHaveLength(0));
  });

  it("locked guides cannot be created or grabbed", async () => {
    const { canvas, guides, view } = await openApp();
    const ruler = document.querySelector(".ruler-left") as HTMLElement;
    fireEvent.pointerDown(ruler, { clientX: 10, clientY: 300, button: 0, pointerId: 1 });
    fireEvent.pointerUp(canvas, { clientX: 200, clientY: 300, button: 0, pointerId: 1 });
    await waitFor(() => expect(guides()).toHaveLength(1));
    fireEvent.click(view.getByRole("button", { name: "Ver" }));
    fireEvent.click(view.getByRole("menuitem", { name: /Bloquear guías/ }));
    const at = guides()[0]!.at;
    fireEvent.pointerDown(document.querySelector(".ruler-left") as HTMLElement, { clientX: 10, clientY: 300, button: 0, pointerId: 1 });
    fireEvent.pointerUp(canvas, { clientX: 400, clientY: 300, button: 0, pointerId: 1 });
    fireEvent.pointerDown(canvas, { clientX: 201, clientY: 500, button: 0, pointerId: 1 });
    fireEvent.pointerUp(canvas, { clientX: 350, clientY: 500, button: 0, pointerId: 1 });
    await act(async () => {});
    expect(guides()).toHaveLength(1);
    expect(guides()[0]!.at).toBe(at);
  });
});
