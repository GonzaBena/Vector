import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { createDocument, createRect, type Point, type VectorDocument } from "@vector/core";
import type { DocStore } from "../src/doc/doc-store";
import { DocStoreContext } from "../src/doc/store-context";
import { Selection } from "../src/edit/selection";
import { Snapper } from "../src/edit/snapper";
import { artboardTool } from "../src/tools/artboard";
import { measureFrame, type Overlay, type ToolContext, type ToolPointer } from "../src/tools/types";
import { ContextBar } from "../src/ui/ContextBar";
import { PropertiesPanel } from "../src/ui/PropertiesPanel";
import { ViewContext, ViewState } from "../src/view/view-state";
import { Viewport } from "../src/view/viewport";
import { FakeDocStore } from "./fake-doc-store";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 0)));

function makeToolEnv(doc: VectorDocument, opts: { snap?: boolean } = {}) {
  const store = new FakeDocStore(doc);
  const viewport = new Viewport();
  viewport.setSize(1000, 800);
  viewport.setZoom(1, { x: 0, y: 0 });
  viewport.panBy(100, 100);
  const selection = new Selection();
  const view = new ViewState();
  if (opts.snap === false) view.toggleSnap();
  let overlay: Overlay | null = null;
  let activeTool = "artboard";
  let activeArtboard: string | null = null;

  const ctx: ToolContext = {
    store: store as unknown as DocStore,
    viewport,
    selection,
    setOverlay: (o) => {
      overlay = o;
    },
    measureText: measureFrame,
    snapper: (exclude) => new Snapper(store.getSnapshot().document!, exclude, viewport, view.getSnapshot(), measureFrame),
    setTool: (id) => {
      activeTool = id;
    },
    activeArtboard: () => activeArtboard,
    setActiveArtboard: (id) => {
      activeArtboard = id;
    },
  };

  const pt = (page: Point, mods: Partial<ToolPointer> = {}): ToolPointer => ({
    page,
    screen: viewport.toScreen(page),
    shift: false,
    alt: false,
    ctrl: false,
    button: 0,
    ...mods,
  });

  return {
    tool: artboardTool(),
    store,
    viewport,
    ctx,
    pt,
    getOverlay: () => overlay,
    getActiveTool: () => activeTool,
    getActiveArtboard: () => activeArtboard,
  };
}

