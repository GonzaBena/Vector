import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createDocument, createImage, createRect, nodeBounds, type ImageNode, type SceneNode, type VectorDocument } from "@vector/core";
import { App } from "../src/App";
import { FakeDocStore } from "./fake-doc-store";
import { idleApi } from "./fake-hub";

beforeEach(() => localStorage.clear());
afterEach(cleanup);

function mount(nodes: SceneNode[], size = { width: 200, height: 100 }) {
  const doc: VectorDocument = createDocument({ name: "Caja", ...size });
  doc.assets["img1"] = { id: "img1", kind: "image", mime: "image/png", path: "assets/foto.png", name: "foto.png", width: 640, height: 480 };
  doc.layers[0]!.children = nodes;
  const store = new FakeDocStore(doc);
  render(<App store={store as never} api={idleApi} />);
  return { store };
}

const nav = () => screen.getByRole("navigation", { name: "Menú principal" });
function pick(item: RegExp) {
  fireEvent.click(within(nav()).getByRole("button", { name: "Imagen" }));
  fireEvent.click(within(screen.getByRole("menu", { name: "Imagen" })).getByRole("menuitem", { name: item }));
}
const menuItem = (item: RegExp) => {
  fireEvent.click(within(nav()).getByRole("button", { name: "Imagen" }));
  return within(screen.getByRole("menu", { name: "Imagen" })).getByRole("menuitem", { name: item }) as HTMLButtonElement;
};
const type = (el: HTMLElement, text: string) => {
  fireEvent.change(el, { target: { value: text } });
  fireEvent.blur(el);
};

