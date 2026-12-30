import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { cmyk, createDocument, createGroup, createImage, createRect, type SceneNode, type VectorDocument } from "@vector/core";
import { actionGuards } from "../src/actions/registry";
import { App } from "../src/App";
import type { DocStore } from "../src/doc/doc-store";
import { DocStoreContext } from "../src/doc/store-context";
import { Selection } from "../src/edit/selection";
import { measureFrame } from "../src/tools/types";
import { ViewContext, ViewState } from "../src/view/view-state";
import { ContextBar } from "../src/ui/ContextBar";
import { PropertiesPanel } from "../src/ui/PropertiesPanel";
import { TransparencyPanel } from "../src/ui/TransparencyPanel";
import { FakeDocStore } from "./fake-doc-store";
import { fakeStore, idleApi } from "./fake-hub";

afterEach(() => {
  actionGuards.clear();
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
  const view = new ViewState();
  render(
    <ViewContext.Provider value={view}>
      <DocStoreContext.Provider value={store as unknown as DocStore}>
        <ContextBar selection={selection} measure={measure} />
        <PropertiesPanel selection={selection} />
        <TransparencyPanel selection={selection} />
      </DocStoreContext.Provider>
    </ViewContext.Provider>,
  );
  return { store, selection, view };
}

describe("snap toggles in the context bar", () => {
  it("has independent icon buttons for object/page snap and grid snap", () => {
    const { view } = setup(docWith([]), []);
    const objSnap = screen.getByRole("button", { name: "Ajustar a objetos y página" });
    const gridSnap = screen.getByRole("button", { name: "Ajustar a cuadrícula" });
    expect(objSnap.getAttribute("aria-pressed")).toBe("true");
    expect(gridSnap.getAttribute("aria-pressed")).toBe("false");
    expect(gridSnap.className).toContain("off");

    fireEvent.click(objSnap);
    expect(view.getSnapshot().snap).toBe(false);
    expect(objSnap.getAttribute("aria-pressed")).toBe("false");
    expect(objSnap.className).toContain("off");

    fireEvent.click(gridSnap);
    expect(view.getSnapshot().snapGrid).toBe(true);
    expect(gridSnap.getAttribute("aria-pressed")).toBe("true");
    expect(gridSnap.className).not.toContain("off");
  });
});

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

/** A key typed in `field` (its `beforeinput`): false when the field refused the character. */
const typeIn = (field: HTMLElement, data: string) =>
  fireEvent(field, new InputEvent("beforeinput", { data, inputType: "insertText", bubbles: true, cancelable: true }));

describe("with a text being typed on the canvas (a guard pending)", () => {
  it("the panel's and the context bar's edits wait for the guard, then send", async () => {
    const rect = createRect({ width: 20, height: 10 });
    const { store } = setup(docWith([rect]), [rect.id]);
    let release!: () => void;
    const gate = new Promise<void>((res) => (release = res));
    actionGuards.add(() => gate);
    await type(input("Superior izquierda", group("Radio de esquinas")), "2");
    await type(input("An"), "30", "blur");
    expect(store.execs).toEqual([]);
    release();
    actionGuards.clear();
    await settle();
    await settle();
    expect(store.execs.map((e) => e.label)).toEqual(["Radio", expect.any(String)]);
  });
});

describe("properties panel", () => {
  it("a hidden selected rect still shows its fields and edits them", async () => {
    const rect = createRect({ width: 20, height: 10, visible: false });
    const { store } = setup(docWith([rect]), [rect.id]);
    const radius = group("Radio de esquinas");
    await type(input("Superior izquierda", radius), "2");
    expect(store.execs).toEqual([
      { label: "Radio", commands: [{ type: "updateNode", id: rect.id, patch: { radius: [2, 2, 2, 2] } }] },
    ]);
  });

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

  it("an invalid width (a unit-letter alone) sends nothing on blur, shows 20 again and marks the field", async () => {
    const rect = createRect({ width: 20, height: 10 });
    const { store } = setup(docWith([rect]), [rect.id]);
    const width = input("An");
    await type(width, "c", "blur");
    expect(store.execs).toEqual([]);
    expect(width.value).toBe("20");
    expect(width.getAttribute("aria-invalid")).toBe("true");
    // Typing again clears the mark.
    fireEvent.focus(width);
    fireEvent.change(width, { target: { value: "2" } });
    expect(width.getAttribute("aria-invalid")).toBe("false");
  });

  it("a width takes no sign: -3 types as 3 (Escalar, from the nw corner)", async () => {
    const rect = createRect({ width: 20, height: 10, transform: at(5, 5) });
    const { store } = setup(docWith([rect]), [rect.id]);
    await type(input("An"), "-3");
    expect(store.execs).toHaveLength(1);
    expect(store.execs[0]!.label).toBe("Escalar");
    const node = store.doc.layers[0]!.children[0] as typeof rect;
    expect(node.width).toBe(3);
    expect(node.height).toBe(10);
    expect(node.transform).toMatchObject({ x: 5, y: 5 });
  });

  it("context bar: X moves a hidden selected rect", async () => {
    const rect = createRect({ width: 20, height: 10, transform: at(5, 5), visible: false });
    const { store } = setup(docWith([rect]), [rect.id]);
    await type(input("X"), "12,5");
    expect(store.execs).toEqual([
      { label: "Mover", commands: [{ type: "updateNode", id: rect.id, patch: { transform: { x: 12.5, y: 5 } } }] },
    ]);
  });

  it("context bar: X moves (Mover), Al resizes keeping nw (Escalar), Rot rotates around the center (Rotar)", async () => {
    const rect = createRect({ width: 20, height: 10, transform: at(5, 5) });
    const { store } = setup(docWith([rect]), [rect.id]);
    await type(input("X"), "12,5");
    expect(store.execs.at(-1)).toEqual({
      label: "Mover",
      commands: [{ type: "updateNode", id: rect.id, patch: { transform: { x: 12.5, y: 5 } } }],
    });
    expect(input("X").value).toBe("12,5");
    await type(input("Al"), "30 mm");
    expect(store.execs.at(-1)!.label).toBe("Escalar");
    let node = store.doc.layers[0]!.children[0] as typeof rect;
    expect([node.width, node.height, node.transform.x, node.transform.y]).toEqual([20, 30, 12.5, 5]);
    await type(input("Rot"), "90");
    expect(store.execs.at(-1)!.label).toBe("Rotar");
    node = store.doc.layers[0]!.children[0] as typeof rect;
    expect(node.transform.rotation).toBe(90);
    expect(input("Rot").value).toBe("90");
    // The center (22.5, 20) stays put: X/Y now show the rotated frame's origin.
    expect(input("X").value).toBe("37,5");
    expect(input("Y").value).toBe("10");
  });

  it("an unchanged value, Esc or a value that rounds to the same sends nothing", async () => {
    const rect = createRect({ width: 20, height: 10 });
    const { store, selection } = setup(docWith([rect]), [rect.id]);
    const width = input("An");
    await type(width, "20,00 mm");
    await type(width, "2 cm");
    await type(width, "20");
    fireEvent.focus(width);
    fireEvent.change(width, { target: { value: "33" } });
    const esc = fireEvent.keyDown(width, { key: "Escape" });
    expect(esc).toBe(false); // prevented: the shortcut (Deseleccionar) does not run
    expect(width.value).toBe("20");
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
    expect(width.value).toBe("40");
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
    expect(input("M", fill).value).toBe("0");
    await type(input("M", fill), "80");
    expect(store.execs).toHaveLength(1);
    expect(store.execs[0]!.label).toBe("Relleno");
    expect(store.execs[0]!.commands).toEqual([
      { type: "updateNode", id: rect.id, patch: { style: { fill: { space: "cmyk", c: 0, m: 80, y: 0, k: 0, a: 1 } } } },
    ]);
    expect(input("M", fill).value).toBe("80");
  });

  it("RGB document: hex field; Sin relleno clears the fill", async () => {
    const rect = createRect({ width: 20, height: 10 });
    const { store } = setup(docWith([rect]), [rect.id]);
    const fill = group("Relleno");
    expect(input("Hexadecimal", fill).value).toBe("#ffffff");
    await type(input("Hexadecimal", fill), "#ff8000");
    expect(store.execs.at(-1)!.commands).toEqual([
      { type: "updateNode", id: rect.id, patch: { style: { fill: { space: "rgb", r: 255, g: 128, b: 0, a: 1 } } } },
    ]);
    await type(input("Hexadecimal", fill), "#ff80", "blur");
    expect(store.execs).toHaveLength(1);
    expect(input("Hexadecimal", fill).getAttribute("aria-invalid")).toBe("true");

    fireEvent.click(within(fill).getByRole("button", { name: "Sin relleno" }));
    await settle();
    expect(store.execs.at(-1)!.commands).toEqual([{ type: "updateNode", id: rect.id, patch: { style: { fill: null } } }]);
    expect(input("Hexadecimal", group("Relleno")).value).toBe("");
  });

  it("stroke: width, cap and join; Sin trazo; a width on an object without stroke gives it one", async () => {
    const rect = createRect({ width: 20, height: 10 });
    const { store } = setup(docWith([rect]), [rect.id]);
    const stroke = group("Trazo");
    expect(input("Grosor", stroke).value).toBe("0,25");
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
    expect(field.value).toBe("50");
  });

  it("mixed fill channels show mixto; editing one applies it to all in one exec", async () => {
    const a = createRect({ style: { fill: cmyk(10, 20, 30, 40), stroke: null } }, "cmyk");
    const b = createRect({ style: { fill: cmyk(10, 50, 30, 40), stroke: null } }, "cmyk");
    const { store } = setup(docWith([a, b], "cmyk"), [a.id, b.id]);
    const fill = group("Relleno");
    expect(input("C", fill).value).toBe("10");
    expect(input("M", fill).value).toBe("");
    expect(input("M", fill).placeholder).toBe("mixto");
    await type(input("M", fill), "0");
    expect(store.execs).toHaveLength(1);
    expect(store.execs[0]!.commands.map((c) => c.type === "updateNode" && c.id)).toEqual([a.id, b.id]);
    expect(input("M", group("Relleno")).value).toBe("0");
  });

  it("the opacity slider previews while dragging and sends one exec on release", async () => {
    const rect = createRect();
    const { store } = setup(docWith([rect]), [rect.id]);
    const slider = screen.getByRole("slider", { name: "Deslizador de opacidad" }) as HTMLInputElement;
    fireEvent.input(slider, { target: { value: "70" } });
    fireEvent.input(slider, { target: { value: "40" } });
    expect(store.execs).toEqual([]);
    expect(store.preview).toEqual([{ type: "updateNode", id: rect.id, patch: { opacity: 0.4 } }]);
    expect(input("Opacidad").value).toBe("40");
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
    expect(input("X").value).toBe("40");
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
    expect(input("X").value).toBe("5");
  });

  it("context bar: 20 cm in An resizes to 200 mm and then shows 200; the unit is a label outside", async () => {
    const rect = createRect({ width: 20, height: 10, transform: at(5, 5) });
    const { store } = setup(docWith([rect]), [rect.id]);
    const width = input("An");
    expect(width.value).toBe("20");
    expect(width.parentElement!.querySelector(".unit")!.textContent).toBe("mm");
    await type(width, "20 cm");
    expect(store.execs).toHaveLength(1);
    expect(store.execs[0]!.label).toBe("Escalar");
    expect((store.doc.layers[0]!.children[0] as typeof rect).width).toBe(200);
    expect(input("An").value).toBe("200");
    await type(input("X"), "1 in");
    expect(store.execs.at(-1)).toEqual({
      label: "Mover",
      commands: [{ type: "updateNode", id: rect.id, patch: { transform: { x: 25.4, y: 5 } } }],
    });
    expect(input("X").value).toBe("25,4");
    expect(input("Rot").parentElement!.querySelector(".unit")!.textContent).toBe("°");
    expect(input("Opacidad").parentElement!.querySelector(".unit")!.textContent).toBe("%");
  });

  it("a letter that is no unit can't be typed in a measure field; pasting keeps only what fits", () => {
    const rect = createRect({ width: 20, height: 10 });
    setup(docWith([rect]), [rect.id]);
    const width = input("An");
    fireEvent.focus(width);
    expect(typeIn(width, "a")).toBe(false);
    expect(typeIn(width, "c")).toBe(true);
    fireEvent.change(width, { target: { value: "20a" } });
    expect(width.value).toBe("20");
    fireEvent.change(width, { target: { value: "abc 3 kg" } });
    expect(width.value).toBe("c 3 g");
  });

  it("arrow keys step the field by 1 mm (Shift: 10), one exec per press", async () => {
    const rect = createRect({ width: 20, height: 10, transform: at(5, 5) });
    const { store } = setup(docWith([rect]), [rect.id]);
    fireEvent.focus(input("X"));
    fireEvent.keyDown(input("X"), { key: "ArrowUp" });
    await settle();
    fireEvent.keyDown(input("X"), { key: "ArrowDown", shiftKey: true });
    await settle();
    expect(store.execs.map((e) => e.commands)).toEqual([
      [{ type: "updateNode", id: rect.id, patch: { transform: { x: 6, y: 5 } } }],
      [{ type: "updateNode", id: rect.id, patch: { transform: { x: -4, y: 5 } } }],
    ]);
    expect(input("X").value).toBe("-4");
    // A size never steps below 0.
    fireEvent.keyDown(input("Al"), { key: "ArrowDown", shiftKey: true });
    await settle();
    fireEvent.keyDown(input("Al"), { key: "ArrowDown" });
    await settle();
    expect(store.execs).toHaveLength(3);
    expect((store.doc.layers[0]!.children[0] as typeof rect).height).toBe(0);
  });

  it("arrow presses faster than the edits accumulate: two Up give +2, two Shift+Up +20", async () => {
    const rect = createRect({ width: 20, height: 10, transform: at(5, 5) });
    const { store } = setup(docWith([rect]), [rect.id]);
    const x = input("X");
    fireEvent.focus(x);
    fireEvent.keyDown(x, { key: "ArrowUp" });
    fireEvent.keyDown(x, { key: "ArrowUp" });
    await settle();
    expect((store.doc.layers[0]!.children[0] as typeof rect).transform.x).toBe(7);
    expect(store.execs).toHaveLength(2);
    fireEvent.keyDown(x, { key: "ArrowUp", shiftKey: true });
    fireEvent.keyDown(x, { key: "ArrowUp", shiftKey: true });
    await settle();
    expect((store.doc.layers[0]!.children[0] as typeof rect).transform.x).toBe(27);
    expect(input("X").value).toBe("27");
    // A press after the first edit landed but before the second did still adds up.
    const exec = store.exec.bind(store);
    const held: (() => void)[] = [];
    vi.spyOn(store, "exec").mockImplementation((commands, label) =>
      new Promise<void>((r) => held.push(() => void exec(commands, label).then(r))));
    fireEvent.keyDown(x, { key: "ArrowUp" });
    fireEvent.keyDown(x, { key: "ArrowUp" });
    await settle();
    act(() => held.shift()!()); // the first lands: X shows 28 while 29 is on its way
    await settle();
    expect(input("X").value).toBe("28");
    fireEvent.keyDown(x, { key: "ArrowUp" });
    for (let i = 0; i < 2; i++) {
      await settle();
      act(() => held.shift()!());
    }
    await settle();
    expect((store.doc.layers[0]!.children[0] as typeof rect).transform.x).toBe(30);
  });

  it("a channel typed with two decimals applies the one-decimal value it shows", async () => {
    const rect = createRect({ width: 20, height: 10 }, "cmyk");
    const { store } = setup(docWith([rect], "cmyk"), [rect.id]);
    await type(input("M", group("Relleno")), "20,55");
    expect(store.execs[0]!.commands).toEqual([
      { type: "updateNode", id: rect.id, patch: { style: { fill: { space: "cmyk", c: 0, m: 20.6, y: 0, k: 0, a: 1 } } } },
    ]);
    expect(input("M", group("Relleno")).value).toBe("20,6");
  });

  it("CMYK fields: only digits and a separator can be typed; 120 reverts and sends nothing", async () => {
    const rect = createRect({ width: 20, height: 10 }, "cmyk");
    const { store } = setup(docWith([rect], "cmyk"), [rect.id]);
    const fill = group("Relleno");
    const m = input("M", fill);
    expect(m.parentElement!.querySelector(".prefix")!.textContent).toBe("M");
    fireEvent.focus(m);
    for (const ch of ["a", "b", "c", "-", "%", " "]) expect(typeIn(m, ch)).toBe(false);
    expect(typeIn(m, "8")).toBe(true);
    expect(m.value).toBe("0");
    fireEvent.change(m, { target: { value: "M 8,5%" } });
    expect(m.value).toBe("8,5");
    fireEvent.change(m, { target: { value: "120" } });
    fireEvent.keyDown(m, { key: "Enter" });
    await settle();
    expect(store.execs).toEqual([]);
    expect(m.value).toBe("0");
    expect(m.getAttribute("aria-invalid")).toBe("true");
  });

  it("hex field: #f00 becomes #ff0000; letters beyond f can't be typed", async () => {
    const rect = createRect({ width: 20, height: 10 });
    const { store } = setup(docWith([rect]), [rect.id]);
    const hex = input("Hexadecimal", group("Relleno"));
    fireEvent.focus(hex);
    expect(typeIn(hex, "z")).toBe(false);
    expect(typeIn(hex, "F")).toBe(true);
    fireEvent.change(hex, { target: { value: "#zzf00" } });
    expect(hex.value).toBe("#f00");
    await type(hex, "#f00");
    expect(store.execs.at(-1)!.commands).toEqual([
      { type: "updateNode", id: rect.id, patch: { style: { fill: { space: "rgb", r: 255, g: 0, b: 0, a: 1 } } } },
    ]);
    expect(input("Hexadecimal", group("Relleno")).value).toBe("#ff0000");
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

describe("properties panel when nothing is selected vs artboard tool", () => {
  it("renders empty when nothing is selected so it does not repeat the context bar", () => {
    setup(docWith([createRect()]), []);
    expect(screen.queryByRole("group", { name: "Documento" })).toBeNull();
  });

  it("shows the name, page size and color mode when the artboard tool is active", () => {
    const { view } = setup(docWith([createRect()]), []);
    act(() => view.setTool("artboard"));
    const props = group("Documento");
    expect(within(props).getByText("Caja")).toBeTruthy();
    expect(within(props).getByText("210 × 297 mm")).toBeTruthy();
    expect(within(props).getByRole("button", { name: "RGB" }).getAttribute("aria-pressed")).toBe("true");
    expect(within(props).getByRole("button", { name: "CMYK" }).getAttribute("aria-pressed")).toBe("false");
  });

  it("changing the color mode in artboard tool warns that the conversion is approximate, then converts in one exec", async () => {
    const rect = createRect();
    const { store, view } = setup(docWith([rect]), []);
    act(() => view.setTool("artboard"));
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
    const dock = screen.getByRole("complementary", { name: "Panel lateral" });
    fireEvent.click(within(dock).getByRole("button", { name: "Transparencia" }));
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

describe("image section", () => {
  function withAsset(nodes: SceneNode[]): VectorDocument {
    const doc = docWith(nodes);
    doc.assets["img1"] = { id: "img1", kind: "image", mime: "image/png", path: "assets/foto.png", name: "foto.png", width: 640, height: 480 };
    return doc;
  }

  it("shows the file name and the pixel size; a loose image has no fit option", () => {
    const img = createImage("img1");
    setup(withAsset([img]), [img.id]);
    const s = group("Imagen");
    expect(s.textContent).toContain("foto.png");
    expect(s.textContent).toContain("640 × 480 px");
    expect(within(s).queryByRole("button", { name: "Encajar" })).toBeNull();
  });

  it("inside a clip group, images default to Libre and choosing Encajar sends updateNode {fit: fit} as Ajuste de imagen", async () => {
    const mask = createRect({ name: "marco" });
    const img = createImage("img1");
    const clip = createGroup([mask, img], { clip: true });
    const { store } = setup(withAsset([clip]), [img.id]);
    const s = group("Ajuste en la máscara");
    expect(within(s).getByRole("button", { name: "Libre" }).getAttribute("aria-pressed")).toBe("true");
    expect(within(s).getByRole("button", { name: "Cubrir" }).getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(within(s).getByRole("button", { name: "Encajar" }));
    await settle();
    expect(store.execs).toHaveLength(1);
    expect(store.execs[0]!.label).toBe("Ajuste de imagen");
    expect(store.execs[0]!.commands).toEqual([{ type: "updateNode", id: img.id, patch: { fit: "fit" } }]);
  });

  it("context bar offers Máscara and Contenido buttons for a clipping group to switch selection cleanly", () => {
    const mask = createRect({ name: "marco" });
    const img = createImage("img1", { name: "perro" });
    const clip = createGroup([mask, img], { name: "recorte", clip: true });
    const { selection } = setup(withAsset([clip]), [clip.id]);

    const bar = document.querySelector(".contextbar")!;
    const maskBtn = within(bar as HTMLElement).getByRole("button", { name: "Máscara" });
    const contentBtn = within(bar as HTMLElement).getByRole("button", { name: "Contenido" });
    expect(maskBtn.getAttribute("aria-pressed")).toBe("false");
    expect(contentBtn.getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(maskBtn);
    expect(selection.scope).toBe(clip.id);
    expect(selection.ids).toEqual([mask.id]);
    expect(within(bar as HTMLElement).getByRole("button", { name: "Máscara" }).getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(contentBtn);
    expect(selection.scope).toBe(clip.id);
    expect(selection.ids).toEqual([img.id]);
    expect(within(bar as HTMLElement).getByRole("button", { name: "Contenido" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("the mask itself, even an image, has no fit option", () => {
    const img = createImage("img1");
    const clip = createGroup([img, createRect()], { clip: true });
    setup(withAsset([clip]), [img.id]);
    expect(screen.queryByRole("group", { name: "Ajuste en la máscara" })).toBeNull();
  });

  it("the context bar names the scope group before the selection", () => {
    const a = createRect({ name: "a" });
    const g = createGroup([a], { name: "caja" });
    const { selection } = setup(docWith([g]), [a.id]);
    act(() => selection.enter(g.id));
    act(() => selection.set([a.id]));
    expect(document.querySelector(".contextbar")!.textContent).toContain("Grupo «caja» ›");
  });

  it("Reemplazar imagen opens the image picker and replaces the asset preserving aspect ratio centered", async () => {
    const img = createImage("img1", { width: 40, height: 60, transform: at(10, 20), fit: "keep" });
    const doc = withAsset([img]);
    doc.assets["img2"] = { id: "img2", kind: "image", mime: "image/png", path: "assets/nuevo.png", name: "nuevo.png", width: 1000, height: 1000 };
    const store = new FakeDocStore(doc);
    const selection = new Selection();
    selection.set([img.id]);
    const show = vi.fn();
    const flows = { show } as unknown as Parameters<typeof PropertiesPanel>[0]["flows"];
    render(
      <DocStoreContext.Provider value={store as unknown as DocStore}>
        <PropertiesPanel selection={selection} flows={flows} />
      </DocStoreContext.Provider>,
    );

    const btn = within(group("Imagen")).getByRole("button", { name: "Reemplazar imagen…" });
    fireEvent.click(btn);
    expect(show).toHaveBeenCalledWith({
      kind: "import",
      title: "Reemplazar imagen",
      confirmLabel: "Reemplazar",
      pickImage: expect.any(Function),
    });

    const pickImage = show.mock.calls[0]![0].pickImage as (assetId: string) => void;
    act(() => pickImage("img2"));
    await settle();

    expect(store.execs).toHaveLength(1);
    expect(store.execs[0]!.label).toBe("Reemplazar imagen");
    const updated = store.doc.layers[0]!.children[0] as typeof img;
    expect(updated.asset).toBe("img2");
    // 1000x1000 contained in 40x60 -> 40x40 centered at (30, 50) -> origin (10, 30)
    expect(updated.width).toBeCloseTo(40, 6);
    expect(updated.height).toBeCloseTo(40, 6);
    expect(updated.transform.x).toBeCloseTo(10, 6);
    expect(updated.transform.y).toBeCloseTo(30, 6);
  });

  it("Reemplazar imagen unbinds an asset variable and keeps mask auto-fit when inside a clip group", async () => {
    const mask = createRect({ width: 50, height: 50 });
    const img = createImage("img1", {
      width: 40,
      height: 60,
      fit: "fill",
      bindings: [{ property: "asset", variable: "foto" }],
    });
    const clip = createGroup([mask, img], { clip: true });
    const doc = withAsset([clip]);
    doc.assets["img2"] = { id: "img2", kind: "image", mime: "image/png", path: "assets/nuevo.png", name: "nuevo.png", width: 1000, height: 500 };
    const store = new FakeDocStore(doc);
    const selection = new Selection();
    selection.set([img.id]);
    const show = vi.fn();
    const flows = { show } as unknown as Parameters<typeof PropertiesPanel>[0]["flows"];
    render(
      <DocStoreContext.Provider value={store as unknown as DocStore}>
        <PropertiesPanel selection={selection} flows={flows} />
      </DocStoreContext.Provider>,
    );

    fireEvent.click(within(group("Imagen")).getByRole("button", { name: "Reemplazar imagen…" }));
    const pickImage = show.mock.calls[0]![0].pickImage as (assetId: string) => void;
    act(() => pickImage("img2"));
    await settle();

    expect(store.execs[0]!.commands).toEqual([
      { type: "updateNode", id: img.id, patch: { asset: "img2", bindings: [] } },
    ]);
  });
});

describe("transform section in properties panel", () => {
  it("shows X, Y, W, H, R relative to chosen 9-point anchor and edits them precisely", async () => {
    const rect = createRect({ width: 20, height: 10, transform: at(10, 20) });
    const { store } = setup(docWith([rect]), [rect.id]);
    const tf = group("Transformar");

    expect(input("Posición X", tf).value).toBe("10");
    expect(input("Posición Y", tf).value).toBe("20");
    expect(input("Ancho", tf).value).toBe("20");
    expect(input("Alto", tf).value).toBe("10");
    expect(input("Rotación", tf).value).toBe("0");

    // Switch anchor to center: X/Y now read center (20, 25)
    fireEvent.click(within(tf).getByRole("button", { name: "Anclaje: centro" }));
    expect(input("Posición X", tf).value).toBe("20");
    expect(input("Posición Y", tf).value).toBe("25");

    // Move center X to 50 -> origin shifts from 10 to 40
    await type(input("Posición X", tf), "50");
    let node = store.doc.layers[0]!.children[0] as typeof rect;
    expect(node.transform.x).toBeCloseTo(40, 6);
    expect(node.transform.y).toBeCloseTo(20, 6);

    // Lock aspect ratio and change width to 40 around center (50, 25) -> 40x20 at (30, 15)
    const link = within(tf).getByRole("button", { name: "Mantener proporción" });
    expect(link.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(link);
    expect(link.getAttribute("aria-pressed")).toBe("true");
    await type(input("Ancho", tf), "40");
    node = store.doc.layers[0]!.children[0] as typeof rect;
    expect(node.width).toBeCloseTo(40, 6);
    expect(node.height).toBeCloseTo(20, 6);
    expect(node.transform.x).toBeCloseTo(30, 6);
    expect(node.transform.y).toBeCloseTo(15, 6);

    // Rotate +90° around center (50, 25)
    fireEvent.click(within(tf).getByRole("button", { name: "Rotar 90° a la derecha" }));
    await settle();
    node = store.doc.layers[0]!.children[0] as typeof rect;
    expect(node.transform.rotation).toBe(90);
    expect(input("Rotación", tf).value).toBe("90");
    expect(input("Posición X", tf).value).toBe("50");
    expect(input("Posición Y", tf).value).toBe("25");
  });

  it("defaults aspect-ratio lock ON for a single image and persists anchor across selections", async () => {
    const img = createImage("img1", { width: 40, height: 20, transform: at(0, 0) });
    const rect = createRect({ width: 10, height: 10, transform: at(50, 50) });
    const doc = docWith([img, rect]);
    doc.assets["img1"] = { id: "img1", kind: "image", mime: "image/png", path: "assets/a.png", name: "a.png", width: 400, height: 200 };
    const { store, selection } = setup(doc, [img.id]);

    const tf = group("Transformar");
    expect(within(tf).getByRole("button", { name: "Mantener proporción" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(within(tf).getByRole("button", { name: "Anclaje: abajo derecha" }));
    expect(input("Posición X", tf).value).toBe("40");
    expect(input("Posición Y", tf).value).toBe("20");

    // Resizing height to 10 scales width to 20 keeping (40, 20) fixed -> origin (20, 10)
    await type(input("Alto", tf), "10");
    const updatedImg = store.doc.layers[0]!.children[0] as typeof img;
    expect(updatedImg.width).toBeCloseTo(20, 6);
    expect(updatedImg.height).toBeCloseTo(10, 6);
    expect(updatedImg.transform.x).toBeCloseTo(20, 6);
    expect(updatedImg.transform.y).toBeCloseTo(10, 6);

    // Switching selection keeps the chosen bottom-right anchor
    act(() => selection.set([rect.id]));
    const tf2 = group("Transformar");
    expect(within(tf2).getByRole("button", { name: "Anclaje: abajo derecha" }).getAttribute("aria-pressed")).toBe("true");
    expect(input("Posición X", tf2).value).toBe("60");
    expect(input("Posición Y", tf2).value).toBe("60");
  });
});

describe("live geometry", () => {
  it.each([
    ["Posición X", "50", { transform: { ...at(50, 20) } }],
    ["Ancho", "40", { width: 40 }],
    ["Alto", "35", { height: 35 }],
    ["Rotación", "90", { transform: { rotation: 90 } }],
    ["Superior izquierda", "3", { radius: [3, 3, 3, 3] }],
    ["Grosor", "2", { style: { stroke: { width: 2 } } }],
    ["An", "40", { width: 40 }],
  ])("%s shows on the canvas while typed and is one edit on Enter", async (label, text, expected) => {
    const rect = createRect({ width: 20, height: 10, transform: at(10, 20) });
    const { store } = setup(docWith([rect]), [rect.id]);
    const field = screen.getByLabelText(label);
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: text } });
    expect(store.execs).toHaveLength(0);
    expect(store.displayDocument.layers[0]!.children[0]).toMatchObject(expected);
    expect(store.doc.layers[0]!.children[0]).toEqual(rect);
    fireEvent.keyDown(field, { key: "Enter" });
    await settle();
    expect(store.execs).toHaveLength(1);
    expect(store.preview).toBeNull();
    expect(store.doc.layers[0]!.children[0]).toMatchObject(expected);
  });
});
