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

  it("click selects, Ctrl+click toggles, Shift+click selects a range; locked objects are skipped", () => {
    const s = sample();
    s.corte.locked = true;
    const { selection } = setup(s.doc);
    fireEvent.click(row("fondo-frente"));
    expect(selection.ids).toEqual([s.fondo.id]);
    fireEvent.click(row("nombre"), { ctrlKey: true });
    expect(selection.ids).toEqual([s.fondo.id, s.nombre.id]);
    expect(row("nombre").getAttribute("aria-selected")).toBe("true");
    expect(row("nombre").classList.contains("selected")).toBe(true);
    fireEvent.click(row("corte"));
    expect(selection.ids).toEqual([s.fondo.id, s.nombre.id]);
    // Shift+click selects the contiguous range (fondo-frente -> foto-frente -> nombre).
    fireEvent.click(row("fondo-frente"));
    fireEvent.click(row("nombre"), { shiftKey: true });
    expect(selection.ids).toEqual([s.nombre.id, s.foto.id, s.fondo.id]);
    fireEvent.click(row("fondo-frente"));
    expect(selection.ids).toEqual([s.fondo.id]);
  });

  it("multi-selects layers with Ctrl/Shift and deletes or groups them from the footer toolbar", async () => {
    const s = sample();
    const extra = createLayer("Extra");
    s.doc.layers.push(extra);
    const { store, selection } = setup(s.doc);

    // Select Arte and Troquel with Ctrl+click
    fireEvent.click(row("Arte"));
    fireEvent.click(row("Troquel"), { ctrlKey: true });
    expect(selection.pickedLayers).toEqual([s.arte.id, s.troquel.id]);
    expect(row("Arte").classList.contains("selected")).toBe(true);
    expect(row("Troquel").classList.contains("selected")).toBe(true);

    // Group the two selected layers via the footer action button
    fireEvent.click(screen.getByRole("button", { name: "Agrupar selección" }));
    await settle();
    expect(store.execs).toHaveLength(1);
    expect(store.execs[0]!.label).toBe("Agrupar capas");
    // Arte was merged/grouped into Troquel and removed; Extra stays intact
    expect(store.doc.layers.map((l) => l.name)).toEqual(["Troquel", "Extra"]);
    expect(selection.ids).toHaveLength(1);

    // Multi-select remaining two layers and delete them (confirmation because Troquel has objects)
    fireEvent.click(row("Troquel"));
    fireEvent.click(row("Extra"), { shiftKey: true });
    expect(selection.pickedLayers).toEqual([extra.id, s.troquel.id]);
    fireEvent.click(screen.getByRole("button", { name: "Eliminar selección" }));
    const dlg = screen.getByRole("dialog");
    expect(dlg.textContent).toContain("2 capas");
    fireEvent.click(within(dlg).getByRole("button", { name: "Eliminar" }));
    await settle();
    expect(store.doc.layers).toEqual([]);
  });

  it("groups and deletes multiple selected objects directly from the Layers footer toolbar", async () => {
    const s = sample();
    const { store, selection } = setup(s.doc);
    fireEvent.click(row("fondo-frente"));
    fireEvent.click(row("nombre"), { ctrlKey: true });
    fireEvent.click(screen.getByRole("button", { name: "Agrupar selección" }));
    await settle();
    expect(store.execs[0]!.label).toBe("Agrupar");
    expect(selection.ids).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "Eliminar selección" }));
    await settle();
    expect(store.execs[1]!.label).toBe("Eliminar");
    expect(selection.ids).toEqual([]);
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

  it("double clicking a layer opens Opciones de capa to edit name, label color, visibility and lock", async () => {
    const s = sample();
    const { store } = setup(s.doc);

    // Disclosure button renders a clear SVG chevron
    const twisty = within(row("Arte")).getByRole("button", { name: "Plegar" });
    expect(twisty.querySelector("svg")).toBeTruthy();

    // Double-click layer row opens the Layer Options modal
    fireEvent.doubleClick(row("Arte"));
    const dlg = screen.getByRole("dialog", { name: "Opciones de capa" });
    fireEvent.change(within(dlg).getByLabelText("Nombre"), { target: { value: "Ilustración" } });
    fireEvent.click(within(dlg).getByRole("button", { name: "Azul" }));
    fireEvent.click(within(dlg).getByLabelText("Visible"));
    fireEvent.click(within(dlg).getByLabelText("Bloqueada"));
    fireEvent.click(within(dlg).getByRole("button", { name: "Guardar" }));
    await settle();

    expect(screen.queryByRole("dialog", { name: "Opciones de capa" })).toBeNull();
    expect(store.execs).toEqual([
      {
        label: "Opciones de capa",
        commands: [
          {
            type: "updateLayer",
            id: s.arte.id,
            patch: { name: "Ilustración", labelColor: "#3e63dd", visible: false, locked: true },
          },
        ],
      },
    ]);
  });

  it("double clicking a group opens Opciones de grupo to edit name, label color, visibility and lock", async () => {
    const s = sample();
    const { store } = setup(s.doc);

    // Group color dot is directly visible without idle class
    const groupDot = within(row("foto-frente")).getByRole("button", { name: "Color de etiqueta de foto-frente" });
    expect(groupDot.classList.contains("idle")).toBe(false);

    // Double-click group row opens Opciones de grupo
    fireEvent.doubleClick(row("foto-frente"));
    const dlg = screen.getByRole("dialog", { name: "Opciones de grupo" });
    fireEvent.change(within(dlg).getByLabelText("Nombre"), { target: { value: "Portada" } });
    fireEvent.click(within(dlg).getByRole("button", { name: "Verde" }));
    fireEvent.click(within(dlg).getByLabelText("Visible"));
    fireEvent.click(within(dlg).getByLabelText("Bloqueado"));
    fireEvent.click(within(dlg).getByRole("button", { name: "Guardar" }));
    await settle();

    expect(screen.queryByRole("dialog", { name: "Opciones de grupo" })).toBeNull();
    expect(store.execs).toEqual([
      {
        label: "Opciones de grupo",
        commands: [
          {
            type: "updateNode",
            id: s.foto.id,
            patch: { name: "Portada", labelColor: "#30a46c", visible: false, locked: true },
          },
        ],
      },
    ]);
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

  describe("drag and drop reordering", () => {
    const ROW_H = 28;
    /** Assigns stacked 28px bounding rects to every visible treeitem row. */
    function layoutRows(): Map<string, DOMRect> {
      const rects = new Map<string, DOMRect>();
      screen.getAllByRole("treeitem").forEach((li, i) => {
        const top = i * ROW_H;
        const rect = {
          top,
          bottom: top + ROW_H,
          left: 0,
          right: 220,
          width: 220,
          height: ROW_H,
          x: 0,
          y: top,
          toJSON: () => ({}),
        } as DOMRect;
        li.getBoundingClientRect = () => rect;
        rects.set(li.querySelector(".name")!.textContent!, rect);
      });
      return rects;
    }

    function drag(fromName: string, toName: string, frac: number, opts?: { cancel?: boolean }) {
      const rects = layoutRows();
      const fromEl = row(fromName);
      const fromRect = rects.get(fromName)!;
      const toRect = rects.get(toName)!;
      const startY = fromRect.top + ROW_H / 2;
      const endY = toRect.top + ROW_H * frac;
      fireEvent.pointerDown(fromEl, { button: 0, pointerId: 1, clientX: 40, clientY: startY });
      // Cross the 4px threshold and land on the target fraction.
      fireEvent.pointerMove(window, { pointerId: 1, clientX: 40, clientY: endY });
      if (opts?.cancel) {
        fireEvent.keyDown(window, { key: "Escape" });
        fireEvent.pointerUp(window, { pointerId: 1, clientX: 40, clientY: endY });
        return;
      }
      fireEvent.pointerUp(window, { pointerId: 1, clientX: 40, clientY: endY });
    }

    it("drags a layer above another layer via moveLayer labelled Reordenar capa", async () => {
      const s = sample();
      const { store } = setup(s.doc);
      // Initial order: Arte (0), Troquel (1). Drag Arte onto upper half of Troquel.
      drag("Arte", "Troquel", 0.2);
      await settle();
      expect(store.execs).toEqual([{ label: "Reordenar capa", commands: [{ type: "moveLayer", id: s.arte.id, index: 1 }] }]);
      expect(store.doc.layers.map((l) => l.name)).toEqual(["Troquel", "Arte"]);
    });

    it("drags an object above another object in the same layer via reparentCommands", async () => {
      const s = sample();
      const { store } = setup(s.doc);
      // Arte children bottom-to-top: [fondo(0), foto(1), nombre(2), sinNombre(3)].
      // Drag fondo onto upper third of nombre -> should sit right above nombre (index 2 after move).
      drag("fondo-frente", "nombre", 0.2);
      await settle();
      expect(store.execs).toHaveLength(1);
      expect(store.execs[0]!.label).toBe("Reordenar");
      expect(store.doc.layers[0]!.children.map((n) => n.name || n.type)).toEqual([
        "foto-frente",
        "nombre",
        "fondo-frente",
        "ellipse",
      ]);
    });

    it("drags an object into a rotated group (center zone), unfolds it, then drags it out to another layer preserving transform", async () => {
      const s = sample();
      s.foto.transform = { x: 20, y: 10, rotation: 90, scaleX: 1, scaleY: 1 };
      s.fondo.transform = { x: 50, y: 30, rotation: 0, scaleX: 1, scaleY: 1 };
      const { store } = setup(s.doc);

      // Drag fondo into center of rotated group foto-frente.
      drag("fondo-frente", "foto-frente", 0.5);
      await settle();
      expect(store.execs).toHaveLength(1);
      expect(store.execs[0]!.label).toBe("Reordenar");
      expect(store.execs[0]!.commands.some((c) => c.type === "updateNode" && c.id === s.fondo.id)).toBe(true);
      expect(store.execs[0]!.commands.some((c) => c.type === "moveNode" && c.id === s.fondo.id && c.parentId === s.foto.id)).toBe(true);
      // Group should automatically unfold so the dropped child is visible.
      expect(row("foto-frente").getAttribute("aria-expanded")).toBe("true");
      expect(rows()).toContain("fondo-frente · rect");

      // Now drag fondo out of the rotated group into Troquel layer.
      drag("fondo-frente", "Troquel", 0.5);
      await settle();
      expect(store.execs).toHaveLength(2);
      expect(store.execs[1]!.label).toBe("Reordenar");
      expect(store.execs[1]!.commands.some((c) => c.type === "updateNode" && c.id === s.fondo.id)).toBe(true);
      expect(store.execs[1]!.commands.some((c) => c.type === "moveNode" && c.id === s.fondo.id && c.parentId === s.troquel.id)).toBe(true);
      // Round-tripped page transform should return to (50, 30, rot 0).
      const moved = store.doc.layers[1]!.children.find((n) => n.id === s.fondo.id)!;
      expect(moved.transform.x).toBeCloseTo(50, 5);
      expect(moved.transform.y).toBeCloseTo(30, 5);
      expect(moved.transform.rotation % 360).toBeCloseTo(0, 5);
    });

    it("rejects dropping a group into its own descendant or into a locked layer without showing drop indicator or sending commands", async () => {
      const s = sample();
      s.troquel.locked = true;
      const { store } = setup(s.doc);

      // Unfold foto-frente so its child "foto" is visible.
      fireEvent.click(within(row("foto-frente")).getByRole("button", { name: "Desplegar" }));
      const rects = layoutRows();

      // Drag foto-frente over its own child "foto".
      const fromRect = rects.get("foto-frente")!;
      const childRect = rects.get("foto")!;
      fireEvent.pointerDown(row("foto-frente"), { button: 0, pointerId: 1, clientX: 40, clientY: fromRect.top + 14 });
      fireEvent.pointerMove(window, { pointerId: 1, clientX: 40, clientY: childRect.top + 14 });
      expect(row("foto").classList.contains("drop-before")).toBe(false);
      expect(row("foto").classList.contains("drop-after")).toBe(false);
      expect(row("foto").classList.contains("drop-into")).toBe(false);
      fireEvent.pointerUp(window, { pointerId: 1, clientX: 40, clientY: childRect.top + 14 });
      await settle();
      expect(store.execs).toEqual([]);

      // Drag fondo-frente over locked layer Troquel.
      const fondoRect = rects.get("fondo-frente")!;
      const troquelRect = rects.get("Troquel")!;
      fireEvent.pointerDown(row("fondo-frente"), { button: 0, pointerId: 2, clientX: 40, clientY: fondoRect.top + 14 });
      fireEvent.pointerMove(window, { pointerId: 2, clientX: 40, clientY: troquelRect.top + 14 });
      expect(row("Troquel").classList.contains("drop-into")).toBe(false);
      fireEvent.pointerUp(window, { pointerId: 2, clientX: 40, clientY: troquelRect.top + 14 });
      await settle();
      expect(store.execs).toEqual([]);
    });

    it("drags the full multi-selection when dragging one of the selected objects, and Escape cancels drag", async () => {
      const s = sample();
      const { store, selection } = setup(s.doc);
      selection.set([s.fondo.id, s.nombre.id]);

      // Cancel with Escape first: nothing sent.
      drag("nombre", "Troquel", 0.5, { cancel: true });
      await settle();
      expect(store.execs).toEqual([]);

      // Now drop into Troquel: both selected objects move in one Reordenar step.
      drag("nombre", "Troquel", 0.5);
      await settle();
      expect(store.execs).toHaveLength(1);
      expect(store.execs[0]!.label).toBe("Reordenar");
      expect(store.doc.layers[1]!.children.map((n) => n.name)).toEqual(["corte", "fondo-frente", "nombre"]);
    });

    it("ignores dragging a layer onto a child row, ignores drags starting on buttons, and reports skew errors", async () => {
      const s = sample();
      // Non-uniformly scaled group + rotated rect produces unexpressible skew when reparented.
      s.foto.transform = { x: 0, y: 0, rotation: 0, scaleX: 2, scaleY: 1 };
      s.fondo.transform = { x: 10, y: 10, rotation: 45, scaleX: 1, scaleY: 1 };
      const { store } = setup(s.doc);

      const rects = layoutRows();
      // Dragging layer Arte onto child "corte": no drop indicator on "corte" and no exec.
      const arteRect = rects.get("Arte")!;
      const corteRect = rects.get("corte")!;
      fireEvent.pointerDown(row("Arte"), { button: 0, pointerId: 1, clientX: 40, clientY: arteRect.top + 14 });
      fireEvent.pointerMove(window, { pointerId: 1, clientX: 40, clientY: corteRect.top + 14 });
      expect(row("corte").classList.contains("drop-before")).toBe(false);
      expect(row("corte").classList.contains("drop-after")).toBe(false);
      expect(row("corte").classList.contains("drop-into")).toBe(false);
      fireEvent.pointerUp(window, { pointerId: 1, clientX: 40, clientY: corteRect.top + 14 });
      await settle();
      expect(store.execs).toEqual([]);

      // Pointerdown on a button (twisty) does not initiate drag.
      const twisty = within(row("Arte")).getByRole("button", { name: "Plegar" });
      const troquelRect = rects.get("Troquel")!;
      fireEvent.pointerDown(twisty, { button: 0, pointerId: 2, clientX: 10, clientY: arteRect.top + 14 });
      fireEvent.pointerMove(window, { pointerId: 2, clientX: 10, clientY: troquelRect.top + 6 });
      fireEvent.pointerUp(window, { pointerId: 2, clientX: 10, clientY: troquelRect.top + 6 });
      await settle();
      expect(store.execs).toEqual([]);

      // Dragging rotated fondo into non-uniformly scaled foto-frente reports error via store notice.
      drag("fondo-frente", "foto-frente", 0.5);
      await settle();
      expect(store.execs).toEqual([]);
      expect(store.notices.some((n) => n.kind === "error")).toBe(true);
    });
  });
});