describe("artboardTool", () => {
  it("exposes page overlay and resize cursors on handles (not elsewhere)", () => {
    const doc = createDocument({ width: 200, height: 100 });
    const env = makeToolEnv(doc);
    const base = env.tool.overlay?.(env.ctx);
    expect(base?.artboard).toEqual({
      box: { x: 0, y: 0, width: 200, height: 100 },
      title: "Hoja · 200 × 100 mm",
    });

    expect(env.tool.cursorAt?.({ screen: env.viewport.toScreen({ x: 200, y: 100 }), alt: false }, env.ctx)).toBe("nwse-resize");
    expect(env.tool.cursorAt?.({ screen: env.viewport.toScreen({ x: 0, y: 50 }), alt: false }, env.ctx)).toBe("ew-resize");
    expect(env.tool.cursorAt?.({ screen: env.viewport.toScreen({ x: 100, y: 0 }), alt: false }, env.ctx)).toBe("ns-resize");
    expect(env.tool.cursorAt?.({ screen: env.viewport.toScreen({ x: 100, y: 50 }), alt: false }, env.ctx)).toBe("default");
  });

  it("drags SE handle to resize the page without moving objects", async () => {
    const doc = createDocument({ width: 100, height: 80 });
    const r = createRect({ width: 20, height: 20, transform: { x: 10, y: 15, rotation: 0, scaleX: 1, scaleY: 1 } });
    doc.layers[0]!.children.push(r);
    const env = makeToolEnv(doc, { snap: false });

    env.tool.onPointerDown(env.pt({ x: 100, y: 80 }), env.ctx);
    env.tool.onPointerMove(env.pt({ x: 150, y: 110 }), env.ctx);
    expect(env.getOverlay()?.artboard?.label).toBe("150 × 110 mm");
    env.tool.onPointerUp(env.pt({ x: 150, y: 110 }), env.ctx);
    await settle();

    const updated = env.store.getSnapshot().document!;
    expect(updated.page.width).toBeCloseTo(150, 6);
    expect(updated.page.height).toBeCloseTo(110, 6);
    expect(updated.layers[0]!.children[0]!.transform).toMatchObject({ x: 10, y: 15 });
  });

  it("drags NW handle to negative coords, shifting nodes and compensating viewport pan so artwork does not jump", async () => {
    const doc = createDocument({ width: 100, height: 80 });
    const r = createRect({ width: 20, height: 20, transform: { x: 10, y: 15, rotation: 0, scaleX: 1, scaleY: 1 } });
    doc.layers[0]!.children.push(r);
    const env = makeToolEnv(doc, { snap: false });

    const beforeScreen = env.viewport.toScreen({ x: 10, y: 15 });
    env.tool.onPointerDown(env.pt({ x: 0, y: 0 }), env.ctx);
    env.tool.onPointerMove(env.pt({ x: -30, y: -20 }), env.ctx);
    env.tool.onPointerUp(env.pt({ x: -30, y: -20 }), env.ctx);
    await settle();

    const updated = env.store.getSnapshot().document!;
    expect(updated.page.width).toBeCloseTo(130, 6);
    expect(updated.page.height).toBeCloseTo(100, 6);
    const moved = updated.layers[0]!.children[0]!.transform;
    expect(moved.x).toBeCloseTo(40, 6);
    expect(moved.y).toBeCloseTo(35, 6);

    const afterScreen = env.viewport.toScreen({ x: moved.x, y: moved.y });
    expect(afterScreen.x).toBeCloseTo(beforeScreen.x, 4);
    expect(afterScreen.y).toBeCloseTo(beforeScreen.y, 4);
  });

  it("supports Shift (keep ratio), Alt (from center), and Escape (cancel drag / exit to select)", async () => {
    const doc = createDocument({ width: 200, height: 100 });
    const env = makeToolEnv(doc, { snap: false });

    // Shift keeps 2:1 ratio.
    env.tool.onPointerDown(env.pt({ x: 200, y: 100 }), env.ctx);
    env.tool.onPointerMove(env.pt({ x: 300, y: 110 }, { shift: true }), env.ctx);
    expect(env.getOverlay()?.artboard?.box.width).toBeCloseTo(300, 6);
    expect(env.getOverlay()?.artboard?.box.height).toBeCloseTo(150, 6);

    // Alt resizes symmetrically from center: moving east edge +50 adds 50 on both sides (+100 total).
    env.tool.onPointerCancel?.(env.ctx);
    env.tool.onPointerDown(env.pt({ x: 200, y: 50 }), env.ctx);
    env.tool.onPointerMove(env.pt({ x: 250, y: 50 }, { alt: true }), env.ctx);
    expect(env.getOverlay()?.artboard?.box).toEqual({ x: -50, y: 0, width: 300, height: 100 });

    // First Escape cancels active drag without committing or exiting tool.
    expect(env.tool.onKey?.(new KeyboardEvent("keydown", { key: "Escape" }), env.ctx)).toBe(true);
    expect(env.getOverlay()).toBeNull();
    expect(env.getActiveTool()).toBe("artboard");
    expect(env.store.execs).toHaveLength(0);

    // Second Escape exits artboard tool back to select.
    expect(env.tool.onKey?.(new KeyboardEvent("keydown", { key: "Escape" }), env.ctx)).toBe(true);
    expect(env.getActiveTool()).toBe("select");
  });
});

function setupUI(doc: VectorDocument, ids: string[] = []) {
  const store = new FakeDocStore(doc);
  const selection = new Selection();
  selection.set(ids);
  const view = new ViewState();
  const measure = { current: measureFrame };
  render(
    <ViewContext.Provider value={view}>
      <DocStoreContext.Provider value={store as unknown as DocStore}>
        <ContextBar selection={selection} measure={measure} />
        <PropertiesPanel selection={selection} measure={measure} />
      </DocStoreContext.Provider>
    </ViewContext.Provider>,
  );
  return { store, selection, view };
}

async function commitInput(field: HTMLElement, text: string) {
  fireEvent.focus(field);
  fireEvent.change(field, { target: { value: text } });
  fireEvent.keyDown(field, { key: "Enter" });
  await settle();
}

