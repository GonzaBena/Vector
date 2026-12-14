import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { createRect } from "@vector/core";
import { App } from "../src/App";
import { fakeStore, idleApi } from "./fake-hub";

/** jsdom has no canvas, layout or ResizeObserver: give the canvas a recording context and a size. */
class FakeResizeObserver {
  static all: FakeResizeObserver[] = [];
  disconnected = false;
  constructor(private readonly fn: ResizeObserverCallback) {
    FakeResizeObserver.all.push(this);
  }
  observe() {
    this.fn([], this as unknown as ResizeObserver);
  }
  unobserve() {}
  disconnect() {
    this.disconnected = true;
  }
}

beforeEach(() => {
  FakeResizeObserver.all = [];
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    width: 1000,
    height: 800,
    right: 1000,
    bottom: 800,
    toJSON: () => ({}),
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function openApp() {
  const { store, hub } = fakeStore();
  const view = render(<App store={store} api={idleApi} />);
  await act(async () => {
    await store.open(hub.path);
  });
  return { store, hub, view };
}

const key = (init: KeyboardEventInit) => fireEvent.keyDown(document.body, init);
const tool = (name: string) => screen.getByRole("button", { name }).getAttribute("aria-pressed");

describe("canvas", () => {
  it("without a document shows the empty state and no canvas", () => {
    render(<App store={fakeStore().store} api={idleApi} />);
    expect(screen.getByText("Abrí o creá un documento")).toBeTruthy();
    expect(document.querySelector("canvas")).toBeNull();
  });

  it("with a document draws it on a canvas and fits the page; the status bar shows page, zoom", async () => {
    await openApp();
    expect(screen.queryByText("Abrí o creá un documento")).toBeNull();
    expect(screen.getByLabelText("Lienzo")).toBeTruthy();
    const status = screen.getByRole("contentinfo").textContent!;
    expect(status).toContain("210 × 297 mm · RGB");
    // Fitted: a 210×297 page in the canvas host (1000×800 here) with 40 px margins.
    const zoom = Math.round(((800 - 80) / (297 * 96)) * 25.4 * 100);
    expect(status).toContain(`${zoom}%`);
  });

  it("H, Z and V pick the tools through the registry; never while typing in a field", async () => {
    await openApp();
    key({ key: "h", code: "KeyH" });
    expect(tool("Mano (H o espacio)")).toBe("true");
    key({ key: "z", code: "KeyZ" });
    expect(tool("Zoom (Z)")).toBe("true");
    const input = document.createElement("input");
    document.body.appendChild(input);
    fireEvent.keyDown(input, { key: "h", code: "KeyH" });
    expect(tool("Zoom (Z)")).toBe("true");
    input.remove();
    key({ key: "v", code: "KeyV" });
    expect(tool("Seleccionar (V)")).toBe("true");
  });

  it("M, L and \\ pick the shape tools (crosshair over the canvas); never while typing in a field", async () => {
    await openApp();
    const cursor = () => screen.getByLabelText("Lienzo").style.cursor;
    key({ key: "m", code: "KeyM" });
    expect(tool("Rectángulo (M)")).toBe("true");
    expect(cursor()).toBe("crosshair");
    key({ key: "l", code: "KeyL" });
    expect(tool("Elipse (L)")).toBe("true");
    const input = document.createElement("input");
    document.body.appendChild(input);
    fireEvent.keyDown(input, { key: "\\", code: "Backslash" });
    expect(tool("Elipse (L)")).toBe("true");
    input.remove();
    key({ key: "\\", code: "Backslash" });
    expect(tool("Línea (\\)")).toBe("true");
  });

  it("Ctrl+R toggles the rulers (and the Ver menu's check); the shortcut's browser default is prevented", async () => {
    await openApp();
    expect(document.querySelector(".ruler-top canvas")).toBeTruthy();
    const ev = new KeyboardEvent("keydown", { key: "r", code: "KeyR", ctrlKey: true, bubbles: true, cancelable: true });
    act(() => void document.body.dispatchEvent(ev));
    expect(ev.defaultPrevented).toBe(true);
    expect(document.querySelector(".ruler-top")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Ver" }));
    const reglas = within(screen.getByRole("menu", { name: "Ver" })).getByRole("menuitem", { name: /Reglas/ });
    expect(reglas.textContent!.startsWith("✓")).toBe(false);
    fireEvent.click(reglas);
    expect(document.querySelector(".ruler-top")).toBeTruthy();
  });

  it("Ctrl++ / Ctrl+− / Ctrl+1 change the zoom shown in the status bar", async () => {
    await openApp();
    key({ key: "1", code: "Digit1", ctrlKey: true });
    expect(screen.getByRole("contentinfo").textContent).toContain("100%");
    key({ key: "+", code: "Equal", ctrlKey: true, shiftKey: true });
    expect(screen.getByRole("contentinfo").textContent).toContain("150%");
    key({ key: "-", code: "Minus", ctrlKey: true });
    key({ key: "-", code: "Minus", ctrlKey: true });
    expect(screen.getByRole("contentinfo").textContent).toMatch(/67%/);
  });

  it("Ctrl+= (US layouts, no Shift) zooms in like Ctrl++", async () => {
    await openApp();
    key({ key: "1", code: "Digit1", ctrlKey: true });
    const ev = new KeyboardEvent("keydown", { key: "=", code: "Equal", ctrlKey: true, bubbles: true, cancelable: true });
    act(() => void document.body.dispatchEvent(ev));
    expect(ev.defaultPrevented).toBe(true);
    expect(screen.getByRole("contentinfo").textContent).toContain("150%");
  });

  it("F7 hides and shows the side panel", async () => {
    await openApp();
    key({ key: "F7", code: "F7" });
    expect(screen.queryByRole("complementary")).toBeNull();
    key({ key: "F7", code: "F7" });
    expect(screen.getByRole("complementary")).toBeTruthy();
  });

  it("the view actions are disabled without a document, except rulers and panel", () => {
    render(<App store={fakeStore().store} api={idleApi} />);
    fireEvent.click(screen.getByRole("button", { name: "Ver" }));
    const menu = screen.getByRole("menu", { name: "Ver" });
    const enabled = (name: RegExp) => !(within(menu).getByRole("menuitem", { name }) as HTMLButtonElement).disabled;
    expect(enabled(/Acercar/)).toBe(false);
    expect(enabled(/Ajustar página/)).toBe(false);
    expect(enabled(/Reglas/)).toBe(true);
    expect(enabled(/Panel lateral/)).toBe(true);
  });

  it("the pointer position over the page shows in the status bar, in mm with a decimal comma", async () => {
    await openApp();
    key({ key: "1", code: "Digit1", ctrlKey: true });
    const canvas = screen.getByLabelText("Lienzo");
    const status = () => screen.getByRole("contentinfo").textContent!;
    // At 100 % fit then actual size keeps the view center; read the page point back from the status.
    fireEvent.pointerMove(canvas, { clientX: 500, clientY: 400 });
    expect(status()).toMatch(/X -?\d+,\d\d · Y -?\d+,\d\d mm/);
    fireEvent.pointerLeave(canvas);
    expect(status()).not.toMatch(/X -?\d+,\d\d/);
  });

  it("the wheel scrolls (Shift: sideways); Ctrl+wheel zooms at the pointer", async () => {
    await openApp();
    key({ key: "1", code: "Digit1", ctrlKey: true });
    const canvas = screen.getByLabelText("Lienzo");
    const host = canvas.parentElement!;
    const at = () => {
      fireEvent.pointerMove(canvas, { clientX: 500, clientY: 400 });
      const m = /X (-?\d+,\d\d) · Y (-?\d+,\d\d)/.exec(screen.getByRole("contentinfo").textContent!)!;
      return [Number(m[1]!.replace(",", ".")), Number(m[2]!.replace(",", "."))];
    };
    const [x0, y0] = at();
    const wheel = (init: WheelEventInit) => {
      const ev = new WheelEvent("wheel", { bubbles: true, cancelable: true, clientX: 500, clientY: 400, ...init });
      act(() => void host.dispatchEvent(ev));
      return ev;
    };
    expect(wheel({ deltaY: 96 }).defaultPrevented).toBe(true);
    const [x1, y1] = at();
    expect(x1).toBeCloseTo(x0!, 1);
    expect(y1! - y0!).toBeCloseTo(25.4, 1); // 96 px down at 100 % = 25,4 mm
    wheel({ deltaY: 96, shiftKey: true });
    const [x2, y2] = at();
    expect(x2! - x1!).toBeCloseTo(25.4, 1);
    expect(y2).toBeCloseTo(y1!, 1);
    wheel({ deltaY: -100, ctrlKey: true });
    expect(screen.getByRole("contentinfo").textContent).not.toContain("100%");
    const [x3, y3] = at();
    expect(x3).toBeCloseTo(x2!, 1);
    expect(y3).toBeCloseTo(y2!, 1);
  });

  it("holding Space makes the hand tool temporary: dragging pans, releasing goes back", async () => {
    await openApp();
    const canvas = screen.getByLabelText("Lienzo");
    expect(canvas.style.cursor).toBe("default");
    fireEvent.keyDown(document.body, { key: " ", code: "Space" });
    expect(canvas.style.cursor).toBe("grab");
    key({ key: "1", code: "Digit1", ctrlKey: true });
    const xAt500 = () => {
      fireEvent.pointerMove(canvas, { clientX: 500, clientY: 400 });
      return Number(/X (-?\d+,\d\d)/.exec(screen.getByRole("contentinfo").textContent!)![1]!.replace(",", "."));
    };
    const before = xAt500();
    fireEvent.pointerDown(canvas, { clientX: 100, clientY: 100, button: 0, pointerId: 1 });
    expect(canvas.style.cursor).toBe("grabbing");
    fireEvent.pointerMove(canvas, { clientX: 150, clientY: 100, pointerId: 1 });
    fireEvent.pointerUp(canvas, { clientX: 150, clientY: 100, button: 0, pointerId: 1 });
    expect(xAt500() - before).toBeCloseTo(-50 / (96 / 25.4), 1);
    fireEvent.keyUp(document.body, { key: " ", code: "Space" });
    expect(canvas.style.cursor).toBe("default");
    expect(tool("Seleccionar (V)")).toBe("true");
  });

  it("unmounting disconnects the ResizeObserver", async () => {
    const { view } = await openApp();
    view.unmount();
    expect(FakeResizeObserver.all.length).toBeGreaterThan(0);
    expect(FakeResizeObserver.all.every((o) => o.disconnected)).toBe(true);
  });

  it("selection: Ctrl+A fills the context bar; a document without the object prunes it; Esc deselects", async () => {
    const { store, hub } = fakeStore();
    const rect = createRect({ name: "fondo-frente", width: 70, height: 110, transform: { x: 70, y: 50, rotation: 0, scaleX: 1, scaleY: 1 } });
    hub.document.layers[0]!.children = [rect, createRect({ name: "otro" })];
    render(<App store={store} api={idleApi} />);
    await act(async () => {
      await store.open(hub.path);
    });
    const bar = () => document.querySelector(".contextbar")!;
    const values = () => [...bar().querySelectorAll("input")].map((i) => i.value);
    expect(bar().querySelector(".what")).toBeNull();
    key({ key: "a", code: "KeyA", ctrlKey: true });
    expect(bar().querySelector(".what")!.textContent).toBe("2 objetos");
    expect(values()).toEqual(["0,00 mm", "0,00 mm", "140,00 mm", "160,00 mm", "0°"]);
    for (const i of bar().querySelectorAll("input")) expect(i.readOnly).toBe(false);

    // The other rect goes away (an MCP edit, say): the selection keeps only the panel.
    hub.document = { ...hub.document, layers: [{ ...hub.document.layers[0]!, children: [rect] }] };
    await act(async () => hub.emit({ type: "changed", path: hub.path, version: 1, dirty: true, op: "commands", source: "mcp" }));
    expect(bar().querySelector(".what")!.textContent).toBe("Rectángulo «fondo-frente»");
    expect(values()).toEqual(["70,00 mm", "50,00 mm", "70,00 mm", "110,00 mm", "0°"]);

    key({ key: "Escape", code: "Escape" });
    expect(bar().querySelector(".what")).toBeNull();
  });

  it("a pointercancel during a drag drops the preview and sends nothing", async () => {
    const { store, hub } = fakeStore();
    hub.document.layers[0]!.children = [createRect({ width: 210, height: 297 })];
    render(<App store={store} api={idleApi} />);
    await act(async () => {
      await store.open(hub.path);
    });
    const canvas = screen.getByLabelText("Lienzo");
    fireEvent.pointerDown(canvas, { clientX: 500, clientY: 400, button: 0, pointerId: 1 });
    fireEvent.pointerMove(canvas, { clientX: 540, clientY: 400, pointerId: 1 });
    expect(store.getSnapshot().preview).not.toBeNull();
    await act(async () => {
      fireEvent.pointerCancel(canvas, { clientX: 540, clientY: 400, pointerId: 1 });
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(store.getSnapshot().preview).toBeNull();
    expect(hub.requests.some((r) => r.op === "commands")).toBe(false);
  });
});

