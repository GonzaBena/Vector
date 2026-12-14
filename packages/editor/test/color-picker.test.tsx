import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { cmyk, createDocument, createRect, rgb, type SceneNode, type VectorDocument } from "@vector/core";
import { App } from "../src/App";
import type { DocStore } from "../src/doc/doc-store";
import { DocStoreContext } from "../src/doc/store-context";
import { Selection } from "../src/edit/selection";
import { measureFrame } from "../src/tools/types";
import { hsvToRgb, rgbToHsv } from "../src/ui/ColorPicker";
import { PropertiesPanel } from "../src/ui/PropertiesPanel";
import { FakeDocStore } from "./fake-doc-store";
import { fakeStore, idleApi } from "./fake-hub";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function docWith(nodes: SceneNode[], colorMode: "rgb" | "cmyk" = "rgb"): VectorDocument {
  const doc = createDocument({ name: "Caja", colorMode });
  doc.layers[0]!.children = nodes;
  return doc;
}

function setup(doc: VectorDocument, ids: string[]) {
  const store = new FakeDocStore(doc);
  const selection = new Selection();
  selection.set(ids);
  void measureFrame;
  render(
    <DocStoreContext.Provider value={store as unknown as DocStore}>
      <PropertiesPanel selection={selection} />
    </DocStoreContext.Provider>,
  );
  return { store, selection };
}

/** Lets the edit queue and a preview frame run. */
const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 30)));

const input = (name: string, scope: HTMLElement) => within(scope).getByRole("textbox", { name }) as HTMLInputElement;
const picker = () => screen.getByRole("dialog");

async function type(field: HTMLElement, text: string) {
  fireEvent.focus(field);
  fireEvent.change(field, { target: { value: text } });
  fireEvent.blur(field);
  await settle();
}

/** The square and the hue slider measure 200 × 100 px at (0, 0). */
function box() {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    x: 0, y: 0, left: 0, top: 0, width: 200, height: 100, right: 200, bottom: 100, toJSON: () => ({}),
  });
}

describe("hsv", () => {
  it("converts both ways", () => {
    expect(hsvToRgb({ h: 0, s: 1, v: 1 })).toEqual({ r: 255, g: 0, b: 0 });
    expect(hsvToRgb({ h: 120, s: 0.5, v: 0.5 })).toEqual({ r: 64, g: 128, b: 64 });
    expect(rgbToHsv({ r: 0, g: 0, b: 255 })).toEqual({ h: 240, s: 1, v: 1 });
    expect(rgbToHsv({ r: 255, g: 255, b: 255 })).toEqual({ h: 0, s: 0, v: 1 });
  });
});

