import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createDocument, createRect } from "@vector/core";
import type { DocStore } from "../src/doc/doc-store";
import { DocStoreContext } from "../src/doc/store-context";
import { Selection } from "../src/edit/selection";
import { CanvasView } from "../src/ui/CanvasView";
import { ViewContext, ViewState } from "../src/view/view-state";
import { FakeDocStore } from "./fake-doc-store";

afterEach(cleanup);

it("gesture is on only while something is dragged on the canvas", () => {
  const doc = createDocument({ name: "Caja", width: 200, height: 150, colorMode: "rgb" });
  doc.layers[0]!.children.push(createRect({ id: "r1", width: 60, height: 40 }));
  const view = new ViewState();
  const told = vi.fn();
  view.gesture.subscribe(told);
  render(
    <DocStoreContext.Provider value={new FakeDocStore(doc) as unknown as DocStore}>
      <ViewContext.Provider value={view}>
        <CanvasView selection={new Selection()} />
      </ViewContext.Provider>
    </DocStoreContext.Provider>,
  );
  const canvas = screen.getByLabelText("Lienzo");
  const at = (x: number) => ({ clientX: x, clientY: 100, button: 0, pointerId: 1 });

  fireEvent.pointerDown(canvas, at(100));
  fireEvent.pointerUp(canvas, at(100));
  expect(told).not.toHaveBeenCalled();

  fireEvent.pointerDown(canvas, at(100));
  fireEvent.pointerMove(canvas, at(110));
  expect(view.gesture.get()).toBe(true);
  fireEvent.pointerMove(canvas, at(120));
  expect(told).toHaveBeenCalledTimes(1);
  fireEvent.pointerUp(canvas, at(120));
  expect(view.gesture.get()).toBe(false);

  fireEvent.pointerDown(canvas, at(100));
  fireEvent.pointerMove(canvas, at(110));
  fireEvent.pointerCancel(canvas, at(110));
  expect(view.gesture.get()).toBe(false);
});
