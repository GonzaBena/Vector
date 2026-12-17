import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { createDocument, createGroup, createRect, createText, rgb, type SceneNode, type Variable, type VectorDocument } from "@vector/core";
import type { FileFlows } from "../src/actions/file";
import { actionGuards } from "../src/actions/registry";
import type { DocStore } from "../src/doc/doc-store";
import { DocStoreContext } from "../src/doc/store-context";
import { Selection } from "../src/edit/selection";
import { measureFrame } from "../src/tools/types";
import { PropertiesPanel } from "../src/ui/PropertiesPanel";
import { VariablesPanel } from "../src/ui/VariablesPanel";
import { FakeDocStore } from "./fake-doc-store";

afterEach(() => {
  cleanup();
  actionGuards.clear();
});

const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 0)));

const VARS: Variable[] = [
  { name: "fondo", type: "color", value: rgb(200, 30, 40) },
  { name: "numero", type: "text", value: "07" },
  { name: "ancho", type: "number", value: 2 },
  { name: "foto", type: "image", value: "img1" },
];

function setup(nodes: SceneNode[], ids: string[] = [], variables: Variable[] = VARS) {
  const doc: VectorDocument = createDocument();
  doc.layers[0]!.children = nodes;
  doc.variables = variables;
  doc.assets = { img1: { id: "img1", kind: "image", mime: "image/png", path: "a.png", name: "a.png", width: 4, height: 3 } };
  const store = new FakeDocStore(doc);
  const selection = new Selection();
  selection.set(ids);
  const flows = { show: vi.fn() };
  render(
    <DocStoreContext.Provider value={store as unknown as DocStore}>
      <PropertiesPanel selection={selection} measure={{ current: measureFrame }} />
      <VariablesPanel flows={flows as unknown as FileFlows} selection={selection} />
    </DocStoreContext.Provider>,
  );
  return { store, selection, flows };
}

const addButton = () => screen.getByRole("button", { name: "Agregar" }) as HTMLButtonElement;
const nameInput = () => screen.getByRole("textbox", { name: "Nombre de la variable" });

describe("variables panel: add", () => {
  it("validates the name while typing and gives the reason", () => {
    setup([]);
    fireEvent.click(screen.getByRole("button", { name: "+ Variable" }));
    const cases: [string, string][] = [
      ["Número", "solo minúsculas, números y _; empieza con letra"],
      ["1x", "solo minúsculas, números y _; empieza con letra"],
      ["con espacio", "solo minúsculas, números y _; empieza con letra"],
      ["fondo", "ya existe"],
    ];
    for (const [name, reason] of cases) {
      fireEvent.change(nameInput(), { target: { value: name } });
      expect(addButton().disabled).toBe(true);
      expect(screen.getByText(reason)).toBeTruthy();
    }
    fireEvent.change(nameInput(), { target: { value: "fondo_2" } });
    expect(addButton().disabled).toBe(false);
  });

  it("adds a variable with its initial value in one exec", async () => {
    const { store } = setup([]);
    fireEvent.click(screen.getByRole("button", { name: "+ Variable" }));
    fireEvent.change(nameInput(), { target: { value: "titulo" } });
    fireEvent.click(addButton());
    await settle();
    expect(store.execs).toEqual([
      { commands: [{ type: "addVariable", variable: { name: "titulo", type: "text", value: "" } }], label: "Agregar variable" },
    ]);
  });

  it("an image variable needs a chosen image, and Importar imagen… opens the browser for images", () => {
    const { flows } = setup([]);
    fireEvent.click(screen.getByRole("button", { name: "+ Variable" }));
    fireEvent.change(nameInput(), { target: { value: "retrato" } });
    fireEvent.click(screen.getByRole("radio", { name: "Imagen" }));
    expect(addButton().disabled).toBe(true);
    fireEvent.click(within(screen.getByRole("dialog", { name: "Nueva variable" })).getByRole("button", { name: "Importar imagen…" }));
    expect(flows.show).toHaveBeenCalledWith({ kind: "import", pickImage: expect.any(Function) });
    fireEvent.change(screen.getByRole("combobox", { name: "Imagen inicial" }), { target: { value: "img1" } });
    expect(addButton().disabled).toBe(false);
  });
});

