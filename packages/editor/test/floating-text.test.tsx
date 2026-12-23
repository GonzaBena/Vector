import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { createText, type TextNode } from "@vector/core";
import { resetLastFont } from "../src/tools/text";
import { bar, canvas, fakeLayout, mountEditor, selectAll, settle } from "./floating-support";

vi.mock("../src/net/api", async (original) => ({
  ...(await original<typeof import("../src/net/api")>()),
  listFonts: async () => [
    { family: "Noto Sans", faces: [{ weight: 400, style: "normal" }, { weight: 700, style: "normal" }] },
    { family: "Noto Serif", faces: [{ weight: 400, style: "normal" }, { weight: 600, style: "normal" }, { weight: 400, style: "italic" }] },
    { family: "Solo", faces: [{ weight: 400, style: "normal" }] },
  ],
  fetchFont: async () => {
    throw new Error("no font files in this test");
  },
}));

beforeEach(() => {
  localStorage.clear();
  fakeLayout();
});
afterEach(() => {
  cleanup();
  resetLastFont();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const text = (id: string, family = "Noto Serif", size = 12, weight = 400) =>
  createText({ id, content: "Hola", width: 40, height: 10, transform: { x: 80, y: 70, rotation: 0, scaleX: 1, scaleY: 1 }, font: { family, weight, style: "normal", size } });
const button = (name: string) => within(bar()!).getByRole("button", { name }) as HTMLButtonElement;
const size = () => within(bar()!).getByRole("textbox", { name: "Tamaño" }) as HTMLInputElement;

async function open(...nodes: TextNode[]) {
  const { store } = mountEditor(nodes);
  selectAll();
  await settle();
  const sent = () => store.execs.map((e) => e.commands);
  return { store, sent };
}
const click = async (el: HTMLElement) => {
  fireEvent.click(el);
  await settle();
};

describe("text controls", () => {
  it("each control sends what the panel's sends, in one step", async () => {
    const { sent } = await open(text("t1"));
    const font = { family: "Noto Serif", weight: 400, style: "normal", size: 12 };
    await click(button("Negrita"));
    expect(sent().at(-1)).toEqual([{ type: "updateNode", id: "t1", patch: { font: { ...font, weight: 600 } } }]);
    expect(button("Negrita").getAttribute("aria-pressed")).toBe("true");
    await click(button("Negrita"));
    await click(button("Cursiva"));
    expect(sent().at(-1)).toEqual([{ type: "updateNode", id: "t1", patch: { font: { ...font, style: "italic" } } }]);
    await click(button("Centro"));
    expect(sent().at(-1)).toEqual([{ type: "updateNode", id: "t1", patch: { align: "center" } }]);
    await click(button("Aumentar tamaño"));
    expect(sent().at(-1)).toEqual([{ type: "updateNode", id: "t1", patch: { font: { ...font, style: "italic", size: 13 } } }]);
    await click(button("Fuente"));
    await click(within(bar()!).getByRole("option", { name: "Noto Sans" }));
    expect(sent().at(-1)).toEqual([{ type: "updateNode", id: "t1", patch: { font: { family: "Noto Sans", weight: 400, style: "normal", size: 13 } } }]);
    expect(sent()).toHaveLength(6);
  });

  it("typing a size sets it", async () => {
    const { sent } = await open(text("t1"));
    fireEvent.change(size(), { target: { value: "30" } });
    fireEvent.keyDown(size(), { key: "Enter" });
    await settle();
    expect(sent()).toEqual([[{ type: "updateNode", id: "t1", patch: { font: { family: "Noto Serif", weight: 400, style: "normal", size: 30 } } }]]);
  });

  it("a size still being typed is kept when the canvas is pressed elsewhere", async () => {
    const { store } = await open(text("t1"));
    act(() => size().focus());
    fireEvent.change(size(), { target: { value: "40" } });
    fireEvent.pointerDown(canvas(), { button: 0, pointerId: 1, clientX: 60, clientY: 700 });
    fireEvent.pointerUp(canvas(), { pointerId: 1, clientX: 60, clientY: 700 });
    await settle();
    expect(bar()).toBeNull();
    expect((store.doc.layers[0]!.children[0] as TextNode).font.size).toBe(40);
  });

  it("Escape in a field drops what was typed and leaves the bar; the text stays selected", async () => {
    const { store } = await open(text("t1"));
    act(() => size().focus());
    fireEvent.change(size(), { target: { value: "40" } });
    fireEvent.keyDown(size(), { key: "Escape", code: "Escape" });
    await settle();
    expect(document.activeElement).toBe(document.body);
    expect(size().value).toBe("12");
    expect(store.execs).toEqual([]);
  });

  it("says why a style is not available", async () => {
    await open(text("t1", "Solo"));
    expect(button("Negrita").disabled).toBe(true);
    expect(button("Negrita").title).toBe("Solo no tiene negrita");
    expect(button("Cursiva").disabled).toBe(true);
    expect(button("Cursiva").title).toBe("Solo no tiene cursiva");
  });

  it("different sizes read mixto and + adds 1 to each", async () => {
    const { store, sent } = await open(text("t1", "Noto Sans", 12), text("t2", "Noto Sans", 20));
    expect(size().placeholder).toBe("mixto");
    await click(button("Aumentar tamaño"));
    expect((store.doc.layers[0]!.children as TextNode[]).map((t) => t.font.size)).toEqual([13, 21]);
    expect(sent()).toHaveLength(1);
  });

  it("N while typing commits the text first; the text stays selected", async () => {
    const { store } = await open(text("t1"));
    // The text is at the middle of the page, and the page at the middle of the canvas.
    fireEvent.click(screen.getByRole("button", { name: "Texto (T)" }));
    fireEvent.pointerDown(canvas(), { button: 0, pointerId: 1, clientX: 500, clientY: 400 });
    fireEvent.pointerUp(canvas(), { pointerId: 1, clientX: 500, clientY: 400 });
    await settle();
    const input = screen.getByLabelText("Editor de texto");
    fireEvent.input(input, { target: { value: "Hola!" } });
    await click(button("Negrita"));
    await settle();
    expect(store.execs.map((e) => e.label)).toEqual(["Texto", "Fuente"]);
    const t = store.doc.layers[0]!.children[0] as TextNode;
    expect([t.content, t.font.weight]).toEqual(["Hola!", 600]);
    expect(bar()).toBeTruthy();
  });

  it("when they do not fit, alignment, K and N go to ⋯; font and size stay", async () => {
    fakeLayout(290);
    const { sent } = await open(text("t1"));
    expect(within(bar()!).queryByRole("button", { name: "Negrita" })).toBeNull();
    expect(button("Fuente")).toBeTruthy();
    expect(size()).toBeTruthy();
    await click(button("Más acciones"));
    const menu = screen.getByRole("menu", { name: "Más acciones" });
    const names = within(menu).getAllByRole("menuitem").map((m) => m.textContent);
    expect(names.slice(0, 5)).toEqual(["Negrita", "Cursiva", "✓Izquierda", "Centro", "Derecha"]);
    await click(within(menu).getByRole("menuitem", { name: "Centro" }));
    expect(sent()).toEqual([[{ type: "updateNode", id: "t1", patch: { align: "center" } }]]);
  });

  it("the arrows in the font search do not leave it", async () => {
    await open(text("t1"));
    await click(button("Fuente"));
    const search = within(bar()!).getByRole("textbox", { name: "Buscar fuente" });
    act(() => search.focus());
    fireEvent.keyDown(search, { key: "ArrowRight" });
    expect(document.activeElement).toBe(search);
  });
});
