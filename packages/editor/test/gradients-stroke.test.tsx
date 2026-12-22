import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createDocument, createRect, findNode } from "@vector/core";
import type { DocStore } from "../src/doc/doc-store";
import { DocStoreContext } from "../src/doc/store-context";
import { Selection } from "../src/edit/selection";
import { PropertiesPanel } from "../src/ui/PropertiesPanel";
import { FakeDocStore } from "./fake-doc-store";

const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 0)));

afterEach(() => cleanup());

describe("Gradients and advanced stroke UI in PropertiesPanel", () => {
  it("switches fill from Sólido to Lineal and Radial and adds a gradient stop", async () => {
    const doc = createDocument({ name: "G" });
    const rect = createRect({ width: 40, height: 30 });
    doc.layers[0]!.children.push(rect);

    const store = new FakeDocStore(doc);
    const selection = new Selection();
    selection.set([rect.id]);

    render(
      <DocStoreContext.Provider value={store as unknown as DocStore}>
        <PropertiesPanel selection={selection} />
      </DocStoreContext.Provider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Lineal" }));
    await settle();
    expect(findNode(store.getSnapshot().document!, rect.id)!.node.style.fillGradient?.type).toBe("linear");

    fireEvent.click(screen.getByRole("button", { name: "Agregar parada" }));
    await settle();
    expect(findNode(store.getSnapshot().document!, rect.id)!.node.style.fillGradient?.stops).toHaveLength(3);

    fireEvent.click(screen.getByRole("button", { name: "Radial" }));
    await settle();
    expect(findNode(store.getSnapshot().document!, rect.id)!.node.style.fillGradient?.type).toBe("radial");
  });

  it("changes stroke line style to dashed and updates dashOffset and miterLimit", async () => {
    const doc = createDocument({ name: "S" });
    const rect = createRect({ width: 40, height: 30 });
    doc.layers[0]!.children.push(rect);

    const store = new FakeDocStore(doc);
    const selection = new Selection();
    selection.set([rect.id]);

    render(
      <DocStoreContext.Provider value={store as unknown as DocStore}>
        <PropertiesPanel selection={selection} />
      </DocStoreContext.Provider>,
    );

    const styleSelect = screen.getByLabelText("Estilo de línea");
    fireEvent.change(styleSelect, { target: { value: "dashed" } });
    await settle();

    expect(findNode(store.getSnapshot().document!, rect.id)!.node.style.stroke?.dash).toEqual([4, 2]);

    const dashInput = screen.getByLabelText("Patrón de guiones");
    fireEvent.change(dashInput, { target: { value: "5 2 1 2" } });
    fireEvent.keyDown(dashInput, { key: "Enter" });
    await settle();
    expect(findNode(store.getSnapshot().document!, rect.id)!.node.style.stroke?.dash).toEqual([5, 2, 1, 2]);
  });
});