describe("ContextBar and PropertiesPanel document editing", () => {
  it("shows 'Editar documento' when nothing is selected and switches to artboard controls on click", async () => {
    const doc = createDocument({ width: 297, height: 210 });
    const { store, view } = setupUI(doc);

    const editBtn = screen.getByRole("button", { name: "Editar documento" });
    fireEvent.click(editBtn);
    expect(view.getSnapshot().tool).toBe("artboard");

    // Artboard mode shows An/Al inputs in ContextBar and "Listo" button.
    const widthInput = screen.getByRole("textbox", { name: "Ancho de hoja" }) as HTMLInputElement;
    expect(widthInput.value).toBe("297");
    await commitInput(widthInput, "350");
    expect(store.getSnapshot().document!.page).toEqual({ width: 350, height: 210 });

    fireEvent.click(screen.getAllByRole("button", { name: "Listo" })[0]!);
    expect(view.getSnapshot().tool).toBe("select");
  });

  it("edits the active artboard (not the page) in the bar and the panel; fit-to-content is page-only", async () => {
    const doc = createDocument({ width: 100, height: 50 });
    doc.artboards.push({ id: "b", name: "Lomo", x: 150, y: 10, width: 60, height: 40 });
    const { store, view } = setupUI(doc);
    act(() => view.setTool("artboard"));
    act(() => view.setActiveArtboard("b"));

    const props = screen.getByRole("group", { name: "Documento" });
    expect(within(props).getByText("Lomo · 60 × 40 mm")).toBeTruthy();
    const bar = screen.getByRole("textbox", { name: "Ancho de hoja" }) as HTMLInputElement;
    expect(bar.value).toBe("60");
    expect(screen.getByText("Lomo", { selector: ".what" })).toBeTruthy();
    expect((within(props).getByRole("button", { name: "Ajustar al contenido" }) as HTMLButtonElement).disabled).toBe(true);

    await commitInput(bar, "80");
    expect(store.getSnapshot().document!.artboards[1]).toMatchObject({ x: 150, y: 10, width: 80, height: 40 });
    expect(store.getSnapshot().document!.page).toEqual({ width: 100, height: 50 });

    // Anchor at the bottom-right: the frame grows left/up, keeping that corner.
    fireEvent.click(within(props).getByRole("button", { name: "Abajo derecha" }));
    await commitInput(within(props).getByRole("textbox", { name: "Alto de página" }), "60");
    expect(store.getSnapshot().document!.artboards[1]).toMatchObject({ x: 150, y: -10, width: 80, height: 60 });

    fireEvent.click(within(props).getByRole("button", { name: "Invertir orientación" }));
    await settle();
    expect(store.getSnapshot().document!.artboards[1]).toMatchObject({ width: 60, height: 80 });

    act(() => view.setActiveArtboard(store.getSnapshot().document!.artboards[0]!.id));
    expect((within(props).getByRole("button", { name: "Ajustar al contenido" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("resizes from chosen 3x3 anchor in PropertiesPanel and fits to content", async () => {
    const doc = createDocument({ width: 100, height: 80 });
    const r = createRect({ width: 30, height: 20, transform: { x: 10, y: 15, rotation: 0, scaleX: 1, scaleY: 1 } });
    doc.layers[0]!.children.push(r);
    const { store, view } = setupUI(doc, [r.id]);

    // Activating artboard tool shows DocumentProps even while a shape is selected.
    act(() => view.setTool("artboard"));
    const props = screen.getByRole("group", { name: "Documento" });
    fireEvent.click(within(props).getByRole("button", { name: "Centro" }));
    expect(view.getSnapshot().pageAnchor).toBe("center");

    // Changing page width via ContextBar respects the center anchor (+50 mm on each side).
    await commitInput(screen.getByRole("textbox", { name: "Ancho de hoja" }), "200");
    expect(store.getSnapshot().document!.page).toEqual({ width: 200, height: 80 });
    expect(store.getSnapshot().document!.layers[0]!.children[0]!.transform).toMatchObject({ x: 60, y: 15 });

    // Fit to content shrinks the page around the 30×20 rect and places it at (0, 0).
    fireEvent.click(within(props).getByRole("button", { name: "Ajustar al contenido" }));
    await settle();
    expect(store.getSnapshot().document!.page).toEqual({ width: 30, height: 20 });
    expect(store.getSnapshot().document!.layers[0]!.children[0]!.transform).toMatchObject({ x: 0, y: 0 });
  });
});

describe("artboardTool with several artboards", () => {
  const tf = (x: number, y: number) => ({ x, y, rotation: 0, scaleX: 1, scaleY: 1 });
  function multi() {
    const doc = createDocument({ width: 100, height: 50 });
    doc.artboards[0]!.name = "Frente";
    doc.artboards.push({ id: "b", name: "Lomo", x: 150, y: 0, width: 60, height: 50 });
    doc.layers[0]!.children.push(
      createRect({ id: "in-front", width: 10, height: 10, transform: tf(10, 10) }),
      createRect({ id: "in-lomo", width: 10, height: 10, transform: tf(160, 10) }),
    );
    return makeToolEnv(doc, { snap: false });
  }
  const doc = (env: ReturnType<typeof multi>) => env.store.getSnapshot().document!;

  it("shows the active artboard by name and a click inside another one activates it", () => {
    const env = multi();
    expect(env.tool.overlay?.(env.ctx)?.artboard).toEqual({ box: { x: 0, y: 0, width: 100, height: 50 }, title: "Frente · 100 × 50 mm" });
    env.tool.onPointerDown(env.pt({ x: 180, y: 25 }), env.ctx);
    env.tool.onPointerUp(env.pt({ x: 180, y: 25 }), env.ctx);
    expect(env.getActiveArtboard()).toBe("b");
    expect(env.tool.overlay?.(env.ctx)?.artboard).toEqual({ box: { x: 150, y: 0, width: 60, height: 50 }, title: "Lomo · 60 × 50 mm" });
    // Empty canvas between artboards keeps the selection.
    env.tool.onPointerDown(env.pt({ x: 125, y: 25 }), env.ctx);
    env.tool.onPointerUp(env.pt({ x: 125, y: 25 }), env.ctx);
    expect(env.getActiveArtboard()).toBe("b");
  });

  it("dragging an artboard moves it with its artwork; Alt moves it alone; the first one stays", async () => {
    const env = multi();
    env.tool.onPointerDown(env.pt({ x: 180, y: 25 }), env.ctx);
    env.tool.onPointerMove(env.pt({ x: 210, y: 35 }), env.ctx);
    expect(env.getOverlay()?.artboard?.box).toMatchObject({ x: 180, y: 10 });
    env.tool.onPointerUp(env.pt({ x: 210, y: 35 }), env.ctx);
    await settle();
    expect(doc(env).artboards[1]).toMatchObject({ x: 180, y: 10 });
    expect(doc(env).layers[0]!.children[1]!.transform).toMatchObject({ x: 190, y: 20 });
    expect(doc(env).layers[0]!.children[0]!.transform).toMatchObject({ x: 10, y: 10 });

    env.tool.onPointerDown(env.pt({ x: 200, y: 30 }, { alt: true }), env.ctx);
    env.tool.onPointerMove(env.pt({ x: 200, y: 60 }, { alt: true }), env.ctx);
    env.tool.onPointerUp(env.pt({ x: 200, y: 60 }, { alt: true }), env.ctx);
    await settle();
    expect(doc(env).artboards[1]).toMatchObject({ x: 180, y: 40 });
    expect(doc(env).layers[0]!.children[1]!.transform).toMatchObject({ x: 190, y: 20 });

    // Dragging inside the first artboard only selects it.
    env.tool.onPointerDown(env.pt({ x: 50, y: 25 }), env.ctx);
    env.tool.onPointerMove(env.pt({ x: 90, y: 45 }), env.ctx);
    env.tool.onPointerUp(env.pt({ x: 90, y: 45 }), env.ctx);
    await settle();
    expect(env.getActiveArtboard()).toBe(doc(env).artboards[0]!.id);
    expect(doc(env).artboards[0]).toMatchObject({ x: 0, y: 0 });
  });

  it("resizing a later artboard changes it, not the page", async () => {
    const env = multi();
    env.tool.onPointerDown(env.pt({ x: 180, y: 25 }), env.ctx); // select Lomo
    env.tool.onPointerUp(env.pt({ x: 180, y: 25 }), env.ctx);
    env.tool.onPointerDown(env.pt({ x: 210, y: 50 }), env.ctx); // its SE handle
    env.tool.onPointerMove(env.pt({ x: 240, y: 80 }), env.ctx);
    expect(env.getOverlay()?.artboard?.label).toBe("90 × 80 mm");
    env.tool.onPointerUp(env.pt({ x: 240, y: 80 }), env.ctx);
    await settle();
    expect(doc(env).artboards[1]).toMatchObject({ x: 150, y: 0, width: 90, height: 80 });
    expect(doc(env).page).toEqual({ width: 100, height: 50 });
  });

  it("the context menu adds an artboard (and activates it) or removes the active one", async () => {
    const env = multi();
    const entries = () => env.tool.contextItems!(env.pt({ x: 5, y: 5 }), env.ctx)!.filter((e) => "id" in e) as { id: string; disabled?: boolean; run(): void }[];
    entries().find((e) => e.id === "artboard.add")!.run();
    await settle();
    expect(doc(env).artboards.map((a) => a.name)).toEqual(["Frente", "Lomo", "Mesa 3"]);
    expect(env.getActiveArtboard()).toBe(doc(env).artboards[2]!.id);

    entries().find((e) => e.id === "artboard.remove")!.run();
    await settle();
    expect(doc(env).artboards.map((a) => a.name)).toEqual(["Frente", "Lomo"]);

    const single = makeToolEnv(createDocument({ width: 10, height: 10 }));
    const rm = (single.tool.contextItems!(single.pt({ x: 1, y: 1 }), single.ctx) as { id: string; disabled?: boolean }[]).find((e) => e.id === "artboard.remove");
    expect(rm?.disabled).toBe(true);
  });
});
