import { describe, expect, it, vi } from "vitest";
import {
  createDocument,
  createGroup,
  createImage,
  createLayer,
  createRect,
  createReference,
  createText,
  FontLibrary,
  IDENTITY,
  type SceneNode,
  type VectorDocument,
} from "@vector/core";
import { drawGrid, drawOverlay, drawRulers, drawScene, rulerTicks, selectionAccentColor } from "../src/view/draw";
import { Viewport } from "../src/view/viewport";
import { names, recordingContext } from "./recording-ctx";

const PX_PER_MM = 96 / 25.4;

function docOf(nodes: SceneNode[]): VectorDocument {
  const doc = createDocument({ width: 297, height: 210 });
  const layer = createLayer("Capa 1");
  layer.children = nodes;
  doc.layers = [layer];
  return doc;
}

const noAssets = () => ({ images: new Map(), references: new Map(), fonts: new FontLibrary(), missingImage: { missing: true } });

function viewport(zoom: number, panX: number, panY: number, width = 1000, height = 800): Viewport {
  const v = new Viewport();
  v.setSize(width, height);
  v.zoom = zoom;
  v.panX = panX;
  v.panY = panY;
  return v;
}

describe("drawScene", () => {
  it("resolves an unchanged document once, whatever the viewport", () => {
    const assets = noAssets();
    const match = vi.spyOn(assets.fonts, "match");
    const doc = docOf([createText({ content: "hola" })]);
    drawScene(recordingContext(), doc, viewport(1, 0, 0), assets);
    const once = match.mock.calls.length;
    expect(once).toBeGreaterThan(0);
    drawScene(recordingContext(), doc, viewport(2, 30, 40), assets);
    expect(match).toHaveBeenCalledTimes(once);
    drawScene(recordingContext(), { ...doc }, viewport(2, 30, 40), assets);
    expect(match).toHaveBeenCalledTimes(once * 2);
  });

  it("paints the #141518 surround, the page with its shadow, then the document under the viewport transform", () => {
    const ctx = recordingContext(2000, 1600);
    const rect = createRect({ width: 20, height: 10, transform: { x: 10, y: 5, rotation: 0, scaleX: 1, scaleY: 1 } });
    const v = viewport(2, 100, 50);
    expect(drawScene(ctx, docOf([rect]), v, noAssets(), 2)).toBeNull();
    const calls = ctx.calls;
    const k = 2 * PX_PER_MM;

    const bg = calls.findIndex((c) => c.name === "fillStyle=" && c.args[0] === "#141518");
    expect(bg).toBeGreaterThanOrEqual(0);
    const bgRect = calls.findIndex((c, i) => i > bg && c.name === "fillRect");
    expect(calls[bgRect]!.args).toEqual([0, 0, 1000, 800]);

    const shadow = calls.findIndex((c) => c.name === "shadowColor=");
    expect(calls[shadow]!.args[0]).toBe("rgba(0, 0, 0, 0.5)");
    expect(calls.find((c) => c.name === "shadowBlur=")!.args[0]).toBe(48); // 24 px × dpr
    expect(calls.find((c) => c.name === "shadowOffsetY=")!.args[0]).toBe(8);
    const page = calls.findIndex((c, i) => i > shadow && c.name === "fillRect");
    expect(calls.findLast((c, i) => i < page && c.name === "fillStyle=")!.args[0]).toBe("#ffffff");
    const [px, py, pw, ph] = calls[page]!.args as number[];
    expect(px).toBeCloseTo(100, 9);
    expect(py).toBeCloseTo(50, 9);
    expect(pw).toBeCloseTo(297 * k, 9);
    expect(ph).toBeCloseTo(210 * k, 9);

    // The document: drawn in mm under (dpr · px/mm) scale and the pan, after the page.
    const xf = calls.findIndex((c, i) => i > page && c.name === "setTransform");
    const [a, b, c2, d, e, f] = calls[xf]!.args as number[];
    expect([b, c2]).toEqual([0, 0]);
    expect(a).toBeCloseTo(2 * k, 9);
    expect(d).toBeCloseTo(2 * k, 9);
    expect(e).toBeCloseTo(200, 9);
    expect(f).toBeCloseTo(100, 9);
    const rectXf = calls.findIndex((c, i) => i > xf && c.name === "transform");
    expect((calls[rectXf]!.args as number[]).slice(4)).toEqual([10, 5]);
    expect(calls.findIndex((c, i) => i > rectXf && c.name === "fill")).toBeGreaterThan(rectXf);
    // Shadow is off by the time the document is drawn.
    const shadowOff = calls.findIndex((c, i) => i > page && c.name === "shadowColor=" && c.args[0] === "transparent");
    const restoredBeforeDoc = names(calls.slice(page, xf)).includes("restore");
    expect(shadowOff >= 0 || restoredBeforeDoc).toBe(true);
  });

  it("an image whose bytes have not arrived yet is drawn with the placeholder instead of failing", () => {
    const ctx = recordingContext();
    const img = createImage("img1", { width: 30, height: 20 });
    const doc = docOf([img]);
    doc.assets = { img1: { id: "img1", kind: "image", mime: "image/png", path: "assets/img1", name: "a.png" } };
    const assets = noAssets();
    expect(drawScene(ctx, doc, viewport(1, 0, 0), assets)).toBeNull();
    const draw = ctx.calls.find((c) => c.name === "drawImage");
    expect(draw!.args[0]).toBe(assets.missingImage);
  });

  it("draws references (raster or the dashed placeholder)", () => {
    const ctx = recordingContext();
    const doc = docOf([createReference("pdf1", { width: 50, height: 40 })]);
    doc.assets = { pdf1: { id: "pdf1", kind: "pdf", mime: "application/pdf", path: "assets/pdf1", name: "t.pdf" } };
    drawScene(ctx, doc, viewport(1, 0, 0), noAssets());
    expect(ctx.calls.some((c) => c.name === "setLineDash" && (c.args[0] as number[]).join() === "2,2")).toBe(true);
    const raster = { raster: true };
    const ctx2 = recordingContext();
    drawScene(ctx2, doc, viewport(1, 0, 0), { ...noAssets(), references: new Map([["pdf1#1", raster]]) });
    expect(ctx2.calls.find((c) => c.name === "drawImage")!.args[0]).toBe(raster);
  });

  it("passes a layer factory: an offscreen canvas the size of the backing store, only for nodes that need one, reused across frames", () => {
    const createElement = vi.spyOn(document, "createElement");
    const canvases = () => createElement.mock.results.map((r) => r.value).filter((el) => el instanceof HTMLCanvasElement);
    const black = { space: "rgb", r: 0, g: 0, b: 0, a: 1 } as const;
    const fillOnly = createRect({ width: 20, height: 10, opacity: 0.5, style: { fill: black, stroke: null } });
    const framed = createRect({
      width: 20,
      height: 10,
      opacity: 0.5,
      style: { fill: black, stroke: { color: black, width: 2, cap: "butt", join: "miter", dash: [] } },
    });

    const ctx = recordingContext(2000, 1600);
    expect(drawScene(ctx, docOf([fillOnly]), viewport(1, 0, 0), noAssets(), 2)).toBeNull();
    expect(canvases()).toHaveLength(0);
    expect(ctx.calls.some((c) => c.name === "drawImage")).toBe(false);

    expect(drawScene(ctx, docOf([framed, framed]), viewport(1, 0, 0), noAssets(), 2)).toBeNull();
    expect(canvases()).toHaveLength(1);
    const layer = canvases()[0] as HTMLCanvasElement;
    expect([layer.width, layer.height]).toEqual([2000, 1600]);
    const composites = ctx.calls.filter((c) => c.name === "drawImage");
    expect(composites.map((c) => c.args)).toEqual([
      [layer, 0, 0, 2000, 1600],
      [layer, 0, 0, 2000, 1600],
    ]);

    drawScene(ctx, docOf([framed]), viewport(1, 0, 0), noAssets(), 2);
    expect(canvases()).toHaveLength(1);
    createElement.mockRestore();
  });

  it("text without its font: draws the page and a dashed placeholder without returning a fatal error", () => {
    const ctx = recordingContext();
    const r = drawScene(ctx, docOf([createText({ content: "Hola" })]), viewport(1, 0, 0), noAssets());
    expect(r).toBeNull();
    expect(ctx.calls.filter((c) => c.name === "fillRect")).toHaveLength(2);
    expect(ctx.calls.some((c) => c.name === "setLineDash")).toBe(true);
  });
});

