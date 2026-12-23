import { vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { createDocument, type SceneNode, type VectorDocument } from "@vector/core";
import { App } from "../src/App";
import { FakeDocStore } from "./fake-doc-store";
import { idleApi } from "./fake-hub";

/** jsdom has no layout: the canvas is `width`×800 at the window's corner, and every bar item is 80 px wide. */
export function fakeLayout(width = 1000): void {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly fn: ResizeObserverCallback) {}
      observe() {
        this.fn([], this as unknown as ResizeObserver);
      }
      unobserve() {}
      disconnect() {}
    },
  );
  const rect = { x: 0, y: 0, left: 0, top: 0, width, height: 800, right: width, bottom: 800, toJSON: () => ({}) };
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(rect);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(80);
}

export const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 0)));

/** The whole editor on a 200×150 mm page holding `nodes`. */
export function mountEditor(nodes: SceneNode[], change?: (doc: VectorDocument) => void) {
  const doc = createDocument({ name: "Caja", width: 200, height: 150, colorMode: "rgb" });
  doc.assets["img1"] = { id: "img1", kind: "image", mime: "image/png", path: "assets/foto.png", name: "foto.png", width: 640, height: 480 };
  doc.layers[0]!.children = nodes;
  change?.(doc);
  const store = new FakeDocStore(doc);
  render(<App store={store as never} api={idleApi} />);
  return { store };
}

export const selectAll = () => fireEvent.keyDown(document.body, { key: "a", code: "KeyA", ctrlKey: true });
export const bar = () => screen.queryByRole("toolbar", { name: "Acciones del objeto" });
export const canvas = () => screen.getByLabelText("Lienzo");
