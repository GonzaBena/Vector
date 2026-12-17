import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createDocument, createGroup, createLayer, createRect, type VectorDocument } from "@vector/core";
import type { DocStore } from "../src/doc/doc-store";
import { DocStoreContext } from "../src/doc/store-context";
import { Selection } from "../src/edit/selection";
import { LayersPanel } from "../src/ui/LayersPanel";
import { FakeDocStore } from "./fake-doc-store";

afterEach(cleanup);

function setup(doc: VectorDocument) {
  const store = new FakeDocStore(doc);
  const selection = new Selection();
  store.subscribe(() => selection.prune(store.doc));
  render(
    <DocStoreContext.Provider value={store as unknown as DocStore}>
      <LayersPanel selection={selection} />
    </DocStoreContext.Provider>,
  );
  return { store };
}

const row = (name: string) => screen.getAllByRole("treeitem").find((li) => li.querySelector(".name")!.textContent === name)!;
const menu = () => screen.getByRole("menu");

function sample() {
  const doc = createDocument();
  doc.layers[0]!.name = "Arte";
  const g = createGroup([createRect({ name: "foto" })], { name: "grupo" });
  const r = createRect({ name: "fondo" });
  doc.layers[0]!.children = [g, r];
  doc.layers.push(createLayer("Troquel"));
  return { doc, g, r };
}

function pickColor(rowName: string, color: string) {
  fireEvent.contextMenu(row(rowName));
  fireEvent.click(within(menu()).getByRole("menuitem", { name: /Color de etiqueta/ }));
  fireEvent.click(within(screen.getAllByRole("menu").at(-1)!).getByRole("menuitem", { name: color }));
}

describe("label color in the layers panel", () => {
  it("tags a layer from its context menu, in one edit, and draws the tag on the row", async () => {
    const { doc } = sample();
    const { store } = setup(doc);
    pickColor("Arte", "Rojo");
    await waitFor(() => expect(store.execs).toHaveLength(1));
    expect(store.execs[0]!.commands).toEqual([{ type: "updateLayer", id: doc.layers[0]!.id, patch: { labelColor: "#e5484d" } }]);
    await act(() => new Promise<void>((r) => setTimeout(r, 0)));
    expect(row("Arte").getAttribute("data-label")).toBe("#e5484d");
  });

  it("tags a group, but its menu has no color for a plain object", async () => {
    const { doc, g } = sample();
    const { store } = setup(doc);
    pickColor("grupo", "Verde");
    await waitFor(() => expect(store.execs).toHaveLength(1));
    expect(store.execs[0]!.commands).toEqual([{ type: "updateNode", id: g.id, patch: { labelColor: "#30a46c" } }]);
    cleanup();
    setup(sample().doc);
    fireEvent.contextMenu(row("fondo"));
    expect(within(menu()).queryByRole("menuitem", { name: /Color de etiqueta/ })).toBeNull();
  });

  it("Ninguno removes the tag, and the current color is the checked one", async () => {
    const { doc } = sample();
    doc.layers[0]!.labelColor = "#3e63dd";
    const { store } = setup(doc);
    fireEvent.contextMenu(row("Arte"));
    fireEvent.click(within(menu()).getByRole("menuitem", { name: /Color de etiqueta/ }));
    const sub = screen.getAllByRole("menu").at(-1)!;
    expect(within(sub).getByRole("menuitem", { name: /Azul/ }).textContent).toContain("✓");
    expect(within(sub).getByRole("menuitem", { name: /Rojo/ }).textContent).not.toContain("✓");
    fireEvent.click(within(sub).getByRole("menuitem", { name: /Ninguno/ }));
    await waitFor(() => expect(store.execs).toHaveLength(1));
    expect(store.execs[0]!.commands).toEqual([{ type: "updateLayer", id: doc.layers[0]!.id, patch: { labelColor: null } }]);
  });

  it("a locked layer can still be tagged (it is not an edit of its content)", async () => {
    const { doc } = sample();
    doc.layers[0]!.locked = true;
    const { store } = setup(doc);
    pickColor("Arte", "Azul");
    await waitFor(() => expect(store.execs).toHaveLength(1));
  });

  it("clicking the layer color dot opens the inline color swatch popover and applies the color", async () => {
    const { doc } = sample();
    const { store } = setup(doc);
    fireEvent.click(within(row("Arte")).getByRole("button", { name: "Color de etiqueta de Arte" }));
    const pop = screen.getByRole("dialog", { name: "Color de etiqueta" });
    fireEvent.click(within(pop).getByRole("button", { name: "Cian" }));
    await waitFor(() => expect(store.execs).toHaveLength(1));
    expect(store.execs[0]!.commands).toEqual([{ type: "updateLayer", id: doc.layers[0]!.id, patch: { labelColor: "#00a2c7" } }]);
    expect(screen.queryByRole("dialog", { name: "Color de etiqueta" })).toBeNull();
  });
});
