import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { cmyk, createDocument, createRect, type SceneNode, type VectorDocument } from "@vector/core";
import { App } from "../src/App";
import type { DocStore } from "../src/doc/doc-store";
import { DocStoreContext } from "../src/doc/store-context";
import { Selection } from "../src/edit/selection";
import { measureFrame } from "../src/tools/types";
import { ContextBar } from "../src/ui/ContextBar";
import { PropertiesPanel } from "../src/ui/PropertiesPanel";
import { FakeDocStore } from "./fake-doc-store";
import { fakeStore, idleApi } from "./fake-hub";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const at = (x: number, y: number) => ({ x, y, rotation: 0, scaleX: 1, scaleY: 1 });

function docWith(nodes: SceneNode[], colorMode: "rgb" | "cmyk" = "rgb"): VectorDocument {
  const doc = createDocument({ name: "Caja", colorMode });
  doc.layers[0]!.children = nodes;
  return doc;
}

/** The context bar and the panel over a FakeDocStore, with `ids` selected. */
function setup(doc: VectorDocument, ids: string[]) {
  const store = new FakeDocStore(doc);
  const selection = new Selection();
  selection.set(ids);
  const measure = { current: measureFrame };
  render(
    <DocStoreContext.Provider value={store as unknown as DocStore}>
      <ContextBar selection={selection} measure={measure} />
      <PropertiesPanel selection={selection} />
    </DocStoreContext.Provider>,
  );
  return { store, selection };
}

/** Lets the edit queue run (execEdit resolves after a few microtasks). */
const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 0)));

async function type(field: HTMLElement, text: string, commit: "Enter" | "blur" = "Enter") {
  fireEvent.focus(field);
  fireEvent.change(field, { target: { value: text } });
  if (commit === "Enter") fireEvent.keyDown(field, { key: "Enter" });
  else fireEvent.blur(field);
  await settle();
}

const input = (name: string, scope: HTMLElement = document.body) =>
  within(scope).getByRole("textbox", { name }) as HTMLInputElement;
const group = (name: string) => screen.getByRole("group", { name });

