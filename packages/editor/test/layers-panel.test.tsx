import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import {
  createDocument,
  createEllipse,
  createGroup,
  createLayer,
  createRect,
  createText,
  type VectorDocument,
} from "@vector/core";
import type { DocStore } from "../src/doc/doc-store";
import { DocStoreContext } from "../src/doc/store-context";
import { Selection } from "../src/edit/selection";
import { LayersPanel } from "../src/ui/LayersPanel";
import { PropertiesPanel } from "../src/ui/PropertiesPanel";
import { FakeDocStore } from "./fake-doc-store";

afterEach(cleanup);

const at = (x: number, y: number) => ({ x, y, rotation: 0, scaleX: 1, scaleY: 1 });

/** Arte (fondo, foto, nombre) under Troquel (corte), as layers 0 and 1. */
function sample() {
  const doc = createDocument();
  const arte = doc.layers[0]!;
  arte.name = "Arte";
  const fondo = createRect({ name: "fondo-frente" });
  const foto = createGroup([createRect({ name: "foto" })], { name: "foto-frente", clip: true });
  const nombre = createText({ name: "nombre", transform: at(10, 10) });
  const sinNombre = createEllipse({ transform: at(30, 30) });
  arte.children = [fondo, foto, nombre, sinNombre];
  const troquel = createLayer("Troquel");
  const corte = createRect({ name: "corte" });
  troquel.children = [corte];
  doc.layers.push(troquel);
  return { doc, arte, troquel, fondo, foto, nombre, sinNombre, corte };
}

function setup(doc: VectorDocument) {
  const store = new FakeDocStore(doc);
  const selection = new Selection();
  // As App does: every new document prunes the selection.
  store.subscribe(() => selection.prune(store.doc));
  render(
    <DocStoreContext.Provider value={store as unknown as DocStore}>
      <PropertiesPanel selection={selection} />
      <LayersPanel selection={selection} />
    </DocStoreContext.Provider>,
  );
  return { store, selection };
}

const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 0)));

/** The panel's rows, as "name kind" text without the toggles' labels. */
const rows = () =>
  screen.getAllByRole("treeitem").map((li) => {
    const name = li.querySelector(".name")!.textContent;
    const meta = li.querySelector(".meta")?.textContent;
    return meta ? `${name} · ${meta}` : name;
  });
const row = (name: string) => screen.getAllByRole("treeitem").find((li) => li.querySelector(".name")!.textContent === name)!;

