import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createDocument, createRect, findNode, rgb, type VectorDocument } from "@vector/core";
import { App } from "../src/App";
import { FakeDocStore } from "./fake-doc-store";
import { idleApi } from "./fake-hub";

beforeEach(() => localStorage.clear());
afterEach(cleanup);

function mountWithRect() {
  const doc: VectorDocument = createDocument({ name: "FxTest", width: 200, height: 150 });
  const rect = createRect({ id: "r1", name: "Caja", width: 40, height: 30, style: { fill: rgb(200, 40, 40), stroke: null } });
  doc.layers[0]!.children = [rect];
  const store = new FakeDocStore(doc);
  render(<App store={store as never} api={idleApi} />);
  // Select the rect via Ctrl+A
  fireEvent.keyDown(window, { key: "a", ctrlKey: true });
  return { store };
}

const nav = () => screen.getByRole("navigation", { name: "Menú principal" });

describe("Efectos menu, EffectsDialog, and EffectsSection", () => {
  it("lists all 5 effects and Quitar todos los efectos in the Efectos navbar menu", () => {
    mountWithRect();
    fireEvent.click(within(nav()).getByRole("button", { name: "Efectos" }));
    const menu = screen.getByRole("menu", { name: "Efectos" });
    const labels = within(menu).getAllByRole("menuitem").map((el) => el.textContent?.replace("✓", "").trim());
    expect(labels).toEqual([
      "Borde / Contorno…",
      "Desenfoque…",
      "Sombra paralela…",
      "Resplandor exterior…",
      "Ajustes de color…",
      "Expandir contorno a trazado",
      "Quitar todos los efectos",
    ]);
  });

  it("opens EffectsDialog on Borde / Contorno, previews live, and commits width/distance/fill on Aplicar", async () => {
    const { store } = mountWithRect();
    fireEvent.click(within(nav()).getByRole("button", { name: "Efectos" }));
    fireEvent.click(within(screen.getByRole("menu", { name: "Efectos" })).getByRole("menuitem", { name: /Borde \/ Contorno/ }));

    const dlg = screen.getByRole("dialog", { name: "Efectos" });
    // Live preview immediately active with outline enabled
    await waitFor(() => expect(store.getSnapshot().preview).not.toBeNull());

    // Change Grosor del borde and Distancia
    const widthIn = within(dlg).getByRole("spinbutton", { name: "Grosor del borde" }) as HTMLInputElement;
    const distIn = within(dlg).getByRole("spinbutton", { name: "Distancia" }) as HTMLInputElement;
    fireEvent.change(widthIn, { target: { value: "3.5" } });
    fireEvent.change(distIn, { target: { value: "2.5" } });

    // Set fill to Sin relleno (floating contour)
    fireEvent.click(within(dlg).getByRole("button", { name: "Sin relleno" }));

    fireEvent.click(within(dlg).getByRole("button", { name: "Aplicar" }));

    await waitFor(() => expect(store.execs.length).toBe(1));
    const node = findNode(store.doc, "r1")!.node;
    expect(node.effects?.outline).toMatchObject({
      enabled: true,
      width: 3.5,
      distance: 2.5,
      fill: null,
    });
    expect(screen.queryByRole("dialog", { name: "Efectos" })).toBeNull();
  });

  it("shows applied effects in PropertiesPanel EffectsSection and supports toggle and remove", async () => {
    const { store } = mountWithRect();
    // Apply blur effect via Efectos menu
    fireEvent.click(within(nav()).getByRole("button", { name: "Efectos" }));
    fireEvent.click(within(screen.getByRole("menu", { name: "Efectos" })).getByRole("menuitem", { name: /Desenfoque/ }));
    const dlg = screen.getByRole("dialog", { name: "Efectos" });
    fireEvent.click(within(dlg).getByRole("button", { name: "Aplicar" }));
    await waitFor(() => expect(findNode(store.doc, "r1")!.node.effects?.blur?.enabled).toBe(true));

    // Open dedicated Efectos flyout from the secondary dock rail and toggle/remove the effect
    const dock = screen.getByRole("complementary", { name: "Panel lateral" });
    fireEvent.click(within(dock).getByRole("button", { name: "Efectos" }));
    const fxGroup = screen.getByRole("group", { name: "Efectos" });
    const toggle = within(fxGroup).getByRole("checkbox", { name: "Activar Desenfoque" }) as HTMLInputElement;
    expect(toggle.checked).toBe(true);
    fireEvent.click(toggle);
    await waitFor(() => expect(findNode(store.doc, "r1")!.node.effects?.blur?.enabled).toBe(false));

    // Remove effect via × button
    fireEvent.click(within(fxGroup).getByRole("button", { name: "Quitar Desenfoque" }));
    await waitFor(() => expect(findNode(store.doc, "r1")!.node.effects).toBeUndefined());
  });

  it("clears live preview on Cancelar without mutating the document", async () => {
    const { store } = mountWithRect();
    fireEvent.click(within(nav()).getByRole("button", { name: "Efectos" }));
    fireEvent.click(within(screen.getByRole("menu", { name: "Efectos" })).getByRole("menuitem", { name: /Sombra paralela/ }));
    await waitFor(() => expect(store.getSnapshot().preview).not.toBeNull());

    fireEvent.click(within(screen.getByRole("dialog", { name: "Efectos" })).getByRole("button", { name: "Cancelar" }));
    expect(store.getSnapshot().preview).toBeNull();
    expect(store.execs).toHaveLength(0);
    expect(findNode(store.doc, "r1")!.node.effects).toBeUndefined();
  });

  it("supports Línea de corte preset and expanding contour to vector path from EffectsDialog", async () => {
    const { store } = mountWithRect();
    const ops: Record<string, unknown>[] = [];
    (store as unknown as { op(o: Record<string, unknown>): Promise<unknown> }).op = async (o) => {
      ops.push(o);
      return { pathId: "p_expanded" };
    };

    fireEvent.click(within(nav()).getByRole("button", { name: "Efectos" }));
    fireEvent.click(within(screen.getByRole("menu", { name: "Efectos" })).getByRole("menuitem", { name: /Borde \/ Contorno/ }));
    const dlg = screen.getByRole("dialog", { name: "Efectos" });

    fireEvent.click(within(dlg).getByRole("button", { name: "Línea de corte" }));
    fireEvent.click(within(dlg).getByRole("button", { name: /Expandir contorno a trazado vectorial/ }));

    await waitFor(() => expect(ops).toHaveLength(1));
    expect(ops[0]).toMatchObject({
      op: "expandOutline",
      nodeId: "r1",
      outline: { enabled: true, width: 0.3, distance: 2, fill: null },
    });
    expect(screen.queryByRole("dialog", { name: "Efectos" })).toBeNull();
  });
});
