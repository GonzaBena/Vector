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

describe("DocumentDialog and compact sidebar document summary", () => {
  it("shows a compact summary card in the sidebar and opens the modal from Editar documento", () => {
    mount();
    const docGroup = screen.getByRole("group", { name: "Documento" });
    expect(docGroup.textContent).toContain("Caja");
    expect(docGroup.textContent).toContain("297 × 210 mm");
    expect(docGroup.textContent).toContain("RGB");

    fireEvent.click(within(docGroup).getByRole("button", { name: "Editar documento…" }));
    const dialog = screen.getByRole("dialog", { name: "Propiedades del documento" });
    expect(dialog.getAttribute("closedby")).toBe("any");

    // Closing via the header X button dismisses the modal cleanly.
    fireEvent.click(within(dialog).getByRole("button", { name: "Salir del diálogo" }));
    expect(screen.queryByRole("dialog", { name: "Propiedades del documento" })).toBeNull();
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
