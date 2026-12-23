import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { createLine, createRect, createText, defaultLinearGradient, rgb, type RectNode, type SceneNode, type Stroke } from "@vector/core";
import { bar, fakeLayout, mountEditor, selectAll, settle } from "./floating-support";

beforeEach(() => {
  localStorage.clear();
  fakeLayout();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const RED = rgb(255, 0, 0);
const stroke = (width: number): Stroke => ({ ...createLine().style.stroke!, width });
const rect = (style: Partial<RectNode["style"]> = {}, p: Partial<RectNode> = {}) => {
  const r = createRect({ id: "r1", width: 60, height: 40, transform: { x: 70, y: 50, rotation: 0, scaleX: 1, scaleY: 1 }, ...p });
  return { ...r, style: { ...r.style, fill: RED, ...style } };
};
const button = (name: string) => within(bar()!).getByRole("button", { name }) as HTMLButtonElement;
const click = async (el: HTMLElement) => {
  fireEvent.click(el);
  await settle();
};
async function open(nodes: SceneNode[], change?: Parameters<typeof mountEditor>[1]) {
  const { store } = mountEditor(nodes, change);
  selectAll();
  await settle();
  return { store, first: () => store.doc.layers[0]!.children[0] as RectNode };
}
const picker = (what = "relleno") => screen.getByRole("dialog", { name: `Color de ${what}` });
const pickHex = async (dialog: HTMLElement, hex: string) => {
  const field = within(dialog).getByRole("textbox", { name: /hex/i });
  fireEvent.change(field, { target: { value: hex } });
  fireEvent.blur(field);
  await act(() => new Promise<void>((r) => setTimeout(r, 40)));
};

describe("fill", () => {
  it("opens the picker in place of the bar; Aplicar is one step and the bar returns", async () => {
    const { store, first } = await open([rect()]);
    await click(button("Relleno"));
    expect(bar()).toBeNull();
    await pickHex(picker(), "#0000ff");
    expect(store.getSnapshot().preview).not.toBeNull();
    await click(within(picker()).getByRole("button", { name: "Aplicar" }));
    expect(store.execs).toHaveLength(1);
    expect(first().style.fill).toEqual(rgb(0, 0, 255));
    await vi.waitFor(() => expect(bar()).toBeTruthy());
  });

  it("Cancelar sends nothing and drops the preview", async () => {
    const { store } = await open([rect()]);
    await click(button("Relleno"));
    await pickHex(picker(), "#0000ff");
    await click(within(picker()).getByRole("button", { name: "Cancelar" }));
    expect(store.execs).toEqual([]);
    expect(store.getSnapshot().preview).toBeNull();
    await vi.waitFor(() => expect(bar()).toBeTruthy());
  });

  it("a colour replaces a gradient", async () => {
    const { first } = await open([rect({ fillGradient: defaultLinearGradient("rgb", RED) })]);
    expect(button("Relleno").querySelector<HTMLElement>(".bar-swatch")!.dataset.kind).toBe("color");
    await click(button("Relleno"));
    await click(within(picker()).getByRole("button", { name: "Aplicar" }));
    expect(first().style.fillGradient).toBeNull();
  });

  it("the swatch tells none and mixed apart", async () => {
    await open([rect({ fill: null })]);
    expect(button("Relleno").querySelector<HTMLElement>(".bar-swatch")!.dataset.kind).toBe("none");
    cleanup();
    const t = (id: string, fill: typeof RED) => {
      const n = createText({ id, content: "Hola", width: 40, height: 10 });
      return { ...n, style: { ...n.style, fill } };
    };
    await open([t("t1", RED), t("t2", rgb(0, 0, 0))]);
    expect(button("Color del texto").querySelector<HTMLElement>(".bar-swatch")!.dataset.kind).toBe("mixed");
  });

  it("a fill bound to a variable is edited in the variable", async () => {
    const { store } = await open([rect({}, { bindings: [{ property: "style.fill", variable: "fondo" }] })], (doc) => {
      doc.variables.push({ name: "fondo", type: "color", value: RED } as never);
    });
    expect(store.doc.variables).toHaveLength(1);
    expect(button("Relleno").disabled).toBe(true);
    expect(button("Relleno").title).toBe("Enlazado a la variable fondo");
  });

  it("a line has no Relleno", async () => {
    await open([createLine({ id: "l1", transform: { x: 70, y: 50, rotation: 0, scaleX: 1, scaleY: 1 } })]);
    expect(within(bar()!).queryByRole("button", { name: "Relleno" })).toBeNull();
    expect(button("Trazo")).toBeTruthy();
  });

  it("the picker goes away with its object, and its preview too", async () => {
    const { store } = await open([rect()]);
    await click(button("Relleno"));
    await pickHex(picker(), "#0000ff");
    await act(() => store.exec([{ type: "deleteNode", id: "r1" }], "Claude"));
    await settle();
    expect(screen.queryByRole("dialog", { name: "Color de relleno" })).toBeNull();
    expect(store.getSnapshot().preview).toBeNull();
  });
});

describe("stroke", () => {
  it("its colour is picked the same way", async () => {
    const { first } = await open([rect({ stroke: stroke(1) })]);
    await click(button("Trazo"));
    await pickHex(picker("trazo"), "#00ff00");
    await click(within(picker("trazo")).getByRole("button", { name: "Aplicar" }));
    expect(first().style.stroke).toEqual({ ...stroke(1), color: rgb(0, 255, 0) });
  });

  it("the width goes by 0,25 mm and never below 0", async () => {
    const { store, first } = await open([rect({ stroke: stroke(1) })]);
    await click(button("Aumentar grosor"));
    expect(first().style.stroke!.width).toBe(1.25);
    await act(() => store.exec([{ type: "updateNode", id: "r1", patch: { style: { stroke: stroke(0.1) } } }], "x"));
    await click(button("Reducir grosor"));
    expect(first().style.stroke!.width).toBe(0);
  });

  it("− on an object without a stroke does nothing", async () => {
    const { store, first } = await open([rect({ stroke: null })]);
    await click(button("Reducir grosor"));
    expect(store.execs).toEqual([]);
    expect(first().style.stroke).toBeNull();
  });

  it("an object without a stroke gets the default one, a step wider", async () => {
    const { store, first } = await open([rect({ stroke: null })]);
    const base = createLine().style.stroke!;
    await click(button("Aumentar grosor"));
    expect(store.execs).toHaveLength(1);
    expect(first().style.stroke!.width).toBeCloseTo(base.width + 0.25);
  });
});

it("what does not fit: colours go to ⋯ and open the picker from there; the width is left out", async () => {
  fakeLayout(190);
  await open([rect()]);
  await click(button("Más acciones"));
  const menu = screen.getByRole("menu", { name: "Más acciones" });
  const names = within(menu).getAllByRole("menuitem").map((m) => m.textContent);
  expect(names.slice(0, 4)).toEqual(["Relleno…", "Trazo…", "A trayecto", expect.stringContaining("Duplicar")]);
  await click(within(menu).getByRole("menuitem", { name: "Trazo…" }));
  expect(picker("trazo")).toBeTruthy();
});
