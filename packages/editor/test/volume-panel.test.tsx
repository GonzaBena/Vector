import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createDocument, createIsoViewCommands, createRect, findNode, type GroupNode, type RectNode, type SceneNode } from "@vector/core";
import type { DocStore } from "../src/doc/doc-store";
import { DocStoreContext } from "../src/doc/store-context";
import { Selection } from "../src/edit/selection";
import { VolumePanel } from "../src/ui/VolumePanel";
import { FakeDocStore } from "./fake-doc-store";

afterEach(cleanup);

function setup(nodes: SceneNode[], selected: string[]) {
  const doc = createDocument({ width: 200, height: 100 });
  doc.layers[0]!.children = nodes;
  doc.variables = [{ name: "alto", type: "number", value: 30 }];
  const store = new FakeDocStore(doc);
  const selection = new Selection();
  selection.set(selected);
  render(
    <DocStoreContext.Provider value={store as unknown as DocStore}>
      <VolumePanel selection={selection} />
    </DocStoreContext.Provider>,
  );
  return { store, selection };
}
const rect = (store: FakeDocStore, id: string) => findNode(store.doc, id)!.node as RectNode;
const type = (label: string, text: string) => {
  const field = screen.getByRole("textbox", { name: label });
  fireEvent.focus(field);
  fireEvent.change(field, { target: { value: text } });
  fireEvent.keyDown(field, { key: "Enter" });
};

describe("Volumen section", () => {
  it("sets height and elevation, and drops the volume when both are 0", async () => {
    const r = createRect({ width: 20, height: 20 });
    const { store } = setup([r], [r.id]);
    type("Altura", "2,5 cm");
    await waitFor(() => expect(rect(store, r.id).extrude).toEqual({ height: 25, base: 0 }));
    type("Elevación", "4");
    await waitFor(() => expect(rect(store, r.id).extrude).toEqual({ height: 25, base: 4 }));
    type("Altura", "0");
    await waitFor(() => expect(rect(store, r.id).extrude?.height).toBe(0));
    type("Elevación", "0");
    await waitFor(() => expect(rect(store, r.id).extrude).toBeUndefined());
  });

  it("the slider previews while dragged and sends one edit on release", async () => {
    const r = createRect({ width: 20, height: 20 });
    const { store } = setup([r], [r.id]);
    const slider = screen.getByLabelText("Deslizador de altura");
    fireEvent.input(slider, { target: { value: "40" } });
    expect(store.execs).toHaveLength(0);
    expect((findNode(store.displayDocument, r.id)!.node as RectNode).extrude).toEqual({ height: 40, base: 0 });
    slider.dispatchEvent(new Event("change", { bubbles: true }));
    await waitFor(() => expect(store.execs).toHaveLength(1));
    expect(rect(store, r.id).extrude).toEqual({ height: 40, base: 0 });
  });

  it("binds the height to a number variable", async () => {
    const r = createRect({ width: 20, height: 20 });
    const { store } = setup([r], [r.id]);
    fireEvent.click(screen.getByRole("button", { name: "Vincular altura" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "alto" }));
    await waitFor(() => expect(rect(store, r.id).bindings).toEqual([{ property: "extrude.height", variable: "alto" }]));
    expect(screen.getByText("{{alto}}")).toBeTruthy();
  });

  it("creates the view, selects it and changes how it is seen", async () => {
    const r = createRect({ width: 20, height: 20, extrude: { height: 10, base: 0 } });
    const { store, selection } = setup([r], [r.id]);
    fireEvent.click(screen.getByRole("button", { name: "Crear vista isométrica" }));
    await waitFor(() => expect(selection.ids).not.toEqual([r.id]));
    const view = () => (findNode(store.doc, selection.ids[0]!)!.node as GroupNode).isoView;
    expect(view()).toEqual({ sourceIds: [r.id], corner: "se", scale: 1, shading: "soft" });

    fireEvent.click(await screen.findByRole("button", { name: "Ver desde arriba a la izquierda" }));
    await waitFor(() => expect(view()?.corner).toBe("nw"));
    type("Escala de la vista", "150");
    await waitFor(() => expect(view()?.scale).toBe(1.5));
    fireEvent.change(screen.getByLabelText("Sombreado"), { target: { value: "none" } });
    await waitFor(() => expect(view()?.shading).toBe("none"));
    fireEvent.click(screen.getByRole("button", { name: "Desvincular" }));
    await waitFor(() => expect(view()).toBeUndefined());
  });

  it("Expandir leaves the faces directly in the group", async () => {
    const r = createRect({ width: 20, height: 20, extrude: { height: 10, base: 0 } });
    const doc = createDocument();
    doc.layers[0]!.children = [r];
    const made = createIsoViewCommands(doc, [r.id]);
    const group = (made.commands[0] as { node: SceneNode }).node;
    const { store } = setup([r, group], [group.id]);
    fireEvent.click(screen.getByRole("button", { name: "Expandir" }));
    await waitFor(() => expect((findNode(store.doc, group.id)!.node as GroupNode).children.map((c) => c.type)).toEqual(["path", "path", "path"]));
  });
});
