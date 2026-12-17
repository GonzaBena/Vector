import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createRect, createText, type ImageNode } from "@vector/core";
import { App } from "../src/App";
import { VARIABLE_DRAG_MIME } from "../src/edit/place-variable";
import type { FileApi } from "../src/net/api";
import { ROTATE_CURSOR } from "../src/view/cursors";
import { OVERFLOW_COLOR } from "../src/view/draw";
import { fakeStore, idleApi } from "./fake-hub";
import { recordingContext } from "./recording-ctx";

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
    expect(values()).toEqual(["0", "0", "140", "160", "0"]);
    for (const i of bar().querySelectorAll("input")) expect(i.readOnly).toBe(false);

    // The other rect goes away (an MCP edit, say): the selection keeps only the panel.
    hub.document = { ...hub.document, layers: [{ ...hub.document.layers[0]!, children: [rect] }] };
    await act(async () => hub.emit({ type: "changed", path: hub.path, version: 1, dirty: true, op: "commands", source: "mcp" }));
    expect(bar().querySelector(".what")!.textContent).toBe("Rectángulo «fondo-frente»");
    expect(values()).toEqual(["70", "50", "70", "110", "0"]);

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


/** Waits for the next animation frame (the hover cursor is computed at most once per frame). */
const frame = () => act(() => new Promise<void>((r) => requestAnimationFrame(() => r())));