describe("rulerTicks", () => {
  it("labels every 20 mm at 100 % (the first step of 1, 2, 5, 10, 20, 50, 100 that is ≥ 50 px apart)", () => {
    const v = viewport(1, 0, 0);
    const ticks = rulerTicks(v, "horizontal");
    const labels = ticks.filter((t) => t.label !== undefined);
    expect(labels.slice(0, 3).map((t) => t.label)).toEqual(["0", "20", "40"]);
    expect(labels[1]!.pos).toBeCloseTo(20 * PX_PER_MM, 9);
    // 1, 5 and 10 mm marks.
    expect(ticks.find((t) => t.mm === 1)!.kind).toBe("1");
    expect(ticks.find((t) => t.mm === 5)!.kind).toBe("5");
    expect(ticks.find((t) => t.mm === 10)!.kind).toBe("10");
    expect(ticks.find((t) => t.mm === 20)!.kind).toBe("label");
  });

  it("the label step follows the zoom", () => {
    const step = (z: number) => {
      const l = rulerTicks(viewport(z, 0, 0), "horizontal").filter((t) => t.label !== undefined);
      return l[1]!.mm - l[0]!.mm;
    };
    expect(step(14)).toBe(1); // 52.9 px per mm
    expect(step(4)).toBe(5);
    expect(step(0.5)).toBe(50);
    expect(step(0.2)).toBe(100);
    // Beyond the list, it keeps the 1-2-5 progression so labels never overlap.
    expect(step(0.02)).toBe(1000);
  });

  it("covers the visible length only, follows the pan, labels negative positions; vertical uses Y", () => {
    const v = viewport(1, 300, 120, 1000, 600);
    const h = rulerTicks(v, "horizontal");
    expect(Math.min(...h.map((t) => t.pos))).toBeGreaterThanOrEqual(0);
    expect(Math.max(...h.map((t) => t.pos))).toBeLessThanOrEqual(1000);
    const zero = h.find((t) => t.mm === 0)!;
    expect(zero.pos).toBeCloseTo(300, 9);
    expect(h.some((t) => t.label === "-60")).toBe(true);
    const vt = rulerTicks(v, "vertical");
    expect(vt.find((t) => t.mm === 0)!.pos).toBeCloseTo(120, 9);
    expect(Math.max(...vt.map((t) => t.pos))).toBeLessThanOrEqual(600);
  });

  it("skips mark levels closer than 3 px", () => {
    const ticks = rulerTicks(viewport(0.5, 0, 0), "horizontal"); // 1 mm = 1.9 px, 5 mm = 9.4 px
    expect(ticks.some((t) => t.kind === "1")).toBe(false);
    expect(ticks.some((t) => t.kind === "5")).toBe(true);
  });
});