describe("Imagen menu", () => {
  it("sits between Objeto and Efectos", () => {
    mount([]);
    const names = within(nav()).getAllByRole("button").map((b) => b.textContent);
    expect(names.slice(3, 7)).toEqual(["Objeto", "Imagen", "Efectos", "Ventana"]);
  });

  it("Tamaño de imagen needs exactly one image selected; Tamaño del lienzo needs only a document", () => {
    const img = createImage("img1", { width: 40, height: 30 });
    mount([img, createRect({ width: 5, height: 5 })]);
    const imagen = () => within(nav()).getByRole("button", { name: "Imagen" });
    const items = () => within(screen.getByRole("menu", { name: "Imagen" }));
    fireEvent.click(imagen());
    expect((items().getByRole("menuitem", { name: /Tamaño del lienzo/ }) as HTMLButtonElement).disabled).toBe(false);
    expect((items().getByRole("menuitem", { name: /Tamaño de imagen/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(imagen());
    // Two objects selected: still not one image.
    fireEvent.keyDown(window, { key: "a", ctrlKey: true });
    fireEvent.click(imagen());
    expect((items().getByRole("menuitem", { name: /Tamaño de imagen/ }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("Tamaño del lienzo with the keyboard", () => {
  it("Enter in a size field applies the value just typed", async () => {
    const { store } = mount([]);
    pick(/Tamaño del lienzo/);
    const dialog = screen.getByRole("dialog", { name: "Tamaño del lienzo" });
    const w = within(dialog).getByLabelText("Ancho") as HTMLInputElement;
    fireEvent.change(w, { target: { value: "150" } });
    fireEvent.keyDown(w, { key: "Enter" });
    await waitFor(() => expect(store.execs).toHaveLength(1));
    expect(store.doc.page.width).toBe(150);
  });
});

describe("Tamaño del lienzo", () => {
  it("resizes the page from an anchor in one edit, moving the artwork with it", async () => {
    const r = createRect({ width: 10, height: 10 });
    const { store } = mount([r]);
    pick(/Tamaño del lienzo/);
    const dialog = screen.getByRole("dialog", { name: "Tamaño del lienzo" });
    expect((within(dialog).getByLabelText("Ancho") as HTMLInputElement).value).toBe("200");
    expect((within(dialog).getByLabelText("Alto") as HTMLInputElement).value).toBe("100");
    type(within(dialog).getByLabelText("Ancho"), "300");
    type(within(dialog).getByLabelText("Alto"), "200");
    fireEvent.click(within(dialog).getByRole("radio", { name: "Centro" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Aceptar" }));
    await waitFor(() => expect(store.execs).toHaveLength(1));
    expect(store.doc.page).toEqual({ width: 300, height: 200 });
    expect(nodeBounds(store.doc, r.id)!.x).toBeCloseTo(50, 9);
    expect(nodeBounds(store.doc, r.id)!.y).toBeCloseTo(50, 9);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("a preset fills both sides, and the matching preset is shown", () => {
    mount([]);
    pick(/Tamaño del lienzo/);
    const dialog = screen.getByRole("dialog", { name: "Tamaño del lienzo" });
    fireEvent.change(within(dialog).getByLabelText("Tamaño predefinido"), { target: { value: "a4-p" } });
    expect((within(dialog).getByLabelText("Ancho") as HTMLInputElement).value).toBe("210");
    expect((within(dialog).getByLabelText("Alto") as HTMLInputElement).value).toBe("297");
    type(within(dialog).getByLabelText("Ancho"), "211");
    expect((within(dialog).getByLabelText("Tamaño predefinido") as HTMLSelectElement).value).toBe("custom");
  });

  it("refuses zero, negative or empty sizes and keeps the dialog open", () => {
    const { store } = mount([]);
    pick(/Tamaño del lienzo/);
    const dialog = screen.getByRole("dialog", { name: "Tamaño del lienzo" });
    const ok = within(dialog).getByRole("button", { name: "Aceptar" }) as HTMLButtonElement;
    for (const bad of ["0", "0,0", ""]) {
      type(within(dialog).getByLabelText("Ancho"), bad);
      expect(ok.disabled).toBe(true);
    }
    expect(store.execs).toHaveLength(0);
    expect(screen.getByRole("dialog", { name: "Tamaño del lienzo" })).toBeTruthy();
  });

  it("Cancelar closes without touching the document", () => {
    const { store } = mount([]);
    pick(/Tamaño del lienzo/);
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancelar" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(store.execs).toHaveLength(0);
  });
});

describe("Tamaño de imagen", () => {
  const withImage = (props: Partial<ImageNode> = {}) => {
    const img = createImage("img1", { width: 40, height: 30, ...props });
    const m = mount([img]);
    fireEvent.keyDown(window, { key: "a", ctrlKey: true });
    return { ...m, img };
  };

  it("shows the image's size, keeps the ratio while one side is typed, and resizes in one edit", async () => {
    const { store, img } = withImage();
    pick(/Tamaño de imagen/);
    const dialog = screen.getByRole("dialog", { name: "Tamaño de imagen" });
    const w = within(dialog).getByLabelText("Ancho") as HTMLInputElement;
    const h = within(dialog).getByLabelText("Alto") as HTMLInputElement;
    expect([w.value, h.value]).toEqual(["40", "30"]);
    type(w, "80");
    expect(h.value).toBe("60");
    fireEvent.click(within(dialog).getByRole("button", { name: "Aceptar" }));
    await waitFor(() => expect(store.execs).toHaveLength(1));
    const b = nodeBounds(store.doc, img.id)!;
    expect([b.width, b.height]).toEqual([80, 60]);
    expect([b.x, b.y]).toEqual([0, 0]);
  });

  it("Enter in a size field applies the value just typed", async () => {
    const { store, img } = withImage();
    pick(/Tamaño de imagen/);
    const dialog = screen.getByRole("dialog", { name: "Tamaño de imagen" });
    const w = within(dialog).getByLabelText("Ancho") as HTMLInputElement;
    fireEvent.change(w, { target: { value: "80" } });
    fireEvent.keyDown(w, { key: "Enter" });
    await waitFor(() => expect(store.execs).toHaveLength(1));
    const b = nodeBounds(store.doc, img.id)!;
    expect([b.width, b.height]).toEqual([80, 60]);
  });

  it("Enter after typing 0 keeps the dialog open and changes nothing", async () => {
    const { store } = withImage();
    pick(/Tamaño de imagen/);
    const dialog = screen.getByRole("dialog", { name: "Tamaño de imagen" });
    const w = within(dialog).getByLabelText("Ancho") as HTMLInputElement;
    fireEvent.change(w, { target: { value: "0" } });
    fireEvent.keyDown(w, { key: "Enter" });
    await new Promise((r) => setTimeout(r, 20));
    expect(store.execs).toHaveLength(0);
    expect(screen.queryByRole("dialog", { name: "Tamaño de imagen" })).not.toBeNull();
  });

  it("with the ratio unlocked each side is free", async () => {
    const { store, img } = withImage();
    pick(/Tamaño de imagen/);
    const dialog = screen.getByRole("dialog", { name: "Tamaño de imagen" });
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "Mantener proporción" }));
    type(within(dialog).getByLabelText("Ancho"), "50");
    expect((within(dialog).getByLabelText("Alto") as HTMLInputElement).value).toBe("30");
    fireEvent.click(within(dialog).getByRole("button", { name: "Aceptar" }));
    await waitFor(() => expect(store.execs).toHaveLength(1));
    const b = nodeBounds(store.doc, img.id)!;
    expect([b.width, b.height]).toEqual([50, 30]);
  });

  it("refuses zero, negative or empty values", () => {
    const { store } = withImage();
    pick(/Tamaño de imagen/);
    const dialog = screen.getByRole("dialog", { name: "Tamaño de imagen" });
    const ok = within(dialog).getByRole("button", { name: "Aceptar" }) as HTMLButtonElement;
    for (const bad of ["0", "0,00", ""]) {
      type(within(dialog).getByLabelText("Ancho"), bad);
      expect(ok.disabled).toBe(true);
    }
    expect(store.execs).toHaveLength(0);
  });

  it("keeps the image's bindings", async () => {
    const binding = { property: "asset" as const, variable: "foto" };
    const { store, img } = withImage({ bindings: [binding] });
    pick(/Tamaño de imagen/);
    const dialog = screen.getByRole("dialog", { name: "Tamaño de imagen" });
    type(within(dialog).getByLabelText("Ancho"), "20");
    fireEvent.click(within(dialog).getByRole("button", { name: "Aceptar" }));
    await waitFor(() => expect(store.execs).toHaveLength(1));
    const after = store.doc.layers[0]!.children.find((n) => n.id === img.id)!;
    expect(after.bindings).toEqual([binding]);
  });
});

describe("Reemplazar imagen", () => {
  it("is in the Imagen menu, only for one image, and opens the picker", async () => {
    mount([createImage("img1", { width: 40, height: 30 })]);
    expect(menuItem(/Reemplazar imagen/).disabled).toBe(true);
    fireEvent.click(within(nav()).getByRole("button", { name: "Imagen" }));
    fireEvent.keyDown(window, { key: "a", ctrlKey: true });
    pick(/Reemplazar imagen/);
    expect(await screen.findByRole("dialog", { name: "Reemplazar imagen" })).toBeTruthy();
  });
});