describe("variables panel: edit", () => {
  it("lists each variable in a single row (name, type, edit pen, remove cross) and edits a number via modal", async () => {
    const { store } = setup([]);
    fireEvent.click(screen.getByRole("button", { name: "Editar variable ancho" }));
    const dialog = screen.getByRole("dialog", { name: "Editar variable" });
    const f = within(dialog).getByRole("textbox", { name: "Valor de ancho" });
    fireEvent.focus(f);
    fireEvent.change(f, { target: { value: "5" } });
    fireEvent.keyDown(f, { key: "Enter" });
    await settle();
    expect(store.execs).toEqual([{ commands: [{ type: "setVariable", name: "ancho", value: 5 }], label: "Variable" }]);
    expect(screen.queryByRole("dialog", { name: "Editar variable" })).toBeNull();
  });

  it("renames via the edit modal (or double click) in one exec and keeps the bindings", async () => {
    const r = createRect({ bindings: [{ property: "style.fill", variable: "fondo" }] });
    const { store } = setup([r]);
    fireEvent.doubleClick(screen.getByText("fondo", { selector: ".var-name" }));
    const dialog = screen.getByRole("dialog", { name: "Editar variable" });
    const input = within(dialog).getByRole("textbox", { name: "Renombrar fondo" });
    fireEvent.change(input, { target: { value: "color_1" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Guardar" }));
    await settle();
    expect(store.execs).toHaveLength(1);
    expect(store.execs[0]!.label).toBe("Renombrar variable");
    expect(store.doc.variables.map((v) => v.name)).toEqual(["color_1", "numero", "ancho", "foto"]);
    expect(store.doc.layers[0]!.children[0]!.bindings).toEqual([{ property: "style.fill", variable: "color_1" }]);
  });

  it("shows usage count inside the edit modal and clicking it selects the bound objects", () => {
    const a = createRect({ bindings: [{ property: "style.fill", variable: "fondo" }] });
    const b = createText({ content: "#{{numero}}" });
    const c = createRect({ locked: true, bindings: [{ property: "style.fill", variable: "fondo" }] });
    const { selection } = setup([a, b, c]);
    fireEvent.click(screen.getByRole("button", { name: "Editar variable fondo" }));
    const dialog = screen.getByRole("dialog", { name: "Editar variable" });
    const usage = within(dialog).getByRole("button", { name: "Usada en 2 objetos" });
    fireEvent.click(usage);
    expect(selection.ids).toEqual([a.id]);
    expect(screen.queryByRole("dialog", { name: "Editar variable" })).toBeNull();
  });
});

describe("variables panel: remove", () => {
  it("asks before removing a variable that 2 objects use", async () => {
    const a = createRect({ bindings: [{ property: "style.fill", variable: "fondo" }] });
    const b = createRect({ bindings: [{ property: "style.fill", variable: "fondo" }] });
    const { store } = setup([a, b]);
    fireEvent.click(screen.getByRole("button", { name: "Eliminar variable fondo" }));
    expect(screen.getByText(/La usan 2 objetos\. Van a quedar con su valor actual\./)).toBeTruthy();
    expect(store.execs).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Eliminar" }));
    await settle();
    expect(store.execs).toHaveLength(1);
    expect(store.execs[0]!.label).toBe("Eliminar variable");
    expect(store.doc.variables.map((v) => v.name)).not.toContain("fondo");
    expect(store.doc.layers[0]!.children[0]!.style.fill).toEqual(rgb(200, 30, 40));
    expect(store.doc.layers[0]!.children[0]!.bindings).toEqual([]);
  });

  it("removes an unused variable without asking", async () => {
    const { store } = setup([]);
    fireEvent.click(screen.getByRole("button", { name: "Eliminar variable ancho" }));
    await settle();
    expect(store.execs).toHaveLength(1);
  });
});

describe("bindings in the properties panel", () => {
  it("binding the fill of a rect sends the binding and shows the {{fondo}} chip", async () => {
    const r = createRect();
    const { store } = setup([r], [r.id]);
    fireEvent.click(screen.getByRole("button", { name: "Vincular relleno" }));
    // Only the color variables are offered.
    const menu = screen.getByRole("menu", { name: "Variables para relleno" });
    expect(within(menu).getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["fondo", "Quitar vínculo"]);
    fireEvent.click(within(menu).getByRole("menuitem", { name: "fondo" }));
    await settle();
    expect(store.execs).toEqual([
      { commands: [{ type: "updateNode", id: r.id, patch: { bindings: [{ property: "style.fill", variable: "fondo" }] } }], label: "Vincular" },
    ]);
    const group = screen.getByRole("group", { name: "Relleno" });
    expect(within(group).getByText("{{fondo}}")).toBeTruthy();
    // Read-only: no hex field while it is bound.
    expect(within(group).queryByRole("textbox")).toBeNull();
  });

  it("Quitar vínculo unbinds", async () => {
    const r = createRect({ bindings: [{ property: "opacity", variable: "ancho" }] });
    const { store } = setup([r], [r.id]);
    fireEvent.click(screen.getByRole("button", { name: "Vincular opacidad" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Quitar vínculo" }));
    await settle();
    expect(store.execs).toEqual([{ commands: [{ type: "updateNode", id: r.id, patch: { bindings: [] } }], label: "Desvincular" }]);
  });

  it("with some objects bound and some not, shows mixto and stays read-only", () => {
    const a = createRect({ bindings: [{ property: "style.fill", variable: "fondo" }] });
    const b = createRect();
    setup([a, b], [a.id, b.id]);
    const group = screen.getByRole("group", { name: "Relleno" });
    expect(within(group).getByText("mixto")).toBeTruthy();
    expect(within(group).queryByRole("textbox")).toBeNull();
  });

  it("waits for the action guards before sending", async () => {
    const r = createRect();
    let release!: () => void;
    // A real guard answers the same pending promise to every caller.
    const gate = new Promise<void>((res) => (release = res));
    actionGuards.add(() => gate);
    const { store } = setup([r], [r.id]);
    fireEvent.click(screen.getByRole("button", { name: "Vincular radio" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "ancho" }));
    await settle();
    expect(store.execs).toHaveLength(0);
    release();
    await settle();
    expect(store.execs).toHaveLength(1);
  });
});

describe("bindings only reach nodes that have the property", () => {
  it("binding the fill of a rect and a group touches only the rect", async () => {
    const r = createRect();
    const g = createGroup([]);
    const { store } = setup([r, g], [r.id, g.id]);
    fireEvent.click(screen.getByRole("button", { name: "Vincular relleno" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "fondo" }));
    await settle();
    expect(store.execs).toHaveLength(1);
    expect(store.execs[0]!.commands.map((c) => (c as { id: string }).id)).toEqual([r.id]);
  });

  it("offers no stroke binding when no selected node has a stroke", () => {
    const r = createRect({ style: { fill: null, stroke: null } });
    setup([r], [r.id]);
    expect(screen.queryByRole("button", { name: "Vincular color del trazo" })).toBeNull();
    expect(screen.getByRole("button", { name: "Vincular relleno" })).toBeTruthy();
  });
});

describe("delete dialog", () => {
  it("Cancelar sends nothing", async () => {
    const a = createRect({ bindings: [{ property: "style.fill", variable: "fondo" }] });
    const { store } = setup([a]);
    fireEvent.click(screen.getByRole("button", { name: "Eliminar variable fondo" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    await settle();
    expect(store.execs).toHaveLength(0);
    expect(store.doc.variables.map((v) => v.name)).toContain("fondo");
  });
});

describe("insert variable in a text", () => {
  it("appends {{name}} to the selected text content", async () => {
    const t = createText({ content: "Hola " });
    const { store } = setup([t], [t.id]);
    fireEvent.change(screen.getByRole("combobox", { name: "Insertar variable" }), { target: { value: "numero" } });
    await settle();
    expect(store.execs).toEqual([
      { commands: [{ type: "updateNode", id: t.id, patch: { content: "Hola {{numero}}" } }], label: "Insertar variable" },
    ]);
  });

  it("uses the latest document content when inserting a variable after an external change", async () => {
    const t = createText({ content: "Hola" });
    const { store } = setup([t], [t.id]);
    // The document changes under the panel (an undo, an MCP edit).
    act(() => store.setDocument({ ...store.doc, layers: [{ ...store.doc.layers[0]!, children: [{ ...t, content: "Chau" }] }] }));
    fireEvent.change(screen.getByRole("combobox", { name: "Insertar variable" }), { target: { value: "numero" } });
    await settle();
    expect((store.execs[0]!.commands[0] as unknown as { patch: { content: string } }).patch.content).toBe("Chau{{numero}}");
  });
});