describe("drawRulers", () => {
  it("paints the ruler background, the marks with their numbers and the cursor position in the accent color", () => {
    const ctx = recordingContext();
    const v = viewport(1, 0, 0);
    drawRulers(ctx, v, "horizontal", { x: 50, y: 10 });
    expect(ctx.calls.some((c) => c.name === "fillStyle=" && c.args[0] === "#202125")).toBe(true);
    expect(ctx.calls.filter((c) => c.name === "fillText").map((c) => c.args[0])).toContain("40");
    const accent = ctx.calls.findIndex((c) => c.name === "strokeStyle=" && c.args[0] === "#4c8dff");
    expect(accent).toBeGreaterThanOrEqual(0);
    const cursorX = 50 * PX_PER_MM;
    expect(
      ctx.calls.some((c, i) => i > accent && c.name === "moveTo" && Math.abs((c.args[0] as number) - cursorX) < 1),
    ).toBe(true);
  });

  it("without a cursor there is no accent mark", () => {
    const ctx = recordingContext();
    drawRulers(ctx, viewport(1, 0, 0), "vertical", null);
    expect(ctx.calls.some((c) => c.name === "strokeStyle=" && c.args[0] === "#4c8dff")).toBe(false);
  });
});

describe("drawOverlay", () => {
  it("draws the edited text's selection translucent and its caret as a 1 px accent line", () => {
    const ctx = recordingContext();
    const v = viewport(1, 10, 20);
    const matrix = [1, 0, 0, 1, 5, 5] as [number, number, number, number, number, number];
    drawOverlay(ctx, { text: { matrix, caret: { x: 2, top: 1, height: 4 }, selection: [{ x: 0, y: 1, width: 2, height: 4 }] } }, v);
    expect(ctx.calls.some((c) => c.name === "fillStyle=" && c.args[0] === "rgba(76, 141, 255, 0.3)")).toBe(true);
    expect(names(ctx.calls)).toContain("fill");
    const to = ctx.calls.filter((c) => c.name === "lineTo").at(-1)!.args as number[];
    const from = ctx.calls.filter((c) => c.name === "moveTo").at(-1)!.args as number[];
    expect(to[1]! - from[1]!).toBeCloseTo(4 * PX_PER_MM, 9);
    expect(ctx.calls.some((c) => c.name === "strokeStyle=" && c.args[0] === "#4c8dff")).toBe(true);
  });

  it("draws no caret when the overlay says none", () => {
    const ctx = recordingContext();
    drawOverlay(ctx, { text: { matrix: [1, 0, 0, 1, 0, 0], caret: null, selection: [] } }, viewport(1, 0, 0));
    expect(names(ctx.calls)).not.toContain("stroke");
  });

  it("clips the edited text's selection and caret when a clip box is given", () => {
    const ctx = recordingContext();
    drawOverlay(
      ctx,
      {
        text: {
          matrix: [1, 0, 0, 1, 0, 0],
          caret: { x: 2, top: 1, height: 4 },
          selection: [{ x: 0, y: 1, width: 2, height: 4 }],
          clip: { x: 0, y: 0, width: 10, height: 5 },
        },
      },
      viewport(1, 0, 0),
    );
    const callNames = names(ctx.calls);
    expect(callNames).toContain("clip");
    expect(callNames.indexOf("clip")).toBeLessThan(callNames.indexOf("fill"));
  });

  it("marks an overflowing text with a #e05555 frame and a + at its bottom-right corner", () => {
    const ctx = recordingContext();
    drawOverlay(ctx, { overflow: [{ matrix: [1, 0, 0, 1, 0, 0], box: { x: 0, y: 0, width: 10, height: 5 } }] }, viewport(1, 0, 0));
    expect(ctx.calls.some((c) => c.name === "strokeStyle=" && c.args[0] === "#e05555")).toBe(true);
    const mark = ctx.calls.find((c) => c.name === "fillRect")!.args as number[];
    expect(mark[0]! + mark[2]!).toBeCloseTo(Math.round(10 * PX_PER_MM), 5);
    expect(mark[1]).toBeCloseTo(Math.round(5 * PX_PER_MM), 5);
  });

  it("draws the marquee in screen space, dashed in the accent color", () => {
    const ctx = recordingContext();
    const v = viewport(1, 10, 20);
    drawOverlay(ctx, { marquee: { x: 0, y: 0, width: 10, height: 5 } }, v);
    const r = ctx.calls.find((c) => c.name === "strokeRect")!.args as number[];
    expect(r[0]).toBeCloseTo(10.5, 9);
    expect(r[2]).toBeCloseTo(10 * PX_PER_MM, 9);
    expect(ctx.calls.some((c) => c.name === "strokeStyle=" && c.args[0] === "#4c8dff")).toBe(true);
  });

  it("draws the selection's outline, 8 white 7 px handles and the rotation circle 20 px above, at any zoom", () => {
    for (const zoom of [1, 4]) {
      const ctx = recordingContext();
      const v = viewport(zoom, 10, 20);
      const selection = { box: { x: 0, y: 0, width: 10, height: 5 }, matrix: [1, 0, 0, 1, 5, 5] as [number, number, number, number, number, number] };
      drawOverlay(ctx, { selection, label: "10 × 5 mm" }, v);
      const squares = ctx.calls.filter((c) => c.name === "fillRect" || c.name === "strokeRect").map((c) => c.args as number[]);
      const handles = squares.filter((r) => r[2] === 7 && r[3] === 7);
      expect(handles.length).toBe(16); // filled and stroked
      const n = v.toScreen({ x: 10, y: 5 });
      const arc = ctx.calls.find((c) => c.name === "arc")!.args as number[];
      expect(arc[0]).toBeCloseTo(n.x, 6);
      expect(arc[1]).toBeCloseTo(n.y - 20, 6);
      expect(ctx.calls.some((c) => c.name === "fillStyle=" && c.args[0] === "#ffffff")).toBe(true);
      const text = ctx.calls.find((c) => c.name === "fillText")!;
      expect(text.args[0]).toBe("10 × 5 mm");
      // Under the box, centered.
      expect(text.args[1]).toBeCloseTo(v.toScreen({ x: 10, y: 0 }).x, 6);
      expect(text.args[2] as number).toBeGreaterThan(v.toScreen({ x: 0, y: 10 }).y);
    }
  });
});