describe("layers panel", () => {
  it("lists the layers front to back, each one's children last to first, with the kind on the right", () => {
    const s = sample();
    setup(s.doc);
    expect(rows()).toEqual([
      "Troquel",
      "corte · rect",
      "Arte",
      "elipse · elipse",
      "nombre · texto",
      "foto-frente · recorte",
      "fondo-frente · rect",
    ]);
  });

  it("groups start folded; the triangle unfolds them, and folds a layer (which then shows its count)", () => {
    const s = sample();
    setup(s.doc);
    fireEvent.click(within(row("foto-frente")).getByRole("button", { name: "Desplegar" }));
    expect(rows()).toContain("foto · rect");
    fireEvent.click(within(row("Arte")).getByRole("button", { name: "Plegar" }));
    expect(rows()).toEqual(["Troquel", "corte · rect", "Arte · 4"]);
  });

  it("the eye of a layer sends one updateLayer {visible:false} labelled Visibilidad", async () => {
    const s = sample();
    const { store } = setup(s.doc);
    fireEvent.click(within(row("Arte")).getByRole("button", { name: "Ocultar" }));
    await settle();
    expect(store.execs).toEqual([{ label: "Visibilidad", commands: [{ type: "updateLayer", id: s.arte.id, patch: { visible: false } }] }]);
    expect(within(row("Arte")).getByRole("button", { name: "Mostrar" })).toBeTruthy();
  });

  it("the lock of an object sends one updateNode {locked:true} labelled Bloqueo, and does not select it", async () => {
    const s = sample();
    const { store, selection } = setup(s.doc);
    fireEvent.click(within(row("nombre")).getByRole("button", { name: "Bloquear" }));
    await settle();
    expect(store.execs).toEqual([{ label: "Bloqueo", commands: [{ type: "updateNode", id: s.nombre.id, patch: { locked: true } }] }]);
    expect(selection.ids).toEqual([]);
  });

  it("click selects, Shift adds; a locked object is not selected; the row is painted selected", () => {
    const s = sample();
    s.corte.locked = true;
    const { selection } = setup(s.doc);
    fireEvent.click(row("fondo-frente"));
    expect(selection.ids).toEqual([s.fondo.id]);
    fireEvent.click(row("nombre"), { shiftKey: true });
    expect(selection.ids).toEqual([s.fondo.id, s.nombre.id]);
    expect(row("nombre").getAttribute("aria-selected")).toBe("true");
    expect(row("nombre").classList.contains("selected")).toBe(true);
    fireEvent.click(row("corte"));
    expect(selection.ids).toEqual([s.fondo.id, s.nombre.id]);
    fireEvent.click(row("fondo-frente"));
    expect(selection.ids).toEqual([s.fondo.id]);
  });

  it("clicking a layer makes it the active one", () => {
    const s = sample();
    const { selection } = setup(s.doc);
    fireEvent.click(row("fondo-frente"));
    fireEvent.click(row("Troquel"));
    expect(selection.ids).toEqual([]);
    expect(selection.activeLayer(s.doc)).toBe(s.troquel.id);
    expect(row("Troquel").classList.contains("selected")).toBe(true);
  });

  it("double click renames: typing badge-numero and Enter sends updateNode {name} labelled Renombrar", async () => {
    const s = sample();
    const { store } = setup(s.doc);
    fireEvent.doubleClick(row("foto-frente"));
    const field = screen.getByRole("textbox", { name: "Nombre" });
    expect(document.activeElement).toBe(field);
    fireEvent.change(field, { target: { value: "badge-numero" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await settle();
    expect(store.execs).toEqual([{ label: "Renombrar", commands: [{ type: "updateNode", id: s.foto.id, patch: { name: "badge-numero" } }] }]);
    expect(screen.queryByRole("textbox", { name: "Nombre" })).toBeNull();
    expect(rows()).toContain("badge-numero · recorte");
  });

  it("Esc cancels a rename; a layer renames with updateLayer", async () => {
    const s = sample();
    const { store } = setup(s.doc);
    fireEvent.doubleClick(row("fondo-frente"));
    let field = screen.getByRole("textbox", { name: "Nombre" });
    fireEvent.change(field, { target: { value: "otro" } });
    fireEvent.keyDown(field, { key: "Escape" });
    await settle();
    expect(screen.queryByRole("textbox", { name: "Nombre" })).toBeNull();
    expect(store.execs).toEqual([]);
    fireEvent.doubleClick(row("Troquel"));
    field = screen.getByRole("textbox", { name: "Nombre" });
    fireEvent.change(field, { target: { value: "Corte" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await settle();
    expect(store.execs).toEqual([{ label: "Renombrar", commands: [{ type: "updateLayer", id: s.troquel.id, patch: { name: "Corte" } }] }]);
  });

  it("+ Capa creates Capa 3 just above the active layer and makes it active", async () => {
    const s = sample();
    const { store, selection } = setup(s.doc);
    fireEvent.click(row("Arte"));
    fireEvent.click(screen.getByRole("button", { name: "+ Capa" }));
    await settle();
    expect(store.execs).toHaveLength(1);
    const [cmd] = store.execs[0]!.commands;
    expect(store.execs[0]!.label).toBe("Nueva capa");
    expect(cmd).toMatchObject({ type: "createLayer", index: 1, layer: { name: "Capa 3", children: [] } });
    expect(store.doc.layers.map((l) => l.name)).toEqual(["Arte", "Capa 3", "Troquel"]);
    expect(selection.activeLayer(store.doc)).toBe(store.doc.layers[1]!.id);
  });

  it("deleting an empty layer needs no confirmation", async () => {
    const doc = createDocument();
    doc.layers.push(createLayer("Vacía"));
    const { store } = setup(doc);
    fireEvent.click(within(row("Vacía")).getByRole("button", { name: "Eliminar capa" }));
    await settle();
    expect(store.execs).toEqual([{ label: "Eliminar capa", commands: [{ type: "deleteLayer", id: doc.layers[1]!.id }] }]);
  });

  it("deleting a layer with objects asks first, then deletes its children and the layer in one exec", async () => {
    const s = sample();
    const { store } = setup(s.doc);
    fireEvent.click(within(row("Troquel")).getByRole("button", { name: "Eliminar capa" }));
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toContain("Troquel");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancelar" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(store.execs).toEqual([]);
    fireEvent.click(within(row("Troquel")).getByRole("button", { name: "Eliminar capa" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Eliminar" }));
    await settle();
    expect(store.execs).toEqual([
      {
        label: "Eliminar capa",
        commands: [
          { type: "deleteNode", id: s.corte.id },
          { type: "deleteLayer", id: s.troquel.id },
        ],
      },
    ]);
    expect(rows()[0]).toBe("Arte");
  });

  it("a locked layer cannot be deleted: its button is disabled with the reason as tooltip", () => {
    const s = sample();
    s.troquel.locked = true;
    const { store } = setup(s.doc);
    const button = within(row("Troquel")).getByRole("button", { name: "Eliminar capa" });
    expect(button).toHaveProperty("disabled", true);
    expect(button.getAttribute("title")).toBe("Desbloqueá la capa para eliminarla");
    fireEvent.click(button);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(store.execs).toEqual([]);
    expect(within(row("Arte")).getByRole("button", { name: "Eliminar capa" })).toHaveProperty("disabled", false);
  });

  it("a layer locked while its delete is being confirmed is not deleted", async () => {
    const s = sample();
    const { store } = setup(s.doc);
    fireEvent.click(within(row("Troquel")).getByRole("button", { name: "Eliminar capa" }));
    act(() => store.setDocument({ ...store.doc, layers: store.doc.layers.map((l) => (l.id === s.troquel.id ? { ...l, locked: true } : l)) }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Eliminar" }));
    await settle();
    expect(store.doc.layers.map((l) => l.name)).toEqual(["Arte", "Troquel"]);
    expect(store.execs.flatMap((e) => e.commands)).toEqual([]);
  });

  it("follows document changes made elsewhere (an MCP edit)", () => {
    const s = sample();
    const { store } = setup(s.doc);
    const next = structuredClone(store.doc);
    next.layers[1]!.name = "Troquel MCP";
    act(() => store.setDocument(next));
    expect(rows()[0]).toBe("Troquel MCP");
  });

  it("hiding a selected object with its eye keeps it selected, with its properties shown", async () => {
    const s = sample();
    const { selection } = setup(s.doc);
    fireEvent.click(row("fondo-frente"));
    expect(screen.getByRole("group", { name: "Relleno" })).toBeTruthy();
    fireEvent.click(within(row("fondo-frente")).getByRole("button", { name: "Ocultar" }));
    await settle();
    expect(selection.ids).toEqual([s.fondo.id]);
    expect(row("fondo-frente").classList.contains("selected")).toBe(true);
    expect(screen.getByRole("group", { name: "Relleno" })).toBeTruthy();
  });

  it("hiding the layer of a selected object keeps it selected", async () => {
    const s = sample();
    const { selection } = setup(s.doc);
    fireEvent.click(row("fondo-frente"));
    fireEvent.click(within(row("Arte")).getByRole("button", { name: "Ocultar" }));
    await settle();
    expect(selection.ids).toEqual([s.fondo.id]);
  });

  it("clicking a hidden object's row selects it", () => {
    const s = sample();
    s.nombre.visible = false;
    const { selection } = setup(s.doc);
    fireEvent.click(row("nombre"));
    expect(selection.ids).toEqual([s.nombre.id]);
  });

  it("locking a selected object deselects it", async () => {
    const s = sample();
    const { selection } = setup(s.doc);
    fireEvent.click(row("fondo-frente"));
    fireEvent.click(within(row("fondo-frente")).getByRole("button", { name: "Bloquear" }));
    await settle();
    expect(selection.ids).toEqual([]);
  });
});

