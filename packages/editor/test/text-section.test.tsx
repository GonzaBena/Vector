import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { createDocument, createText, type TextNode, type VectorDocument } from "@vector/core";
import type { DocStore } from "../src/doc/doc-store";
import { DocStoreContext } from "../src/doc/store-context";
import { Selection } from "../src/edit/selection";
import { measureFrame, type FontSupport } from "../src/tools/types";
import { lastUsedFont, resetLastFont } from "../src/tools/text";
import { actionGuards } from "../src/actions/registry";
import { TextEditing, TextEditSession } from "../src/edit/text-edit";
import type { ToolContext } from "../src/tools/types";
import { PropertiesPanel } from "../src/ui/PropertiesPanel";
import { FakeDocStore } from "./fake-doc-store";

afterEach(() => {
  cleanup();
  actionGuards.clear();
  resetLastFont();
});

const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 0)));
const group = (name: string) => screen.getByRole("group", { name });
const field = (name: string, scope: HTMLElement = document.body) => within(scope).getByRole("textbox", { name }) as HTMLInputElement;

const FAMILIES = [
  { family: "Noto Sans", faces: [400, 700].map((weight) => ({ weight, style: "normal" as const })) },
  { family: "Noto Serif", faces: [300, 400, 600].map((weight) => ({ weight, style: "normal" as const })).concat([{ weight: 400, style: "italic" as never }]) },
];

function setup(
  nodes: TextNode[],
  ids = nodes.map((n) => n.id),
  assets: VectorDocument["assets"] = {},
  families = FAMILIES,
  ensure = true,
  extraFonts: Partial<FontSupport> = {},
) {
  const doc = createDocument();
  doc.layers[0]!.children = nodes;
  doc.assets = assets;
  const store = new FakeDocStore(doc);
  const selection = new Selection();
  selection.set(ids);
  const ensured: unknown[][] = [];
  const fonts: { current: FontSupport } = {
    current: {
      ensureFont: async (...a) => (ensured.push(a), ensure),
      listFonts: async () => families,
      ...extraFonts,
    },
  };
  render(
    <DocStoreContext.Provider value={store as unknown as DocStore}>
      <PropertiesPanel selection={selection} measure={{ current: measureFrame }} fonts={fonts} />
    </DocStoreContext.Provider>,
  );
  return { store, ensured, selection };
}

const sans = (p: Partial<TextNode> = {}) =>
  createText({ content: "Hola", font: { family: "Noto Sans", weight: 700, style: "normal", size: 12 }, ...p });

async function type(el: HTMLElement, text: string) {
  fireEvent.focus(el);
  fireEvent.change(el, { target: { value: text } });
  fireEvent.keyDown(el, { key: "Enter" });
  await settle();
}

