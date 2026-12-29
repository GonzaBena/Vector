import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createDocument, createRect, findNode, type SceneNode, type VectorDocument } from "@vector/core";
import type { DocStore } from "../src/doc/doc-store";
import { DocStoreContext } from "../src/doc/store-context";
import { Selection } from "../src/edit/selection";
import { LayersPanel } from "../src/ui/LayersPanel";
import { TransparencyPanel } from "../src/ui/TransparencyPanel";
import { ViewContext, ViewState } from "../src/view/view-state";
import { FakeDocStore } from "./fake-doc-store";

afterEach(cleanup);

function setup(nodes: SceneNode[], selected: string[]) {
  const doc: VectorDocument = createDocument({ width: 200, height: 100 });
  doc.layers[0]!.children = nodes;
  const store = new FakeDocStore(doc);
  const selection = new Selection();
  selection.set(selected);
  const view = new ViewState();
  render(
    <ViewContext.Provider value={view}>
      <DocStoreContext.Provider value={store as unknown as DocStore}>
        <LayersPanel selection={selection} />
        <TransparencyPanel selection={selection} />
      </DocStoreContext.Provider>
    </ViewContext.Provider>,
  );
  return { store, selection };
}

describe("Blend Modes UI (PropertiesPanel + LayersPanel)", () => {
  it("changes a selected node's blendMode from PropertiesPanel and shows a badge in LayersPanel", async () => {
    const r = createRect({ width: 20, height: 20 });
    const { store } = setup([r], [r.id]);

    const propSelect = screen.getByLabelText("Modo de fusión") as HTMLSelectElement;
    expect(propSelect.value).toBe("normal");
    fireEvent.change(propSelect, { target: { value: "multiply" } });

    await waitFor(() => expect(findNode(store.doc, r.id)!.node.blendMode).toBe("multiply"));
    expect(screen.getAllByText("Multiplicar").length).toBeGreaterThanOrEqual(2);
    expect(document.querySelector(".layer-blend-badge")?.textContent).toBe("Multiplicar");
  });

  it("shows Mixto when selected nodes have different blend modes and applies one edit to all", async () => {
    const a = createRect({ blendMode: "multiply" });
    const b = createRect({ blendMode: "screen" });
    const { store } = setup([a, b], [a.id, b.id]);

    const propSelect = screen.getByLabelText("Modo de fusión") as HTMLSelectElement;
    expect(propSelect.value).toBe("__mixed__");
    fireEvent.change(propSelect, { target: { value: "difference" } });

    await waitFor(() => {
      expect(findNode(store.doc, a.id)!.node.blendMode).toBe("difference");
      expect(findNode(store.doc, b.id)!.node.blendMode).toBe("difference");
    });
  });

  it("edits a layer's blendMode from the LayersPanel bar when no nodes are selected", async () => {
    const r = createRect();
    const { store } = setup([r], []);

    const layerSelect = screen.getByLabelText("Modo de fusión de capa") as HTMLSelectElement;
    expect(layerSelect.value).toBe("normal");
    fireEvent.change(layerSelect, { target: { value: "overlay" } });

    await waitFor(() => expect(store.doc.layers[0]!.blendMode).toBe("overlay"));
    expect(document.querySelector(".layer-blend-badge")?.textContent).toBe("Superponer");

    // Resetting back to normal unsets blendMode cleanly.
    fireEvent.change(layerSelect, { target: { value: "normal" } });
    await waitFor(() => expect(store.doc.layers[0]!.blendMode).toBeUndefined());
  });
});