describe("snap guides and grid", () => {
  it("drawOverlay draws each guide edge to edge of the view in #ff4fa3", () => {
    const ctx = recordingContext();
    const v = viewport(1, 100, 50, 1000, 800);
    drawOverlay(ctx, { guides: [{ axis: "x", at: 20 }, { axis: "y", at: 10 }] }, v);
    const pink = ctx.calls.findIndex((c) => c.name === "strokeStyle=" && c.args[0] === "#ff4fa3");
    expect(pink).toBeGreaterThanOrEqual(0);
    const lines = ctx.calls.slice(pink).filter((c) => c.name === "moveTo" || c.name === "lineTo");
    const x = 100 + 20 * PX_PER_MM;
    const y = 50 + 10 * PX_PER_MM;
    expect(lines[0]!.args[1]).toBe(0);
    expect(lines[1]!.args[1]).toBe(800);
    expect(Math.abs((lines[0]!.args[0] as number) - x)).toBeLessThan(1);
    expect(lines[2]!.args[0]).toBe(0);
    expect(lines[3]!.args[0]).toBe(1000);
    expect(Math.abs((lines[2]!.args[1] as number) - y)).toBeLessThan(1);
  });

  it("drawOverlay draws snapVisuals: finite segments, equal-spacing distance pills, center crosshairs, and contact tags", () => {
    const ctx = recordingContext();
    const v = viewport(1, 0, 0, 1000, 800);
    drawOverlay(
      ctx,
      {
        snapVisuals: {
          fullGuides: [],
          segments: [
            { a: { x: 20, y: 10 }, b: { x: 20, y: 60 }, kind: "align" },
            { a: { x: 30, y: 30 }, b: { x: 60, y: 50 }, kind: "edge" },
          ],
          markers: [{ x: 20, y: 35, kind: "edge", label: "borde" }],
          spacings: [{ axis: "x", from: 20, to: 40, at: 35, gap: 20 }],
          centers: [{ x: 10, y: 35, active: true, label: "centro" }],
        },
      },
      v,
    );
    const texts = ctx.calls.filter((c) => c.name === "fillText").map((c) => c.args[0]);
    expect(texts).toContain("20 mm");
    expect(texts).toContain("borde");
    expect(ctx.calls.some((c) => c.name === "strokeStyle=" && c.args[0] === "#ff4fa3")).toBe(true);
    expect(ctx.calls.some((c) => c.name === "arc")).toBe(true);
  });

  it("drawOverlay draws the outline, 6 px node squares (filled when selected) and 5 px handle circles", () => {
    const ctx = recordingContext();
    const v = viewport(1, 0, 0, 1000, 800);
    drawOverlay(
      ctx,
      {
        outline: [[{ type: "M", x: 0, y: 0 }, { type: "L", x: 10, y: 0 }]],
        nodes: [
          { p: { x: 0, y: 0 }, selected: true, handles: [{ x: 3, y: 3 }] },
          { p: { x: 10, y: 0 }, selected: false, handles: [] },
        ],
      },
      v,
    );
    expect(ctx.calls.filter((c) => c.name === "fillRect").map((c) => c.args.slice(2))).toEqual([[6, 6], [6, 6]]);
    const fills = ctx.calls.filter((c) => c.name === "fillStyle=").map((c) => c.args[0]);
    expect(fills.slice(-2)).toEqual(["#4c8dff", "#ffffff"]);
    const arc = ctx.calls.find((c) => c.name === "arc")!;
    expect(arc.args[2]).toBe(2.5);
    expect(ctx.calls.some((c) => c.name === "stroke")).toBe(true);
  });

  it("draws corner widgets as 7 px circles in the accent color", () => {
    const ctx = recordingContext();
    drawOverlay(ctx, { corners: [{ x: 5, y: 5 }] }, viewport(1, 0, 0, 1000, 800));
    const arc = ctx.calls.find((c) => c.name === "arc")!;
    expect(arc.args[2]).toBe(3.5);
    expect(ctx.calls.filter((c) => c.name === "fillStyle=").map((c) => c.args[0])).toContain("#ffffff");
    expect(ctx.calls.filter((c) => c.name === "strokeStyle=").map((c) => c.args[0])).toContain("#4c8dff");
    expect(ctx.calls.some((c) => c.name === "stroke")).toBe(true);
  });

  it("drawGrid paints 5 mm and 10 mm lines; the 5 mm ones go when under 4 px apart", () => {
    const page = { width: 40, height: 20 };
    const near = recordingContext();
    drawGrid(near, viewport(1, 0, 0), page);
    const colors = (c: ReturnType<typeof recordingContext>) =>
      c.calls.filter((x) => x.name === "strokeStyle=").map((x) => x.args[0]);
    expect(colors(near)).toEqual(["rgba(0, 0, 0, 0.06)", "rgba(0, 0, 0, 0.12)"]);
    const far = recordingContext();
    drawGrid(far, viewport(0.1, 0, 0), page); // 5 mm = 1.9 px
    expect(colors(far)).toEqual(["rgba(0, 0, 0, 0.12)"]);
  });

  it("drawGrid honours custom gridMm and majorEvery", () => {
    const page = { width: 40, height: 20 };
    const ctx = recordingContext();
    drawGrid(ctx, viewport(1, 0, 0), page, 10, 4);
    // Vertical lines at 0, 10, 20, 30, 40 -> 5 vertical + 3 horizontal (0, 10, 20) = 8 moveTo calls total
    expect(ctx.calls.filter((x) => x.name === "moveTo")).toHaveLength(8);
  });

  it("selectionAccentColor uses the shared group/layer labelColor and falls back when items span different groups", () => {
    const a1 = createRect({ name: "a1" });
    const a2 = createRect({ name: "a2" });
    const gA = createGroup([a1, a2], { name: "Grupo A", labelColor: "#30a46c" });
    const b1 = createRect({ name: "b1" });
    const gB = createGroup([b1], { name: "Grupo B", labelColor: "#e5484d" });
    const gB2 = createGroup([createRect({ name: "b2" })], { name: "Grupo B2", labelColor: "#30a46c" });
    const lone = createRect({ name: "suelto" });
    const doc = docOf([gA, gB, gB2, lone]);

    // Group itself or elements within the same group share its color
    expect(selectionAccentColor(doc, [gA.id])).toBe("#30a46c");
    expect(selectionAccentColor(doc, [a1.id])).toBe("#30a46c");
    expect(selectionAccentColor(doc, [a1.id, a2.id])).toBe("#30a46c");

    // Elements from different groups (even with same hex) or mixed with an uncolored node fall back to default
    expect(selectionAccentColor(doc, [a1.id, b1.id])).toBeUndefined();
    expect(selectionAccentColor(doc, [a1.id, gB2.children[0]!.id])).toBeUndefined();
    expect(selectionAccentColor(doc, [a1.id, lone.id])).toBeUndefined();
    expect(selectionAccentColor(doc, [lone.id])).toBeUndefined();

    // drawOverlay paints the selection box, size pill, and dashed scope using the provided color
    const ctx = recordingContext();
    const frame = { box: { x: 0, y: 0, width: 20, height: 10 }, matrix: IDENTITY };
    drawOverlay(
      ctx,
      { selection: frame, selectionColor: "#30a46c", scope: frame, scopeColor: "#30a46c", label: "20 × 10 mm" },
      viewport(1, 0, 0, 1000, 800),
    );
    const strokes = ctx.calls.filter((c) => c.name === "strokeStyle=").map((c) => c.args[0]);
    const fills = ctx.calls.filter((c) => c.name === "fillStyle=").map((c) => c.args[0]);
    expect(strokes).toEqual(["#30a46c", "#30a46c"]);
    expect(fills).toContain("#30a46c");
  });
});