describe("color picker dialog", () => {
  it("clicking the swatch opens a centered dialog; there is no native picker", () => {
    const rect = createRect({ width: 20, height: 10 });
    setup(docWith([rect]), [rect.id]);
    expect(document.querySelector('input[type="color"]')).toBeNull();
    const swatch = screen.getByRole("button", { name: "Elegir color de relleno" });
    expect(screen.getByRole("button", { name: "Elegir color de trazo" })).toBeTruthy();
    fireEvent.click(swatch);
    expect(within(picker()).getByText("Color de relleno")).toBeTruthy();
    expect(input("Hexadecimal", picker()).value).toBe("#ffffff");
    for (const ch of ["R", "G", "B"]) expect(input(ch, picker()).value).toBe("255");
  });

  it("dragging in the square previews without exec; Aplicar sends one exec", async () => {
    box();
    const rect = createRect({ width: 20, height: 10, style: { fill: rgb(255, 0, 0), stroke: null } });
    const { store } = setup(docWith([rect]), [rect.id]);
    fireEvent.click(screen.getByRole("button", { name: "Elegir color de relleno" }));
    const square = within(picker()).getByRole("slider", { name: "Saturación y brillo" });
    // Half saturation, half brightness, of red.
    fireEvent.pointerDown(square, { clientX: 100, clientY: 50, button: 0, pointerId: 1 });
    fireEvent.pointerMove(square, { clientX: 100, clientY: 50, buttons: 1, pointerId: 1 });
    fireEvent.pointerUp(square, { clientX: 100, clientY: 50, pointerId: 1 });
    await settle();
    const half = { space: "rgb", r: 128, g: 64, b: 64, a: 1 };
    expect(store.execs).toEqual([]);
    expect(store.preview).toEqual([{ type: "updateNode", id: rect.id, patch: { style: { fill: half } } }]);
    expect(input("Hexadecimal", picker()).value).toBe("#804040");
    fireEvent.click(within(picker()).getByRole("button", { name: "Aplicar" }));
    await settle();
    expect(store.execs).toEqual([
      { label: "Relleno", commands: [{ type: "updateNode", id: rect.id, patch: { style: { fill: half } } }] },
    ]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("the hue slider and the square take arrow keys", async () => {
    const rect = createRect({ width: 20, height: 10, style: { fill: rgb(255, 0, 0), stroke: null } });
    setup(docWith([rect]), [rect.id]);
    fireEvent.click(screen.getByRole("button", { name: "Elegir color de relleno" }));
    const hue = within(picker()).getByRole("slider", { name: "Tono" });
    fireEvent.keyDown(hue, { key: "ArrowRight", shiftKey: true });
    fireEvent.keyDown(hue, { key: "ArrowRight", shiftKey: true });
    expect(hue.getAttribute("aria-valuenow")).toBe("20");
    const square = within(picker()).getByRole("slider", { name: "Saturación y brillo" });
    fireEvent.keyDown(square, { key: "ArrowDown", shiftKey: true });
    expect(square.getAttribute("aria-valuetext")).toBe("Saturación 100 %, brillo 90 %");
  });

  it("CMYK: typed C/M/Y/K move the square and are applied exactly, with one exec", async () => {
    const rect = createRect({ width: 20, height: 10 }, "cmyk");
    const { store } = setup(docWith([rect], "cmyk"), [rect.id]);
    fireEvent.click(screen.getByRole("button", { name: "Elegir color de relleno" }));
    const dlg = picker();
    expect(within(dlg).queryByRole("textbox", { name: "Hexadecimal" })).toBeNull();
    const square = within(dlg).getByRole("slider", { name: "Saturación y brillo" });
    expect(square.getAttribute("aria-valuetext")).toBe("Saturación 0 %, brillo 100 %");
    await type(input("C", dlg), "10");
    await type(input("M", dlg), "20,5");
    await type(input("Y", dlg), "30");
    await type(input("K", dlg), "40");
    expect(input("M", dlg).value).toBe("20,5");
    expect(square.getAttribute("aria-valuetext")).not.toBe("Saturación 0 %, brillo 100 %");
    expect(store.execs).toEqual([]);
    expect(store.preview).not.toBeNull();
    // A letter can't be typed in a channel.
    fireEvent.focus(input("C", dlg));
    fireEvent.change(input("C", dlg), { target: { value: "1a0" } });
    expect(input("C", dlg).value).toBe("10");
    fireEvent.keyDown(input("C", dlg), { key: "Enter" });
    await settle();
    expect(store.execs).toEqual([
      {
        label: "Relleno",
        commands: [{ type: "updateNode", id: rect.id, patch: { style: { fill: cmyk(10, 20.5, 30, 40) } } }],
      },
    ]);
  });

  it("CMYK: a color from the square is the CMYK convertColor gives", async () => {
    box();
    const rect = createRect({ width: 20, height: 10, style: { fill: cmyk(0, 100, 100, 0), stroke: null } }, "cmyk");
    const { store } = setup(docWith([rect], "cmyk"), [rect.id]);
    fireEvent.click(screen.getByRole("button", { name: "Elegir color de relleno" }));
    const square = within(picker()).getByRole("slider", { name: "Saturación y brillo" });
    fireEvent.pointerDown(square, { clientX: 200, clientY: 50, button: 0, pointerId: 1 });
    fireEvent.pointerUp(square, { clientX: 200, clientY: 50, pointerId: 1 });
    await settle();
    // rgb(128, 0, 0) in CMYK
    const dark = { space: "cmyk", c: 0, m: 100, y: 100, k: 49.8, a: 1 };
    expect(store.preview).toEqual([{ type: "updateNode", id: rect.id, patch: { style: { fill: dark } } }]);
    expect(input("K", picker()).value).toBe("49,8");
  });

  it("Esc and Cancelar clear the preview and send nothing", async () => {
    box();
    const rect = createRect({ width: 20, height: 10 });
    const { store } = setup(docWith([rect]), [rect.id]);
    for (const close of ["Escape", "Cancelar"]) {
      fireEvent.click(screen.getByRole("button", { name: "Elegir color de relleno" }));
      await type(input("Hexadecimal", picker()), "#00ff00");
      expect(store.preview).not.toBeNull();
      if (close === "Escape") fireEvent.keyDown(input("Hexadecimal", picker()), { key: "Escape" });
      else fireEvent.click(within(picker()).getByRole("button", { name: "Cancelar" }));
      await settle();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(store.preview).toBeNull();
    }
    expect(store.execs).toEqual([]);
  });

  it("the selection changing while it is open closes it and drops the preview", async () => {
    const a = createRect({ width: 20, height: 10 });
    const b = createRect({ width: 20, height: 10 });
    const { store, selection } = setup(docWith([a, b]), [a.id]);
    fireEvent.click(screen.getByRole("button", { name: "Elegir color de relleno" }));
    await type(input("Hexadecimal", picker()), "#00ff00");
    expect(store.preview).not.toBeNull();
    act(() => selection.set([b.id]));
    await settle();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(store.preview).toBeNull();
    expect(store.execs).toEqual([]);
  });

  it("mixed fills start from the first object's color and apply to all in one exec", async () => {
    const a = createRect({ style: { fill: rgb(255, 0, 0), stroke: null } });
    const b = createRect({ style: { fill: rgb(0, 0, 255), stroke: null } });
    const { store } = setup(docWith([a, b]), [a.id, b.id]);
    fireEvent.click(screen.getByRole("button", { name: "Elegir color de relleno" }));
    expect(input("Hexadecimal", picker()).value).toBe("#ff0000");
    fireEvent.click(within(picker()).getByRole("button", { name: "Aplicar" }));
    await settle();
    expect(store.execs).toEqual([
      { label: "Relleno", commands: [{ type: "updateNode", id: b.id, patch: { style: { fill: rgb(255, 0, 0) } } }] },
    ]);
  });

  it("CMYK: a channel typed with two decimals applies the value it shows", async () => {
    const rect = createRect({ width: 20, height: 10 }, "cmyk");
    const { store } = setup(docWith([rect], "cmyk"), [rect.id]);
    fireEvent.click(screen.getByRole("button", { name: "Elegir color de relleno" }));
    await type(input("M", picker()), "20,55");
    expect(input("M", picker()).value).toBe("20,6");
    fireEvent.click(within(picker()).getByRole("button", { name: "Aplicar" }));
    await settle();
    expect(store.execs[0]!.commands).toEqual([
      { type: "updateNode", id: rect.id, patch: { style: { fill: cmyk(0, 20.6, 0, 0) } } },
    ]);
  });

  it("the document switching to CMYK while it is open: Aplicar sends the color in CMYK", async () => {
    const rect = createRect({ width: 20, height: 10 });
    const { store } = setup(docWith([rect]), [rect.id]);
    fireEvent.click(screen.getByRole("button", { name: "Elegir color de relleno" }));
    await type(input("Hexadecimal", picker()), "#ff0000");
    const converted = docWith([{ ...rect, style: { ...rect.style, fill: cmyk(0, 0, 0, 0) } } as SceneNode], "cmyk");
    act(() => store.setDocument(converted));
    fireEvent.click(within(picker()).getByRole("button", { name: "Aplicar" }));
    await settle();
    expect(store.execs).toEqual([
      { label: "Relleno", commands: [{ type: "updateNode", id: rect.id, patch: { style: { fill: cmyk(0, 100, 100, 0) } } }] },
    ]);
  });

  it("the stroke swatch edits the stroke (Trazo)", async () => {
    const rect = createRect({ width: 20, height: 10 });
    const { store } = setup(docWith([rect]), [rect.id]);
    fireEvent.click(screen.getByRole("button", { name: "Elegir color de trazo" }));
    expect(within(picker()).getByText("Color de trazo")).toBeTruthy();
    await type(input("R", picker()), "200");
    fireEvent.click(within(picker()).getByRole("button", { name: "Aplicar" }));
    await settle();
    expect(store.execs).toEqual([
      {
        label: "Trazo",
        commands: [{ type: "updateNode", id: rect.id, patch: { style: { stroke: { ...rect.style.stroke!, color: rgb(200, 0, 0) } } } }],
      },
    ]);
  });
});

describe("color picker over the editor", () => {
  it("M, V and Supr don't reach the canvas while it is open", async () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      x: 0, y: 0, left: 0, top: 0, width: 1000, height: 800, right: 1000, bottom: 800, toJSON: () => ({}),
    });
    const { store, hub } = fakeStore();
    hub.document.layers[0]!.children = [createRect({ width: 20, height: 10 })];
    render(<App store={store} api={idleApi} />);
    await act(async () => {
      await store.open(hub.path);
    });
    fireEvent.keyDown(document.body, { key: "a", code: "KeyA", ctrlKey: true });
    fireEvent.click(screen.getByRole("button", { name: "Elegir color de relleno" }));
    const sent = () => hub.requests.filter((r) => r.op !== "state" && r.op !== "open").length;
    const before = sent();
    const inside = within(picker()).getByRole("slider", { name: "Saturación y brillo" });
    for (const init of [
      { key: "m", code: "KeyM" },
      { key: "v", code: "KeyV" },
      { key: "Delete", code: "Delete" },
    ]) {
      fireEvent.keyDown(inside, init);
      fireEvent.keyDown(document.body, init);
    }
    await settle();
    expect(sent()).toBe(before);
    expect(screen.getByRole("button", { name: "Seleccionar (V)" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "Rectángulo (M)" }).getAttribute("aria-pressed")).toBe("false");
    expect(document.querySelector(".contextbar .what")?.textContent).toBe("Rectángulo");
  });
});