describe("canvas cursors", () => {
  /** A 50×40 mm rect at (80,120) mm, selected, at 100 %; `at(page)` gives its client point. */
  async function selectedRect(rotation = 0) {
    const { store, hub } = fakeStore();
    const rect = createRect({ width: 50, height: 40, transform: { x: 80, y: 120, rotation, scaleX: 1, scaleY: 1 } });
    hub.document.layers[0]!.children = [rect];
    render(<App store={store} api={idleApi} />);
    await act(async () => {
      await store.open(hub.path);
    });
    key({ key: "1", code: "Digit1", ctrlKey: true });
    const canvas = screen.getByLabelText("Lienzo");
    // Read the page point under (500, 400) back from the status bar: at 100 % that fixes the mapping.
    fireEvent.pointerMove(canvas, { clientX: 500, clientY: 400 });
    const m = /X (-?\d+,\d\d) · Y (-?\d+,\d\d)/.exec(screen.getByRole("contentinfo").textContent!)!;
    const [x0, y0] = [Number(m[1]!.replace(",", ".")), Number(m[2]!.replace(",", "."))];
    const k = 96 / 25.4;
    const at = (x: number, y: number, dy = 0) => ({ clientX: 500 + (x - x0) * k, clientY: 400 + (y - y0) * k + dy });
    key({ key: "a", code: "KeyA", ctrlKey: true });
    const hover = async (p: { clientX: number; clientY: number }) => {
      fireEvent.pointerMove(canvas, p);
      await frame();
      return canvas.style.cursor;
    };
    return { store, hub, canvas, at, hover };
  }

  it("select: nwse over the se handle, move inside, default on empty space, rotate over the circle", async () => {
    const { at, hover } = await selectedRect();
    expect(await hover(at(130, 160))).toBe("nwse-resize");
    expect(await hover(at(105, 140))).toBe("move");
    expect(await hover(at(20, 20))).toBe("default");
    expect(await hover(at(105, 120, -20))).toBe(ROTATE_CURSOR);
    expect(await hover(at(130, 140))).toBe("ew-resize");
  });

  it("a 60° selection's e handle is nwse", async () => {
    const { at, hover } = await selectedRect(60);
    // e is at (50, 20) in the rect's frame, rotated 60° about its origin (80,120).
    const t = (60 * Math.PI) / 180;
    expect(await hover(at(80 + 50 * Math.cos(t) - 20 * Math.sin(t), 120 + 50 * Math.sin(t) + 20 * Math.cos(t)))).toBe("nwse-resize");
  });

  it("a resize keeps its cursor off the handle; Esc gives the hover cursor back", async () => {
    const { canvas, at, hover } = await selectedRect();
    fireEvent.pointerDown(canvas, { ...at(130, 140), button: 0, pointerId: 1 });
    expect(canvas.style.cursor).toBe("ew-resize");
    expect(await hover({ ...at(132, 250), pointerId: 1 } as never)).toBe("ew-resize");
    key({ key: "Escape", code: "Escape" });
    expect(canvas.style.cursor).toBe("default");
    fireEvent.pointerUp(canvas, { ...at(132, 250), button: 0, pointerId: 1 });
    expect(canvas.style.cursor).toBe("default");
  });

  it("a rotation keeps its cursor until release; released over empty space it's default", async () => {
    const { canvas, at, hover } = await selectedRect();
    fireEvent.pointerDown(canvas, { ...at(105, 120, -20), button: 0, pointerId: 1 });
    expect(canvas.style.cursor).toBe(ROTATE_CURSOR);
    // Straight up from the center: the angle doesn't change, the pointer leaves the circle.
    expect(await hover({ ...at(105, 20), pointerId: 1 } as never)).toBe(ROTATE_CURSOR);
    await act(async () => {
      fireEvent.pointerUp(canvas, { ...at(105, 20), button: 0, pointerId: 1 });
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(canvas.style.cursor).toBe("default");
  });

  it("pointercancel during a move gives the hover cursor back", async () => {
    const { canvas, at, hover } = await selectedRect();
    fireEvent.pointerDown(canvas, { ...at(105, 140), button: 0, pointerId: 1 });
    expect(await hover({ ...at(20, 20), pointerId: 1 } as never)).toBe("move");
    await act(async () => {
      fireEvent.pointerCancel(canvas, { ...at(20, 20), pointerId: 1 });
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(canvas.style.cursor).toBe("default");
  });

  it("many moves within a frame ask for one hover update (and one redraw)", async () => {
    const { canvas, at, hover } = await selectedRect();
    expect(await hover(at(20, 20))).toBe("default");
    const pending: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => pending.push(cb));
    for (let i = 0; i < 10; i++) fireEvent.pointerMove(canvas, at(100 + i, 140));
    expect(pending.length).toBeLessThanOrEqual(2);
    expect(canvas.style.cursor).not.toBe("move");
    act(() => pending.forEach((cb) => cb(0)));
    expect(canvas.style.cursor).toBe("move");
  });

  it("zoom: zoom-in, zoom-out while Alt is held, without moving the pointer", async () => {
    await openApp();
    const canvas = screen.getByLabelText("Lienzo");
    key({ key: "z", code: "KeyZ" });
    expect(canvas.style.cursor).toBe("zoom-in");
    fireEvent.keyDown(document.body, { key: "Alt", code: "AltLeft", altKey: true });
    expect(canvas.style.cursor).toBe("zoom-out");
    fireEvent.keyUp(document.body, { key: "Alt", code: "AltLeft" });
    expect(canvas.style.cursor).toBe("zoom-in");
  });

  it("the middle button drags with the hand's grabbing, then back to the tool's cursor", async () => {
    await openApp();
    const canvas = screen.getByLabelText("Lienzo");
    fireEvent.pointerDown(canvas, { clientX: 100, clientY: 100, button: 1, pointerId: 1 });
    expect(canvas.style.cursor).toBe("grabbing");
    fireEvent.pointerUp(canvas, { clientX: 150, clientY: 100, button: 1, pointerId: 1 });
    expect(canvas.style.cursor).toBe("default");
  });
});

describe("text editing focus", () => {
  it("a press on the canvas during a text session keeps the focus on the field", async () => {
    await openApp();
    key({ key: "t" });
    const canvas = screen.getByLabelText("Lienzo");
    fireEvent.pointerDown(canvas, { clientX: 300, clientY: 300, button: 0, pointerId: 1 });
    fireEvent.pointerUp(canvas, { clientX: 300, clientY: 300, button: 0, pointerId: 1 });
    const field = screen.getByLabelText("Editor de texto");
    expect(document.activeElement).toBe(field);
    // Chromium moves the focus on mousedown unless it is canceled.
    expect(fireEvent.mouseDown(canvas)).toBe(false);
    field.blur();
    fireEvent.pointerDown(canvas, { clientX: 300, clientY: 300, button: 0, pointerId: 1 });
    fireEvent.pointerUp(canvas, { clientX: 300, clientY: 300, button: 0, pointerId: 1 });
    expect(document.activeElement).toBe(field);
  });
});

describe("dropping files", () => {
  const drop = (host: Element, files: File[]) => {
    const e = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(e, "dataTransfer", { value: { files, types: ["Files"] } });
    Object.assign(e, { clientX: 500, clientY: 400 });
    host.dispatchEvent(e);
    return e;
  };

  it("adds one image per PNG in a single Importar operation", async () => {
    vi.stubGlobal("createImageBitmap", async () => ({ width: 2, height: 1, close() {} }));
    const { hub } = await openApp();
    const host = screen.getByRole("img", { name: "Lienzo" }).parentElement!;
    const files = [new File([new Uint8Array(4)], "a.png", { type: "image/png" }), new File([new Uint8Array(4)], "b.jpg", { type: "image/jpeg" })];
    await act(async () => {
      drop(host, files);
      await new Promise((r) => setTimeout(r, 20));
    });
    const pastes = hub.requests.filter((r) => r.op === "pasteNodes");
    expect(pastes).toHaveLength(1);
    expect(pastes[0]).toMatchObject({ label: "Importar" });
    const nodes = pastes[0]!.nodes as { transform: { x: number; y: number } }[];
    expect(nodes).toHaveLength(2);
    // the second one is 5 mm right and down of the first
    expect(nodes[1]!.transform.x - nodes[0]!.transform.x).toBeCloseTo(5);
    expect(nodes[1]!.transform.y - nodes[0]!.transform.y).toBeCloseTo(5);
    expect((pastes[0]!.assets as { mime: string }[]).map((a) => a.mime)).toEqual(["image/png", "image/jpeg"]);
  });

  it("dropping a 1-page PDF queries pdfInfoBytes and imports directly with page 1", async () => {
    const { store, hub } = fakeStore();
    const api: FileApi = {
      ...idleApi,
      pdfInfoBytes: vi.fn(async () => ({ pageCount: 1, pages: [{ width: 210, height: 297 }] })),
    };
    const origRequest = hub.request.bind(hub);
    const spy = vi.spyOn(hub, "request").mockImplementation(async (op: Record<string, unknown>) => {
      if (op.op === "importPdf") return { ids: ["ref-1"], summary: {} } as never;
      return origRequest(op as never);
    });
    render(<App store={store} api={api} />);
    await act(async () => {
      await store.open(hub.path);
    });
    const host = screen.getByRole("img", { name: "Lienzo" }).parentElement!;
    const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46]); // %PDF
    await act(async () => {
      drop(host, [new File([pdfBytes], "troquel.pdf", { type: "application/pdf" })]);
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(api.pdfInfoBytes).toHaveBeenCalledTimes(1);
    const req = spy.mock.calls.map((c) => c[0] as Record<string, unknown>).find((r) => r.op === "importPdf");
    expect(req).toMatchObject({ op: "importPdf", fileName: "troquel.pdf", page: 1, label: "Importar" });
    expect(typeof req?.pdfData).toBe("string");
    expect(req?.center).toEqual({ x: expect.any(Number), y: expect.any(Number) });
  });

  it("dropping a 3-page PDF opens DropPdfDialog and imports the chosen page", async () => {
    const { store, hub } = fakeStore();
    const api: FileApi = {
      ...idleApi,
      pdfInfoBytes: vi.fn(async () => ({
        pageCount: 3,
        pages: [
          { width: 210, height: 297 },
          { width: 297, height: 210 },
          { width: 100, height: 100 },
        ],
      })),
    };
    const origRequest = hub.request.bind(hub);
    const spy = vi.spyOn(hub, "request").mockImplementation(async (op: Record<string, unknown>) => {
      if (op.op === "importPdf") return { ids: ["ref-2"], summary: {} } as never;
      return origRequest(op as never);
    });
    render(<App store={store} api={api} />);
    await act(async () => {
      await store.open(hub.path);
    });
    const host = screen.getByRole("img", { name: "Lienzo" }).parentElement!;
    await act(async () => {
      drop(host, [new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], "catalogo.pdf", { type: "application/pdf" })]);
      await new Promise((r) => setTimeout(r, 20));
    });
    const dlg = await screen.findByRole("dialog", { name: "Importar PDF" });
    fireEvent.click(within(dlg).getByRole("option", { name: /Página 2/ }));
    fireEvent.click(within(dlg).getByRole("button", { name: "Importar" }));
    await waitFor(() => expect(spy.mock.calls.some((c) => (c[0] as Record<string, unknown>).op === "importPdf")).toBe(true));
    const req = spy.mock.calls.map((c) => c[0] as Record<string, unknown>).find((r) => r.op === "importPdf");
    expect(req).toMatchObject({ op: "importPdf", fileName: "catalogo.pdf", page: 2, label: "Importar" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("rejects a dropped PDF larger than 45 MB with a notice and sends nothing", async () => {
    const { store, hub } = fakeStore();
    const api: FileApi = {
      ...idleApi,
      pdfInfoBytes: vi.fn(async () => ({ pageCount: 1, pages: [{ width: 210, height: 297 }] })),
    };
    const notices: unknown[] = [];
    store.onNotice((n) => notices.push(n));
    render(<App store={store} api={api} />);
    await act(async () => {
      await store.open(hub.path);
    });
    const host = screen.getByRole("img", { name: "Lienzo" }).parentElement!;
    const huge = new File([new Uint8Array(4)], "enorme.pdf", { type: "application/pdf" });
    Object.defineProperty(huge, "size", { value: 46 * 1024 * 1024 });
    await act(async () => {
      drop(host, [huge]);
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(api.pdfInfoBytes).not.toHaveBeenCalled();
    expect(hub.requests.some((r) => r.op === "importPdf")).toBe(false);
    expect(notices).toEqual([expect.objectContaining({ kind: "error", message: expect.stringMatching(/45 MB/) })]);
  });
});

describe("missing fonts fallback and beforeunload text guard", () => {
  it("renders a document with a missing font without fatal error and shows a non-blocking banner", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ code: "FONT_NOT_FOUND" }), { status: 404 }));
    const { store, hub } = fakeStore();
    hub.document.layers[0]!.children = [
      createText({ content: "Hola", font: { family: "FuenteFantasma", weight: 400, style: "normal", size: 12 } }),
    ];
    render(<App store={store} api={idleApi} />);
    await act(async () => {
      await store.open(hub.path);
      await new Promise((r) => setTimeout(r, 30));
    });
    await frame();
    expect(screen.queryByText(/No se puede dibujar el documento/)).toBeNull();
    const banner = await screen.findByText(/Falta la fuente «FuenteFantasma» · mostrando con reemplazo/);
    expect(banner).toBeTruthy();
    fetchMock.mockRestore();
  });

  it("beforeunload calls preventDefault while an uncommitted text edit has changes even on a clean document", async () => {
    await openApp();
    key({ key: "t" });
    const canvas = screen.getByLabelText("Lienzo");
    fireEvent.pointerDown(canvas, { clientX: 300, clientY: 300, button: 0, pointerId: 1 });
    fireEvent.pointerUp(canvas, { clientX: 300, clientY: 300, button: 0, pointerId: 1 });
    const field = screen.getByLabelText("Editor de texto");
    fireEvent.input(field, { target: { value: "Texto sin confirmar" } });

    const ev = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
  });
});

describe("zoom mode toggle and selective overflow overlay", () => {
  it("shows Acercar/Alejar buttons in ContextBar for Zoom tool; Alejar sets zoom-out cursor and zooms out on click", async () => {
    await openApp();
    const canvas = screen.getByLabelText("Lienzo");
    key({ key: "z", code: "KeyZ" });
    const zoomInBtn = screen.getByRole("button", { name: "Acercar (+)" });
    const zoomOutBtn = screen.getByRole("button", { name: "Alejar (−)" });
    expect(zoomInBtn.getAttribute("aria-pressed")).toBe("true");
    expect(zoomOutBtn.getAttribute("aria-pressed")).toBe("false");
    expect(canvas.style.cursor).toBe("zoom-in");

    fireEvent.click(zoomOutBtn);
    expect(zoomOutBtn.getAttribute("aria-pressed")).toBe("true");
    expect(canvas.style.cursor).toBe("zoom-out");

    const before = screen.getByRole("contentinfo").textContent!;
    fireEvent.pointerDown(canvas, { clientX: 500, clientY: 400, button: 0, pointerId: 1 });
    fireEvent.pointerUp(canvas, { clientX: 500, clientY: 400, button: 0, pointerId: 1 });
    const after = screen.getByRole("contentinfo").textContent!;
    const pct = (s: string) => Number(/(\d+)\s*%/.exec(s)![1]);
    expect(pct(after)).toBeLessThan(pct(before));
  });

  it("draws the red overflow + marker for clipped overflowing box texts only when selected", async () => {
    const fontBytes = new Uint8Array(readFileSync(resolve(import.meta.dirname, "../../core/test/fixtures/fonts/NotoSans-Regular.ttf")));
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : String(input);
      if (url.includes("/api/doc/asset")) return new Response(fontBytes, { status: 200 });
      return new Response(JSON.stringify({ families: [{ family: "Noto Sans", faces: [{ weight: 400, style: "normal" }] }] }), { status: 200 });
    });
    const ctx = recordingContext();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => ctx as unknown as CanvasRenderingContext2D);
    try {
      const { store, hub } = fakeStore();
      hub.document.assets = {
        f1: { id: "f1", kind: "font", mime: "font/ttf", path: "assets/f1.ttf", name: "NotoSans.ttf", family: "Noto Sans", weight: 400, style: "normal" },
      };
      const text = createText({
        name: "caja-recortada",
        mode: "box",
        width: 8,
        height: 4,
        overflow: "visible",
        content: "10",
        font: { family: "Noto Sans", weight: 400, style: "normal", size: 72 },
      });
      hub.document.layers[0]!.children = [text];
      render(<App store={store} api={idleApi} />);
      await act(async () => {
        await store.open(hub.path);
        await new Promise((r) => setTimeout(r, 40));
      });
      await frame();
      // Initial render (unselected): box text is clipped by the renderer and red overflow marker is NOT drawn.
      expect(ctx.calls.some((c) => c.name === "clip")).toBe(true);
      expect(ctx.calls.some((c) => c.name === "strokeStyle=" && c.args[0] === OVERFLOW_COLOR)).toBe(false);

      // Selected: box text is still clipped and red overflow + marker IS drawn.
      ctx.calls.length = 0;
      key({ key: "a", code: "KeyA", ctrlKey: true });
      await frame();
      expect(ctx.calls.some((c) => c.name === "clip")).toBe(true);
      expect(ctx.calls.some((c) => c.name === "strokeStyle=" && c.args[0] === OVERFLOW_COLOR)).toBe(true);
    } finally {
      fetchMock.mockRestore();
    }
  });

  it("dropping an image variable onto the canvas highlights the host and creates a bound ImageNode where dropped", async () => {
    const { store, hub } = fakeStore();
    hub.document.assets = {
      logo1: { id: "logo1", kind: "image", mime: "image/png", path: "assets/logo1.png", name: "logo.png", width: 600, height: 300 },
    };
    hub.document.variables = [{ name: "logo", type: "image", value: "logo1" }];
    render(<App store={store} api={idleApi} />);
    await act(async () => {
      await store.open(hub.path);
    });

    const host = document.querySelector(".canvas-host") as HTMLDivElement;
    expect(host).toBeTruthy();

    const dt = {
      types: [VARIABLE_DRAG_MIME],
      dropEffect: "none",
      files: [],
      getData: (type: string) => (type === VARIABLE_DRAG_MIME ? "logo" : ""),
    };

    const over = new Event("dragover", { bubbles: true, cancelable: true }) as DragEvent;
    Object.defineProperty(over, "dataTransfer", { value: dt });
    Object.defineProperty(over, "clientX", { value: 500 });
    Object.defineProperty(over, "clientY", { value: 400 });
    act(() => void host.dispatchEvent(over));
    expect(over.defaultPrevented).toBe(true);
    expect(host.classList.contains("is-var-drop")).toBe(true);

    const drop = new Event("drop", { bubbles: true, cancelable: true }) as DragEvent;
    Object.defineProperty(drop, "dataTransfer", { value: dt });
    Object.defineProperty(drop, "clientX", { value: 500 });
    Object.defineProperty(drop, "clientY", { value: 400 });
    act(() => void host.dispatchEvent(drop));
    expect(drop.defaultPrevented).toBe(true);
    expect(host.classList.contains("is-var-drop")).toBe(false);

    await waitFor(() => {
      expect(hub.requests.some((r) => r.op === "commands")).toBe(true);
    });
    const execReq = hub.requests.find((r) => r.op === "commands") as {
      op: "commands";
      label: string;
      commands: Array<{ type: string; parentId: string; node: ImageNode }>;
    };
    expect(execReq.label).toBe("Insertar variable");
    expect(execReq.commands).toHaveLength(1);
    expect(execReq.commands[0]!.type).toBe("createNode");
    const node = execReq.commands[0]!.node;
    expect(node.type).toBe("image");
    expect(node.name).toBe("logo");
    expect(node.asset).toBe("logo1");
    expect(node.bindings).toEqual([{ property: "asset", variable: "logo" }]);
    // 600×300 px at 300 dpi = 50.8 × 25.4 mm
    expect(node.width).toBeCloseTo(50.8, 3);
    expect(node.height).toBeCloseTo(25.4, 3);
    // Dropped at canvas center (500, 400) which matches page center (105, 148.5 mm)
    expect(node.transform.x + node.width / 2).toBeCloseTo(105, 1);
    expect(node.transform.y + node.height / 2).toBeCloseTo(148.5, 1);
  });
});
