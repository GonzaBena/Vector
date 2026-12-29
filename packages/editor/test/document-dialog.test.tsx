import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createDocument, createRect, nodeBounds, type SceneNode } from "@vector/core";
import { App } from "../src/App";
import { FakeDocStore } from "./fake-doc-store";
import { idleApi } from "./fake-hub";

beforeEach(() => localStorage.clear());
afterEach(cleanup);

function mount(nodes: SceneNode[] = [], opts: { width?: number; height?: number; colorMode?: "rgb" | "cmyk" } = {}) {
  const doc = createDocument({
    name: "Caja",
    width: opts.width ?? 297,
    height: opts.height ?? 210,
    colorMode: opts.colorMode ?? "rgb",
  });
  doc.layers[0]!.children = nodes;
  const store = new FakeDocStore(doc);
  render(<App store={store as never} api={idleApi} />);
  return { store };
}

describe("DocumentDialog and sidebar document properties", () => {
  it("keeps PropertiesPanel empty with no selection and opens the modal from ContextBar (and shows DocumentProps in artboard tool)", () => {
    mount();
    expect(screen.queryByRole("group", { name: "Documento" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Editar documento" }));
    const dialog = screen.getByRole("dialog", { name: "Propiedades del documento" });
    expect(dialog.getAttribute("closedby")).toBe("any");

    // Closing via the header X button dismisses the modal cleanly.
    fireEvent.click(within(dialog).getByRole("button", { name: "Salir del diálogo" }));
    expect(screen.queryByRole("dialog", { name: "Propiedades del documento" })).toBeNull();

    // Switching to Artboard tool reveals DocumentProps in the sidebar.
    fireEvent.click(screen.getByRole("button", { name: "Mesa de trabajo (Shift+O)" }));
    const docGroup = screen.getByRole("group", { name: "Documento" });
    expect(docGroup.textContent).toContain("Caja");
    expect(docGroup.textContent).toContain("297 × 210 mm");
  });

  it("opens from ContextBar, applies preset + flip + anchor + color mode conversion", async () => {
    const r = createRect({ width: 20, height: 10 });
    const { store } = mount([r], { width: 100, height: 80, colorMode: "rgb" });

    fireEvent.click(screen.getByRole("button", { name: "Editar documento" }));
    const dialog = screen.getByRole("dialog", { name: "Propiedades del documento" });

    // Pick A4 vertical preset pill, then flip orientation -> 297 × 210.
    fireEvent.click(within(dialog).getByRole("button", { name: "A4 vertical" }));
    expect((within(dialog).getByLabelText("Ancho") as HTMLInputElement).value).toBe("210");
    expect((within(dialog).getByLabelText("Alto") as HTMLInputElement).value).toBe("297");

    fireEvent.click(within(dialog).getByRole("button", { name: "Invertir orientación" }));
    expect((within(dialog).getByLabelText("Ancho") as HTMLInputElement).value).toBe("297");
    expect((within(dialog).getByLabelText("Alto") as HTMLInputElement).value).toBe("210");

    // Center anchor + CMYK switch shows conversion warning.
    fireEvent.click(within(dialog).getByRole("radio", { name: "Centro" }));
    fireEvent.click(within(dialog).getByRole("button", { name: /CMYK/ }));
    expect(within(dialog).getByRole("alert").textContent).toContain("aproximada");

    fireEvent.click(within(dialog).getByRole("button", { name: "Aplicar y convertir" }));
    await waitFor(() => expect(store.doc.colorMode).toBe("cmyk"));
    expect(store.doc.page).toEqual({ width: 297, height: 210 });
    expect(nodeBounds(store.doc, r.id)!.x).toBeCloseTo(98.5, 6);
    expect(nodeBounds(store.doc, r.id)!.y).toBeCloseTo(65, 6);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("sets the bleed per side, with the lock keeping the four equal, and clears it", async () => {
    const { store } = mount([], { width: 100, height: 80 });
    fireEvent.click(screen.getByRole("button", { name: "Editar documento" }));
    const dialog = screen.getByRole("dialog", { name: "Propiedades del documento" });
    const side = (n: string) => within(dialog).getByLabelText(`Sangrado ${n}`) as HTMLInputElement;
    const lock = within(dialog).getByRole("button", { name: "Sangrado uniforme" });
    expect(lock.getAttribute("aria-pressed")).toBe("true");

    // Locked: one side drives all four.
    fireEvent.change(side("arriba"), { target: { value: "3" } });
    expect(["arriba", "derecha", "abajo", "izquierda"].map((n) => side(n).value)).toEqual(["3", "3", "3", "3"]);

    // Unlocked: each side on its own.
    fireEvent.click(lock);
    expect(lock.getAttribute("aria-pressed")).toBe("false");
    fireEvent.change(side("derecha"), { target: { value: "5" } });
    expect(side("izquierda").value).toBe("3");

    fireEvent.click(within(dialog).getByRole("button", { name: "Aplicar" }));
    await waitFor(() => expect(store.doc.bleed).toEqual({ top: 3, right: 5, bottom: 3, left: 3 }));

    // Back to zero everywhere removes it.
    fireEvent.click(screen.getByRole("button", { name: "Editar documento" }));
    const d2 = screen.getByRole("dialog", { name: "Propiedades del documento" });
    expect(within(d2).getByRole("button", { name: "Sangrado uniforme" }).getAttribute("aria-pressed")).toBe("false");
    for (const n of ["arriba", "derecha", "abajo", "izquierda"]) {
      fireEvent.change(within(d2).getByLabelText(`Sangrado ${n}`), { target: { value: "0" } });
    }
    fireEvent.click(within(d2).getByRole("button", { name: "Aplicar" }));
    await waitFor(() => expect(store.doc.bleed).toBeUndefined());
  });

  it("manages artboards: add, rename, resize and remove, each at once", async () => {
    const { store } = mount([], { width: 100, height: 80 });
    fireEvent.click(screen.getByRole("button", { name: "Editar documento" }));
    const dialog = screen.getByRole("dialog", { name: "Propiedades del documento" });
    const list = () => within(within(dialog).getByRole("list", { name: "Mesas de trabajo" }));
    expect(list().getAllByRole("listitem")).toHaveLength(1);
    // The only artboard can't be removed, and it is the page: its size isn't edited here.
    expect((list().getByRole("button", { name: "Eliminar la mesa 1" }) as HTMLButtonElement).disabled).toBe(true);
    expect(list().queryByLabelText("Ancho de la mesa 1")).toBeNull();

    fireEvent.click(within(dialog).getByRole("button", { name: "Nueva mesa" }));
    await waitFor(() => expect(store.doc.artboards).toHaveLength(2));
    expect(store.doc.artboards[1]).toMatchObject({ name: "Mesa 2", x: 120, y: 0, width: 100, height: 80 });

    const name = list().getByLabelText("Nombre de la mesa 2") as HTMLInputElement;
    fireEvent.change(name, { target: { value: "Lomo" } });
    fireEvent.blur(name);
    await waitFor(() => expect(store.doc.artboards[1]!.name).toBe("Lomo"));

    const ancho = list().getByLabelText("Ancho de la mesa 2");
    fireEvent.change(ancho, { target: { value: "35,5" } });
    fireEvent.blur(ancho);
    await waitFor(() => expect(store.doc.artboards[1]!.width).toBe(35.5));
    expect(store.doc.page).toEqual({ width: 100, height: 80 });

    fireEvent.click(list().getByRole("button", { name: "Eliminar la mesa 2" }));
    await waitFor(() => expect(store.doc.artboards).toHaveLength(1));
  });

  it("switches to interactive artboard tool via 'Editar hoja en lienzo'", () => {
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Editar documento" }));
    const dialog = screen.getByRole("dialog", { name: "Propiedades del documento" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Editar hoja en lienzo" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "Mesa de trabajo (Shift+O)" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("fits page to content directly from the modal", async () => {
    const r = createRect({ width: 40, height: 25, transform: { x: 15, y: 10, rotation: 0, scaleX: 1, scaleY: 1 } });
    const { store } = mount([r], { width: 200, height: 150 });
    fireEvent.click(screen.getByRole("button", { name: "Editar documento" }));
    const dialog = screen.getByRole("dialog", { name: "Propiedades del documento" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Ajustar al contenido" }));
    await waitFor(() => expect(store.doc.page).toEqual({ width: 40, height: 25 }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