describe("properties panel", () => {
  it("radius: 8 in the linked corners of a 20×10 rect sends radius [5,5,5,5] (half the short side)", async () => {
    const rect = createRect({ width: 20, height: 10 });
    const { store } = setup(docWith([rect]), [rect.id]);
    const radius = group("Radio de esquinas");
    expect(within(radius).getByRole("button", { name: "Vincular las cuatro" }).getAttribute("aria-pressed")).toBe("true");
    await type(input("Superior izquierda", radius), "8");
    expect(store.execs).toEqual([
      { label: "Radio", commands: [{ type: "updateNode", id: rect.id, patch: { radius: [5, 5, 5, 5] } }] },
    ]);
    expect(input("Inferior derecha", radius).value).toBe("5");
  });

  it("radius: unlinked (or unequal corners) changes only its corner", async () => {
    const rect = createRect({ width: 20, height: 10, radius: [1, 2, 3, 4] });
    const { store } = setup(docWith([rect]), [rect.id]);
    const radius = group("Radio de esquinas");
    expect(within(radius).getByRole("button", { name: "Vincular las cuatro" }).getAttribute("aria-pressed")).toBe("false");
    await type(input("Superior derecha", radius), "2,5");
    expect(store.execs[0]!.commands).toEqual([{ type: "updateNode", id: rect.id, patch: { radius: [1, 2.5, 3, 4] } }]);
  });

  it("only rects get the radius section", () => {
    const rect = createRect({ width: 20, height: 10 });
    const doc = docWith([rect]);
    const ellipse = { ...createRect(), type: "ellipse" } as unknown as SceneNode;
    doc.layers[0]!.children.push(ellipse);
    setup(doc, [ellipse.id]);
    expect(screen.queryByRole("group", { name: "Radio de esquinas" })).toBeNull();
    expect(group("Relleno")).toBeTruthy();
  });

  it("abc in the width and leaving the field sends nothing, shows 20,00 mm again and marks the field", async () => {
    const rect = createRect({ width: 20, height: 10 });
    const { store } = setup(docWith([rect]), [rect.id]);
    const width = input("An");
    await type(width, "abc", "blur");
    expect(store.execs).toEqual([]);
    expect(width.value).toBe("20,00 mm");
    expect(width.getAttribute("aria-invalid")).toBe("true");
    // Typing again clears the mark.
    fireEvent.focus(width);
    fireEvent.change(width, { target: { value: "2" } });
    expect(width.getAttribute("aria-invalid")).toBe("false");
  });

  it("a negative width becomes 0 (Escalar, from the nw corner)", async () => {
    const rect = createRect({ width: 20, height: 10, transform: at(5, 5) });
    const { store } = setup(docWith([rect]), [rect.id]);
    await type(input("An"), "-3");
    expect(store.execs).toHaveLength(1);
    expect(store.execs[0]!.label).toBe("Escalar");
    const node = store.doc.layers[0]!.children[0] as typeof rect;
    expect(node.width).toBe(0);
    expect(node.height).toBe(10);
    expect(node.transform).toMatchObject({ x: 5, y: 5 });
  });

  it("context bar: X moves (Mover), Al resizes keeping nw (Escalar), Rot rotates around the center (Rotar)", async () => {
    const rect = createRect({ width: 20, height: 10, transform: at(5, 5) });
    const { store } = setup(docWith([rect]), [rect.id]);
    await type(input("X"), "12,5");
    expect(store.execs.at(-1)).toEqual({
      label: "Mover",
      commands: [{ type: "updateNode", id: rect.id, patch: { transform: { x: 12.5, y: 5 } } }],
    });
    expect(input("X").value).toBe("12,50 mm");
    await type(input("Al"), "30 mm");
    expect(store.execs.at(-1)!.label).toBe("Escalar");
    let node = store.doc.layers[0]!.children[0] as typeof rect;
    expect([node.width, node.height, node.transform.x, node.transform.y]).toEqual([20, 30, 12.5, 5]);
    await type(input("Rot"), "90");
    expect(store.execs.at(-1)!.label).toBe("Rotar");
    node = store.doc.layers[0]!.children[0] as typeof rect;
    expect(node.transform.rotation).toBe(90);
    expect(input("Rot").value).toBe("90°");
    // The center (22.5, 20) stays put: X/Y now show the rotated frame's origin.
    expect(input("X").value).toBe("37,50 mm");
    expect(input("Y").value).toBe("10,00 mm");
  });

  it("an unchanged value, Esc or a value that rounds to the same sends nothing", async () => {
    const rect = createRect({ width: 20, height: 10 });
    const { store, selection } = setup(docWith([rect]), [rect.id]);
    const width = input("An");
    await type(width, "20,00 mm");
    await type(width, "20");
    fireEvent.focus(width);
    fireEvent.change(width, { target: { value: "33" } });
    const esc = fireEvent.keyDown(width, { key: "Escape" });
    expect(esc).toBe(false); // prevented: the shortcut (Deseleccionar) does not run
    expect(width.value).toBe("20,00 mm");
    fireEvent.blur(width);
    await settle();
    expect(store.execs).toEqual([]);
    expect(selection.ids).toEqual([rect.id]);
  });

  it("an external change shows when the field is idle and never overwrites what is being typed", async () => {
    const rect = createRect({ width: 20, height: 10 });
    const { store } = setup(docWith([rect]), [rect.id]);
    const width = input("An");
    act(() => store.setDocument(docWith([{ ...rect, width: 40 }])));
    expect(width.value).toBe("40,00 mm");
    fireEvent.focus(width);
    fireEvent.change(width, { target: { value: "55" } });
    act(() => store.setDocument(docWith([{ ...rect, width: 41 }])));
    expect(width.value).toBe("55");
    fireEvent.keyDown(width, { key: "Enter" });
    await settle();
    expect((store.doc.layers[0]!.children[0] as typeof rect).width).toBe(55);
  });

  it("CMYK document: M=80 in the fill sends a cmyk fill with m 80", async () => {
    const rect = createRect({ width: 20, height: 10 }, "cmyk");
    const { store } = setup(docWith([rect], "cmyk"), [rect.id]);
    const fill = group("Relleno");
    expect(input("M", fill).value).toBe("M 0");
    await type(input("M", fill), "80");
    expect(store.execs).toHaveLength(1);
    expect(store.execs[0]!.label).toBe("Relleno");
    expect(store.execs[0]!.commands).toEqual([
      { type: "updateNode", id: rect.id, patch: { style: { fill: { space: "cmyk", c: 0, m: 80, y: 0, k: 0, a: 1 } } } },
    ]);
    expect(input("M", fill).value).toBe("M 80");
  });

  it("RGB document: hex field and native color picker; Sin relleno clears the fill", async () => {
    const rect = createRect({ width: 20, height: 10 });
    const { store } = setup(docWith([rect]), [rect.id]);
    const fill = group("Relleno");
    expect(input("Hexadecimal", fill).value).toBe("#ffffff");
    await type(input("Hexadecimal", fill), "#ff8000");
    expect(store.execs.at(-1)!.commands).toEqual([
      { type: "updateNode", id: rect.id, patch: { style: { fill: { space: "rgb", r: 255, g: 128, b: 0, a: 1 } } } },
    ]);
    await type(input("Hexadecimal", fill), "naranja", "blur");
    expect(store.execs).toHaveLength(1);
    expect(input("Hexadecimal", fill).getAttribute("aria-invalid")).toBe("true");

    const picker = within(fill).getByLabelText("Elegir color") as HTMLInputElement;
    expect(picker.value).toBe("#ff8000");
    fireEvent.input(picker, { target: { value: "#00ff00" } });
    expect(store.execs).toHaveLength(1);
    expect(store.preview).toEqual([
      { type: "updateNode", id: rect.id, patch: { style: { fill: { space: "rgb", r: 0, g: 255, b: 0, a: 1 } } } },
    ]);
    fireEvent.change(picker, { target: { value: "#00ff00" } });
    await settle();
    expect(store.execs).toHaveLength(2);
    expect(store.execs[1]!.label).toBe("Relleno");

    fireEvent.click(within(fill).getByRole("button", { name: "Sin relleno" }));
    await settle();
    expect(store.execs.at(-1)!.commands).toEqual([{ type: "updateNode", id: rect.id, patch: { style: { fill: null } } }]);
    expect(input("Hexadecimal", group("Relleno")).value).toBe("");
  });

  it("stroke: width, cap and join; Sin trazo; a width on an object without stroke gives it one", async () => {
    const rect = createRect({ width: 20, height: 10 });
    const { store } = setup(docWith([rect]), [rect.id]);
    const stroke = group("Trazo");
    expect(input("Grosor", stroke).value).toBe(`${rect.style.stroke!.width.toFixed(2).replace(".", ",")} mm`);
    await type(input("Grosor", stroke), "0,5");
    expect(store.execs.at(-1)).toEqual({
      label: "Trazo",
      commands: [{ type: "updateNode", id: rect.id, patch: { style: { stroke: { ...rect.style.stroke!, width: 0.5 } } } }],
    });
    fireEvent.change(within(stroke).getByRole("combobox", { name: "Extremo" }), { target: { value: "round" } });
    await settle();
    fireEvent.change(within(stroke).getByRole("combobox", { name: "Unión" }), { target: { value: "bevel" } });
    await settle();
    let node = store.doc.layers[0]!.children[0]!;
    expect(node.style.stroke).toMatchObject({ width: 0.5, cap: "round", join: "bevel" });
    expect(store.execs.map((e) => e.label)).toEqual(["Trazo", "Trazo", "Trazo"]);

    fireEvent.click(within(stroke).getByRole("button", { name: "Sin trazo" }));
    await settle();
    node = store.doc.layers[0]!.children[0]!;
    expect(node.style.stroke).toBeNull();
    await type(input("Grosor", group("Trazo")), "1");
    node = store.doc.layers[0]!.children[0]!;
    expect(node.style.stroke).toMatchObject({ width: 1 });
  });

  it("two rects with different opacities: the field says mixto; 50 sends one exec with both", async () => {
    const a = createRect({ opacity: 0.3 });
    const b = createRect({ opacity: 0.6 });
    const { store } = setup(docWith([a, b]), [a.id, b.id]);
    const field = input("Opacidad");
    expect(field.value).toBe("");
    expect(field.placeholder).toBe("mixto");
    await type(field, "50");
    expect(store.execs).toEqual([
      {
        label: "Opacidad",
        commands: [
          { type: "updateNode", id: a.id, patch: { opacity: 0.5 } },
          { type: "updateNode", id: b.id, patch: { opacity: 0.5 } },
        ],
      },
    ]);
    expect(field.value).toBe("50%");
  });

  it("mixed fill channels show mixto; editing one applies it to all in one exec", async () => {
    const a = createRect({ style: { fill: cmyk(10, 20, 30, 40), stroke: null } }, "cmyk");
    const b = createRect({ style: { fill: cmyk(10, 50, 30, 40), stroke: null } }, "cmyk");
    const { store } = setup(docWith([a, b], "cmyk"), [a.id, b.id]);
    const fill = group("Relleno");
    expect(input("C", fill).value).toBe("C 10");
    expect(input("M", fill).value).toBe("");
    expect(input("M", fill).placeholder).toBe("mixto");
    await type(input("M", fill), "0");
    expect(store.execs).toHaveLength(1);
    expect(store.execs[0]!.commands.map((c) => c.type === "updateNode" && c.id)).toEqual([a.id, b.id]);
    expect(input("M", group("Relleno")).value).toBe("M 0");
  });

  it("the opacity slider previews while dragging and sends one exec on release", async () => {
    const rect = createRect();
    const { store } = setup(docWith([rect]), [rect.id]);
    const slider = screen.getByRole("slider", { name: "Deslizador de opacidad" }) as HTMLInputElement;
    fireEvent.input(slider, { target: { value: "70" } });
    fireEvent.input(slider, { target: { value: "40" } });
    expect(store.execs).toEqual([]);
    expect(store.preview).toEqual([{ type: "updateNode", id: rect.id, patch: { opacity: 0.4 } }]);
    expect(input("Opacidad").value).toBe("40%");
    fireEvent.change(slider);
    await settle();
    expect(store.execs).toEqual([
      { label: "Opacidad", commands: [{ type: "updateNode", id: rect.id, patch: { opacity: 0.4 } }] },
    ]);
    expect(store.preview).toBeNull();
    expect(slider.value).toBe("40");
  });

  it("context bar: a draft typed for one selection is dropped when another object gets selected", async () => {
    const a = createRect({ width: 20, height: 10, transform: at(5, 5) });
    const b = createRect({ width: 20, height: 10, transform: at(40, 40) });
    const { store, selection } = setup(docWith([a, b]), [a.id]);
    const x = input("X");
    fireEvent.focus(x);
    fireEvent.change(x, { target: { value: "50" } });
    act(() => selection.set([b.id]));
    fireEvent.blur(x);
    fireEvent.blur(input("X"));
    await settle();
    expect(store.execs).toEqual([]);
    expect(input("X").value).toBe("40,00 mm");
    fireEvent.keyDown(input("X"), { key: "Enter" });
    await settle();
    expect(store.execs).toEqual([]);
  });

  it("context bar: a draft is dropped when an MCP edit shrinks the selection while typing", async () => {
    const a = createRect({ width: 20, height: 10, transform: at(5, 5) });
    const b = createRect({ width: 20, height: 10, transform: at(40, 40) });
    const { store, selection } = setup(docWith([a, b]), [a.id, b.id]);
    const x = input("X");
    fireEvent.focus(x);
    fireEvent.change(x, { target: { value: "50" } });
    // b deleted by Claude; App prunes the selection on every document change.
    act(() => {
      store.setDocument(docWith([a]));
      selection.prune(store.doc);
    });
    fireEvent.blur(x);
    fireEvent.blur(input("X"));
    await settle();
    expect(store.execs).toEqual([]);
    expect(input("X").value).toBe("5,00 mm");
  });

  it("cancelling the native color picker (blur without change) drops its preview", async () => {
    const rect = createRect({ width: 20, height: 10 });
    const { store } = setup(docWith([rect]), [rect.id]);
    const picker = within(group("Relleno")).getByLabelText("Elegir color") as HTMLInputElement;
    fireEvent.focus(picker);
    fireEvent.input(picker, { target: { value: "#00ff00" } });
    expect(store.preview).not.toBeNull();
    fireEvent.blur(picker);
    await settle();
    expect(store.preview).toBeNull();
    expect(store.execs).toEqual([]);
    expect(picker.value).toBe("#ffffff");
  });

  it("a commit skips objects that became locked meanwhile", async () => {
    const a = createRect();
    const b = createRect();
    const { store } = setup(docWith([a, b]), [a.id, b.id]);
    const field = input("Opacidad");
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: "20" } });
    act(() => store.setDocument(docWith([a, { ...b, locked: true }])));
    fireEvent.keyDown(field, { key: "Enter" });
    await settle();
    expect(store.execs[0]!.commands).toEqual([{ type: "updateNode", id: a.id, patch: { opacity: 0.2 } }]);
  });
});

