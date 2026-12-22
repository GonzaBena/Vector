import { PDFDict, PDFDocument, PDFName } from "pdf-lib";
import { describe, expect, it, vi } from "vitest";
import {
  applyCommand,
  colorModeCommands,
  createDocument,
  createRect,
  defaultLinearGradient,
  defaultRadialGradient,
  exportPdf,
  exportSvg,
  findNode,
  FontLibrary,
  gradientToCss,
  readVct,
  renderToContext,
  rgb,
  writeVct,
  type Render2DContext,
} from "../src/index";

describe("Linear & radial gradients and advanced stroke options", () => {
  it("persists gradients and dashOffset/miterLimit in .vct and converts stop colors on colorMode switch", () => {
    const doc = createDocument({ name: "Grad", width: 100, height: 100, colorMode: "rgb" });
    const rect = createRect({
      width: 50,
      height: 40,
      style: {
        fill: rgb(255, 0, 0),
        fillGradient: {
          type: "linear",
          angle: 45,
          stops: [
            { offset: 0, color: rgb(255, 0, 0) },
            { offset: 0.5, color: rgb(255, 255, 0) },
            { offset: 1, color: rgb(0, 0, 255) },
          ],
        },
        stroke: {
          color: rgb(0, 0, 0),
          width: 1.5,
          cap: "round",
          join: "miter",
          dash: [4, 2],
          dashOffset: 1.5,
          miterLimit: 6,
        },
      },
    });
    doc.layers[0]!.children.push(rect);

    // Round-trip .vct
    const loaded = readVct(writeVct({ document: doc, assets: new Map() })).document;
    const loadedRect = findNode(loaded, rect.id)!.node;
    expect(loadedRect.style.fillGradient?.type).toBe("linear");
    expect(loadedRect.style.fillGradient?.stops).toHaveLength(3);
    expect(loadedRect.style.stroke?.dashOffset).toBe(1.5);
    expect(loadedRect.style.stroke?.miterLimit).toBe(6);

    // Convert RGB -> CMYK
    const { doc: cmykDoc } = applyCommand(loaded, colorModeCommands(loaded, "cmyk"));
    const cmykRect = findNode(cmykDoc, rect.id)!.node;
    expect(cmykRect.style.fillGradient?.stops.every((s) => s.color.space === "cmyk")).toBe(true);
    expect(gradientToCss(cmykRect.style.fillGradient!)).toContain("linear-gradient(");
  });

  it("exports linear & radial gradients and dashOffset/miterLimit to SVG and PDF", async () => {
    const doc = createDocument({ name: "ExportGrad", width: 100, height: 100, colorMode: "rgb" });
    const r1 = createRect({
      width: 40,
      height: 30,
      style: {
        fill: null,
        fillGradient: defaultLinearGradient("rgb"),
        stroke: {
          color: rgb(0, 0, 0),
          width: 1,
          cap: "butt",
          join: "miter",
          dash: [3, 1.5],
          dashOffset: 2,
          miterLimit: 5,
        },
      },
    });
    const r2 = createRect({
      width: 40,
      height: 30,
      transform: { x: 50, y: 10, rotation: 0, scaleX: 1, scaleY: 1 },
      style: {
        fill: null,
        fillGradient: defaultRadialGradient("rgb"),
        stroke: null,
      },
    });
    doc.layers[0]!.children.push(r1, r2);

    const svg = exportSvg(doc, { assets: new Map() });
    expect(svg).toContain(`<linearGradient id="grad-${r1.id}"`);
    expect(svg).toContain(`fill="url(#grad-${r1.id})"`);
    expect(svg).toContain(`<radialGradient id="grad-${r2.id}"`);
    expect(svg).toContain(`stroke-dashoffset="2"`);
    expect(svg).toContain(`stroke-miterlimit="5"`);

    const pdfBytes = await exportPdf(doc, { assets: new Map() });
    const parsedPdf = await PDFDocument.load(pdfBytes);
    const res = parsedPdf.getPage(0).node.normalizedEntries().Resources;
    const shadings = res.lookupMaybe(PDFName.of("Shading"), PDFDict);
    expect(shadings).toBeDefined();
    const sh1 = shadings!.lookup(PDFName.of("SH1"), PDFDict);
    const sh2 = shadings!.lookup(PDFName.of("SH2"), PDFDict);
    expect(sh1.get(PDFName.of("ShadingType"))?.toString()).toBe("2");
    expect(sh2.get(PDFName.of("ShadingType"))?.toString()).toBe("3");
  });

  it("invokes Canvas 2D createLinearGradient and lineDashOffset during renderToContext", () => {
    const doc = createDocument({ name: "CanvasGrad", width: 100, height: 100 });
    const rect = createRect({
      width: 40,
      height: 20,
      style: {
        fill: null,
        fillGradient: defaultLinearGradient("rgb"),
        stroke: { color: rgb(0, 0, 0), width: 1, cap: "butt", join: "miter", dash: [4, 2], dashOffset: 1, miterLimit: 8 },
      },
    });
    doc.layers[0]!.children.push(rect);

    const addColorStop = vi.fn();
    const createLinearGradient = vi.fn(() => ({ addColorStop }));
    const ctx: Render2DContext = {
      save: vi.fn(),
      restore: vi.fn(),
      transform: vi.fn(),
      setTransform: vi.fn(),
      getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      bezierCurveTo: vi.fn(),
      closePath: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      clip: vi.fn(),
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      lineCap: "butt",
      lineJoin: "miter",
      miterLimit: 10,
      lineDashOffset: 0,
      setLineDash: vi.fn(),
      globalAlpha: 1,
      createLinearGradient,
      drawImage: vi.fn(),
    };

    renderToContext(ctx, doc, { fonts: new FontLibrary(), images: new Map() });
    expect(createLinearGradient).toHaveBeenCalledTimes(1);
    expect(addColorStop).toHaveBeenCalledTimes(2);
    expect(ctx.miterLimit).toBe(8);
    expect(ctx.lineDashOffset).toBe(1);
  });
});