describe("text section", () => {
  it("choosing Noto Serif on a Noto Sans 700 picks the closest weight (600) in one exec", async () => {
    const t = sans();
    const { store, ensured } = setup([t]);
    await settle();
    fireEvent.click(within(group("Fuente")).getByRole("button", { name: "Fuente" }));
    fireEvent.click(within(screen.getByRole("listbox", { name: "Fuentes" })).getByRole("option", { name: "Noto Serif" }));
    await settle();
    expect(store.execs).toHaveLength(1);
    expect(store.execs[0]!.commands).toEqual([
      { type: "updateNode", id: t.id, patch: { font: { family: "Noto Serif", weight: 600, style: "normal", size: 12 } } },
    ]);
    expect(ensured).toEqual([["Noto Serif", 600, "normal"]]);
  });

  it("lists embedded families before the system ones and filters by search", async () => {
    const t = sans();
    setup([t], undefined, { f1: { id: "f1", kind: "font", mime: "font/ttf", path: "a.ttf", name: "a", family: "Zeta", weight: 400, style: "normal" } });
    await settle();
    fireEvent.click(within(group("Fuente")).getByRole("button", { name: "Fuente" }));
    expect(within(screen.getByRole("listbox", { name: "Fuentes" })).getAllByRole("option").map((o) => o.textContent)).toEqual(["Zeta", "Noto Sans", "Noto Serif"]);
    fireEvent.change(screen.getByRole("textbox", { name: "Buscar fuente" }), { target: { value: "serif" } });
    expect(within(screen.getByRole("listbox", { name: "Fuentes" })).getAllByRole("option").map((o) => o.textContent)).toEqual(["Noto Serif"]);
  });

  it("the face list names the weights and a weight change is one exec", async () => {
    const t = sans();
    const { store } = setup([t]);
    await settle();
    const weight = within(group("Fuente")).getByRole("combobox", { name: "Peso" }) as HTMLSelectElement;
    expect([...weight.options].map((o) => o.textContent)).toEqual(["400 Regular", "700 Bold"]);
    fireEvent.change(weight, { target: { value: "400" } });
    await settle();
    expect(store.execs[0]!.commands).toEqual([
      { type: "updateNode", id: t.id, patch: { font: { family: "Noto Sans", weight: 400, style: "normal", size: 12 } } },
    ]);
  });

  it("italic is offered only when the family has it", async () => {
    setup([sans()]);
    await settle();
    expect((screen.getByRole("checkbox", { name: "Cursiva" }) as HTMLInputElement).disabled).toBe(true);
  });

  it("two texts of 12 and 14 pt show mixto; typing 16 sends one exec with both", async () => {
    const a = sans();
    const b = sans({ font: { family: "Noto Sans", weight: 700, style: "normal", size: 14 } });
    const { store } = setup([a, b]);
    const size = field("Tamaño");
    expect(size.value).toBe("");
    expect(size.placeholder).toBe("mixto");
    await type(size, "16");
    expect(store.execs).toHaveLength(1);
    expect(store.execs[0]!.commands).toEqual([
      { type: "updateNode", id: a.id, patch: { font: { family: "Noto Sans", weight: 700, style: "normal", size: 16 } } },
      { type: "updateNode", id: b.id, patch: { font: { family: "Noto Sans", weight: 700, style: "normal", size: 16 } } },
    ]);
  });

  it("line height takes a comma and stays within 0,5 and 5", async () => {
    const t = sans();
    const { store } = setup([t]);
    expect(field("Interlineado").value).toBe("1,2");
    await type(field("Interlineado"), "1,5");
    expect(store.execs[0]!.commands).toEqual([{ type: "updateNode", id: t.id, patch: { lineHeight: 1.5 } }]);
    await type(field("Interlineado"), "9");
    expect(store.execs).toHaveLength(1);
  });

  it("a missing font shows the notice; an embedded or system one does not", async () => {
    setup([sans({ font: { family: "Inexistente", weight: 400, style: "normal", size: 12 } })]);
    await settle();
    expect(screen.getByRole("alert").textContent).toBe("Falta la fuente «Inexistente». Elegí otra.");
  });

  it("no notice for a system family", async () => {
    setup([sans()]);
    await settle();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("Tipo Caja on a point text sends mode box with its measured frame; Overflow only for boxes", async () => {
    const t = sans({ width: 30, height: 8 });
    const { store } = setup([t]);
    expect(screen.queryByRole("button", { name: "Reducir" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Caja" }));
    await settle();
    expect(store.execs[0]!.commands).toEqual([
      { type: "updateNode", id: t.id, patch: { mode: "box", width: 30, height: 8 } },
    ]);
    expect(screen.getByRole("button", { name: "Reducir" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Recortar" }));
    await settle();
    expect(store.execs[1]!.commands).toEqual([{ type: "updateNode", id: t.id, patch: { overflow: "visible" } }]);
    fireEvent.click(screen.getByRole("button", { name: "Punto" }));
    await settle();
    expect(store.execs[2]!.commands).toEqual([{ type: "updateNode", id: t.id, patch: { mode: "point" } }]);
  });

  it("alignment buttons send align (including justify)", async () => {
    const t = sans();
    const { store } = setup([t]);
    fireEvent.click(screen.getByRole("button", { name: "Centro" }));
    await settle();
    expect(store.execs[0]!.commands).toEqual([{ type: "updateNode", id: t.id, patch: { align: "center" } }]);
    fireEvent.click(screen.getByRole("button", { name: "Justificar" }));
    await settle();
    expect(store.execs[1]!.commands).toEqual([{ type: "updateNode", id: t.id, patch: { align: "justify" } }]);
  });

  it("vertical alignment buttons send verticalAlign", async () => {
    const t = sans({ mode: "box", width: 50, height: 30 });
    const { store } = setup([t]);
    expect(screen.getByRole("button", { name: "Arriba" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Medio" }));
    await settle();
    expect(store.execs[0]!.commands).toEqual([{ type: "updateNode", id: t.id, patch: { verticalAlign: "middle" } }]);
    fireEvent.click(screen.getByRole("button", { name: "Abajo" }));
    await settle();
    expect(store.execs[1]!.commands).toEqual([{ type: "updateNode", id: t.id, patch: { verticalAlign: "bottom" } }]);
  });

  it("character, word and paragraph spacing fields convert and validate", async () => {
    const t = sans();
    const { store } = setup([t]);
    expect(field("Espaciado entre caracteres").value).toBe("0");
    await type(field("Espaciado entre caracteres"), "12,5");
    expect(store.execs[0]!.commands).toEqual([{ type: "updateNode", id: t.id, patch: { letterSpacing: 0.125 } }]);

    await type(field("Espaciado entre palabras"), "-10");
    expect(store.execs[1]!.commands).toEqual([{ type: "updateNode", id: t.id, patch: { wordSpacing: -0.1 } }]);

    await type(field("Espaciado entre párrafos"), "0,5");
    expect(store.execs[2]!.commands).toEqual([{ type: "updateNode", id: t.id, patch: { paragraphSpacing: 0.5 } }]);

    // Out-of-range values are rejected
    await type(field("Espaciado entre caracteres"), "999");
    await type(field("Espaciado entre párrafos"), "99");
    expect(store.execs).toHaveLength(3);
  });

  it("ligatures and kerning checkboxes default on, toggle, and handle mixed selection", async () => {
    const a = sans({ ligatures: true, kerning: true });
    const b = sans({ ligatures: false, kerning: true });
    const { store } = setup([a, b]);
    const liga = screen.getByRole("checkbox", { name: "Ligaduras" }) as HTMLInputElement;
    const kern = screen.getByRole("checkbox", { name: "Kerning" }) as HTMLInputElement;
    expect(liga.indeterminate).toBe(true);
    expect(kern.checked).toBe(true);
    fireEvent.click(kern);
    await settle();
    expect(store.execs[0]!.commands).toEqual([
      { type: "updateNode", id: a.id, patch: { kerning: false } },
      { type: "updateNode", id: b.id, patch: { kerning: false } },
    ]);
    fireEvent.click(liga);
    await settle();
    expect(store.execs[1]!.commands).toEqual([
      { type: "updateNode", id: b.id, patch: { ligatures: true } },
    ]);
  });

  it("text case and decoration controls send textTransform, underline and strikethrough", async () => {
    const t = sans();
    const { store } = setup([t]);
    fireEvent.click(screen.getByRole("button", { name: "Mayúsculas" }));
    await settle();
    expect(store.execs[0]!.commands).toEqual([{ type: "updateNode", id: t.id, patch: { textTransform: "uppercase" } }]);

    fireEvent.click(screen.getByRole("button", { name: "Subrayado" }));
    await settle();
    expect(store.execs[1]!.commands).toEqual([{ type: "updateNode", id: t.id, patch: { underline: true } }]);

    fireEvent.click(screen.getByRole("button", { name: "Tachado" }));
    await settle();
    expect(store.execs[2]!.commands).toEqual([{ type: "updateNode", id: t.id, patch: { strikethrough: true } }]);
  });

  it("line height steps smoothly by 0,1 on ArrowUp", async () => {
    const t = sans();
    const { store } = setup([t]);
    const lh = field("Interlineado");
    fireEvent.keyDown(lh, { key: "ArrowUp" });
    await settle();
    expect(store.execs[0]!.commands).toEqual([{ type: "updateNode", id: t.id, patch: { lineHeight: 1.3 } }]);
  });

  it("does not render a text content textarea (text content is edited on the canvas)", () => {
    const t = sans();
    setup([t]);
    expect(screen.queryByRole("textbox", { name: "Texto" })).toBeNull();
  });

  it("picking a font makes it the font of the next new text", async () => {
    const t = sans();
    setup([t]);
    await settle();
    fireEvent.click(within(group("Fuente")).getByRole("button", { name: "Fuente" }));
    fireEvent.click(within(screen.getByRole("listbox", { name: "Fuentes" })).getByRole("option", { name: "Noto Serif" }));
    await settle();
    expect(lastUsedFont()).toEqual({ family: "Noto Serif", weight: 600, style: "normal", size: 12 });
  });
});

describe("text section: faces and edit sessions", () => {
  it("a weight one family lacks snaps to that family's closest face", async () => {
    const a = sans({ font: { family: "Noto Sans", weight: 400, style: "normal", size: 12 } });
    const b = sans({ font: { family: "Noto Serif", weight: 400, style: "normal", size: 12 } });
    const { store } = setup([a, b]);
    await settle();
    fireEvent.change(screen.getByRole("combobox", { name: "Peso" }), { target: { value: "700" } });
    await settle();
    const weights = store.execs[0]!.commands.map((c) => (c as unknown as { patch: { font: { weight: number } } }).patch.font.weight);
    expect(weights).toEqual([700, 600]);
  });

  it("italic on 700 where the italic exists only at 400 ends at 400 italic; the weight list follows the style", async () => {
    const t = createText({ content: "x", font: { family: "Noto Serif", weight: 600, style: "normal", size: 12 } });
    const { store } = setup([t]);
    await settle();
    const weight = screen.getByRole("combobox", { name: "Peso" }) as HTMLSelectElement;
    expect([...weight.options].map((o) => o.value)).toEqual(["300", "400", "600"]);
    fireEvent.click(screen.getByRole("checkbox", { name: "Cursiva" }));
    await settle();
    expect(store.execs[0]!.commands).toEqual([
      { type: "updateNode", id: t.id, patch: { font: { family: "Noto Serif", weight: 400, style: "italic", size: 12 } } },
    ]);
    expect([...(screen.getByRole("combobox", { name: "Peso" }) as HTMLSelectElement).options].map((o) => o.value)).toEqual(["400"]);
  });

  it("Cursiva is disabled when no selected family has italic", async () => {
    setup([sans()]);
    await settle();
    expect((screen.getByRole("checkbox", { name: "Cursiva" }) as HTMLInputElement).disabled).toBe(true);
  });

  it("a face that cannot be loaded shows the missing-font alert", async () => {
    setup([sans()], undefined, {}, FAMILIES, false);
    await settle();
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.change(screen.getByRole("combobox", { name: "Peso" }), { target: { value: "400" } });
    await settle();
    expect(screen.getByRole("alert").textContent).toBe("Falta la fuente «Noto Sans». Elegí otra.");
  });

  it("shows no alert before the system list arrives", () => {
    setup([sans({ font: { family: "Inexistente", weight: 400, style: "normal", size: 12 } })]);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a size of 12 reads 12 without needing a content textarea", () => {
    const t = sans({ content: "Hola {{nombre}}" });
    setup([t]);
    expect(field("Tamaño").value).toBe("12");
    expect(screen.queryByRole("textbox", { name: "Texto" })).toBeNull();
  });

  it("with the text being edited on the canvas, its session commits before the panel's exec", async () => {
    const t = sans({ content: "Hola" });
    const { store, selection } = setup([t]);
    const editing = new TextEditing();
    const session = new TextEditSession({ id: t.id }, store as unknown as DocStore);
    editing.begin(session, { selection } as unknown as ToolContext, null);
    actionGuards.add(editing.commitPending);
    session.input("Hola!", 5, 5);
    fireEvent.click(screen.getByRole("button", { name: "Centro" }));
    await settle();
    await settle();
    expect(store.execs.map((e) => e.label)).toEqual(["Texto", "Alineación"]);
    expect((store.doc.layers[0]!.children[0] as TextNode).content).toBe("Hola!");
    expect((store.doc.layers[0]!.children[0] as TextNode).align).toBe("center");
  });

  it("FontPicker keyboard navigation: ArrowDown twice + Enter picks the 3rd family and updates aria-activedescendant", async () => {
    const t = sans();
    const families = [
      ...FAMILIES,
      { family: "Roboto", faces: [{ weight: 400, style: "normal" as const }] },
    ];
    const { store } = setup([t], undefined, {}, families);
    await settle();
    fireEvent.click(within(group("Fuente")).getByRole("button", { name: "Fuente" }));
    const search = screen.getByRole("textbox", { name: "Buscar fuente" });
    const opts = within(screen.getByRole("listbox", { name: "Fuentes" })).getAllByRole("option");
    expect(opts.map((o) => o.textContent)).toEqual(["Noto Sans", "Noto Serif", "Roboto"]);
    expect(search.getAttribute("aria-activedescendant")).toBe(opts[0]!.id);
    fireEvent.keyDown(search, { key: "ArrowDown" });
    expect(search.getAttribute("aria-activedescendant")).toBe(opts[1]!.id);
    fireEvent.keyDown(search, { key: "ArrowDown" });
    expect(search.getAttribute("aria-activedescendant")).toBe(opts[2]!.id);
    fireEvent.keyDown(search, { key: "Enter" });
    await settle();
    expect(store.execs).toHaveLength(1);
    expect(store.execs[0]!.commands).toEqual([
      { type: "updateNode", id: t.id, patch: { font: { family: "Roboto", weight: 400, style: "normal", size: 12 } } },
    ]);
  });

  it("FontPicker uploads a user .ttf font via uploadFont, refreshes listFonts and applies the uploaded family", async () => {
    const t = sans();
    let currentFamilies = [...FAMILIES];
    const listFontsMock = vi.fn(async () => currentFamilies);
    const uploadFontMock = vi.fn(async (name: string, _data: string) => {
      currentFamilies = [...FAMILIES, { family: "Mi Fuente", faces: [{ weight: 400, style: "normal" as const }] }];
      return { family: "Mi Fuente", weight: 400, style: "normal" as const, name };
    });
    const { store } = setup([t], undefined, {}, FAMILIES, true, {
      listFonts: listFontsMock,
      uploadFont: uploadFontMock,
    });
    await settle();
    fireEvent.click(within(group("Fuente")).getByRole("button", { name: "Fuente" }));
    expect(screen.getByRole("button", { name: /Cargar fuente/ })).toBeTruthy();
    const input = screen.getByLabelText("Archivo de fuente") as HTMLInputElement;
    const file = new File([new Uint8Array([0, 1, 2, 3])], "MiFuente.ttf", { type: "font/ttf" });
    fireEvent.change(input, { target: { files: [file] } });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(uploadFontMock).toHaveBeenCalledWith("MiFuente.ttf", expect.any(String));
    expect(listFontsMock).toHaveBeenCalledWith({ refresh: true });
    expect(store.execs).toHaveLength(1);
    expect(store.execs[0]!.commands).toEqual([
      { type: "updateNode", id: t.id, patch: { font: { family: "Mi Fuente", weight: 400, style: "normal", size: 12 } } },
    ]);
  });
});