describe("document properties (nothing selected)", () => {
  it("shows the name, the page size and the color mode", () => {
    setup(docWith([createRect()]), []);
    const props = group("Documento");
    expect(within(props).getByText("Caja")).toBeTruthy();
    expect(within(props).getByText("210 × 297 mm")).toBeTruthy();
    expect(within(props).getByRole("button", { name: "RGB" }).getAttribute("aria-pressed")).toBe("true");
    expect(within(props).getByRole("button", { name: "CMYK" }).getAttribute("aria-pressed")).toBe("false");
  });

  it("changing the color mode warns that the conversion is approximate, then converts in one exec", async () => {
    const rect = createRect();
    const { store } = setup(docWith([rect]), []);
    const props = group("Documento");
    fireEvent.click(within(props).getByRole("button", { name: "CMYK" }));
    expect(store.execs).toEqual([]);
    const warning = screen.getByRole("alertdialog");
    expect(warning.textContent).toContain("aproximada");
    expect(warning.textContent).toContain("deshacer");
    fireEvent.click(within(warning).getByRole("button", { name: "Cancelar" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(store.execs).toEqual([]);

    fireEvent.click(within(props).getByRole("button", { name: "CMYK" }));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Convertir" }));
    await settle();
    expect(store.execs).toHaveLength(1);
    expect(store.execs[0]!.label).toBe("Modo de color");
    expect(store.doc.colorMode).toBe("cmyk");
    expect(store.doc.layers[0]!.children[0]!.style.fill).toMatchObject({ space: "cmyk" });
    expect(within(group("Documento")).getByRole("button", { name: "CMYK" }).getAttribute("aria-pressed")).toBe("true");
  });
});

describe("shortcuts while a panel field has focus", () => {
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      x: 0, y: 0, left: 0, top: 0, width: 1000, height: 800, right: 1000, bottom: 800, toJSON: () => ({}),
    });
  });

  it("tool letters, Supr/Retroceso, Esc and Ctrl+Z stay with the field", async () => {
    const { store, hub } = fakeStore();
    hub.document.layers[0]!.children = [createRect({ width: 20, height: 10 })];
    render(<App store={store} api={idleApi} />);
    await act(async () => {
      await store.open(hub.path);
    });
    fireEvent.keyDown(document.body, { key: "a", code: "KeyA", ctrlKey: true });
    const field = input("Opacidad");
    field.focus();
    const sent = () => hub.requests.filter((r) => r.op !== "state" && r.op !== "open").length;
    const before = sent();
    for (const init of [
      { key: "m", code: "KeyM" },
      { key: "Delete", code: "Delete" },
      { key: "Backspace", code: "Backspace" },
      { key: "z", code: "KeyZ", ctrlKey: true },
      { key: "Escape", code: "Escape" },
    ]) {
      fireEvent.keyDown(field, init);
    }
    await settle();
    expect(sent()).toBe(before);
    expect(screen.getByRole("button", { name: "Seleccionar (V)" }).getAttribute("aria-pressed")).toBe("true");
    expect(document.querySelector(".contextbar .what")?.textContent).toBe("Rectángulo");
  });
});
