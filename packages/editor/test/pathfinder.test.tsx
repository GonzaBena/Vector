import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createDocument, createRect } from "@vector/core";
import type { DocStore } from "../src/doc/doc-store";
import { DocStoreContext } from "../src/doc/store-context";
import { Selection } from "../src/edit/selection";
import { AlignSection } from "../src/ui/AlignSection";
import { FakeDocStore } from "./fake-doc-store";

const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 0)));

afterEach(() => cleanup());

describe("Pathfinder buttons in AlignSection", () => {
  it("unites two selected rectangles and selects the resulting path", async () => {
    const doc = createDocument({ name: "PF" });
    const a = createRect({ width: 20, height: 20, transform: { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 } });
    const b = createRect({ width: 20, height: 20, transform: { x: 10, y: 10, rotation: 0, scaleX: 1, scaleY: 1 } });
    doc.layers[0]!.children.push(a, b);

    const store = new FakeDocStore(doc);
    const selection = new Selection();
    selection.set([a.id, b.id]);

    render(
      <DocStoreContext.Provider value={store as unknown as DocStore}>
        <AlignSection selection={selection} />
      </DocStoreContext.Provider>,
    );

    const uniteBtn = screen.getByRole("button", { name: "Unir figuras" });
    expect((uniteBtn as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(uniteBtn);
    await settle();

    const children = store.getSnapshot().document!.layers[0]!.children;
    expect(children).toHaveLength(1);
    expect(children[0]!.type).toBe("path");
    expect(selection.ids).toEqual([children[0]!.id]);
  });

  it("divides two overlapping rectangles into a GroupNode of 3 separate PathNodes", async () => {
    const doc = createDocument({ name: "PF-Div" });
    const a = createRect({ width: 20, height: 20, transform: { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 } });
    const b = createRect({ width: 20, height: 20, transform: { x: 10, y: 10, rotation: 0, scaleX: 1, scaleY: 1 } });
    doc.layers[0]!.children.push(a, b);

    const store = new FakeDocStore(doc);
    const selection = new Selection();
    selection.set([a.id, b.id]);

    render(
      <DocStoreContext.Provider value={store as unknown as DocStore}>
        <AlignSection selection={selection} />
      </DocStoreContext.Provider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Dividir figuras" }));
    await settle();

    const children = store.getSnapshot().document!.layers[0]!.children;
    expect(children).toHaveLength(1);
    expect(children[0]!.type).toBe("group");
    if (children[0]!.type === "group") {
      expect(children[0]!.children).toHaveLength(3);
      expect(children[0]!.children.every((c) => c.type === "path")).toBe(true);
    }
    expect(selection.ids).toEqual([children[0]!.id]);
  });

  it("disables Pathfinder buttons when fewer than 2 shapes are selected", () => {
    const doc = createDocument({ name: "PF" });
    const a = createRect({ width: 20, height: 20 });
    doc.layers[0]!.children.push(a);

    const store = new FakeDocStore(doc);
    const selection = new Selection();
    selection.set([a.id]);

    render(
      <DocStoreContext.Provider value={store as unknown as DocStore}>
        <AlignSection selection={selection} />
      </DocStoreContext.Provider>,
    );

    expect((screen.getByRole("button", { name: "Unir figuras" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Restar (Menos frente)" }) as HTMLButtonElement).disabled).toBe(true);
  });
});
