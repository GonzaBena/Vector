import { describe, expect, it } from "vitest";
import { PDFDict, PDFDocument, PDFName } from "pdf-lib";
import {
  applyCommand,
  createDocument,
  createGroup,
  createLayer,
  createRect,
  exportPdf,
  exportSvg,
  renderToContext,
  rgb,
  type Render2DContext,
} from "../src/index";

function recordingCtx() {
  const ops: { gco: string; alpha: number; kind: string }[] = [];
  const stack: { gco: string; alpha: number }[] = [];
  let gco = "source-over";
  let alpha = 1;
  const ctx: Render2DContext = {
    save: () => stack.push({ gco, alpha }),
    restore: () => {
      const top = stack.pop();
      if (top) {
        gco = top.gco;
        alpha = top.alpha;
      }
    },
    transform: () => {},
    setTransform: () => {},
    getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
    beginPath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    bezierCurveTo: () => {},
    closePath: () => {},
    fill: () => ops.push({ gco, alpha, kind: "fill" }),
    stroke: () => ops.push({ gco, alpha, kind: "stroke" }),
    clip: () => {},
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    lineCap: "butt",
    lineJoin: "miter",
    miterLimit: 10,
    setLineDash: () => {},
    get globalAlpha() {
      return alpha;
    },
    set globalAlpha(v: number) {
      alpha = v;
    },
    get globalCompositeOperation() {
      return gco;
    },
    set globalCompositeOperation(v: string) {
      gco = v;
    },
    drawImage: () => ops.push({ gco, alpha, kind: "drawImage" }),
  };
  return { ctx, ops };
}

describe("Blend Modes (model, Canvas 2D, SVG, PDF)", () => {
  it("supports updateNode and updateLayer blendMode with clean undo", () => {
    const r = createRect({ width: 20, height: 20 });
    const doc = createDocument();
    doc.layers[0]!.children = [r];

    const res1 = applyCommand(doc, { type: "updateNode", id: r.id, patch: { blendMode: "multiply" } });
    expect(res1.doc.layers[0]!.children[0]!.blendMode).toBe("multiply");
    const undone1 = applyCommand(res1.doc, res1.inverse);
    expect(undone1.doc.layers[0]!.children[0]!.blendMode).toBeUndefined();

    const res2 = applyCommand(doc, { type: "updateLayer", id: doc.layers[0]!.id, patch: { blendMode: "difference" } });
    expect(res2.doc.layers[0]!.blendMode).toBe("difference");
    const undone2 = applyCommand(res2.doc, res2.inverse);
    expect(undone2.doc.layers[0]!.blendMode).toBeUndefined();
  });

  it("applies globalCompositeOperation in Canvas 2D for blended nodes, groups, and layers", () => {
    const r = createRect({
      width: 20,
      height: 20,
      blendMode: "multiply",
      style: { fill: rgb(255, 0, 0), stroke: null },
    });
    const doc = createDocument();
    doc.layers[0]!.children = [r];

    const { ctx, ops } = recordingCtx();
    renderToContext(ctx, doc, { fonts: { lookup: () => undefined } as never, images: new Map() });
    expect(ops).toContainEqual({ gco: "multiply", alpha: 1, kind: "fill" });
    expect(ctx.globalCompositeOperation).toBe("source-over");

    // Layer-level blendMode with offscreen isolation composites the whole layer using the layer's blendMode.
    const l2 = createLayer("BlendLayer");
    l2.blendMode = "screen";
    l2.children = [createRect({ width: 10, height: 10, style: { fill: rgb(0, 255, 0), stroke: null } })];
    doc.layers.push(l2);
    const rec = recordingCtx();
    const offscreen = recordingCtx();
    renderToContext(rec.ctx, doc, {
      fonts: { lookup: () => undefined } as never,
      images: new Map(),
      layer: () => ({ ctx: offscreen.ctx, image: {}, width: 100, height: 100, clear: () => {} }),
    });
    expect(rec.ops).toContainEqual({ gco: "screen", alpha: 1, kind: "drawImage" });
    expect(offscreen.ops).toContainEqual({ gco: "source-over", alpha: 1, kind: "fill" });
  });

  it("exports mix-blend-mode in SVG and /BM in PDF ExtGState for nodes, groups, and layers", async () => {
    const r = createRect({
      width: 20,
      height: 20,
      blendMode: "overlay",
      style: { fill: rgb(255, 0, 0), stroke: null },
    });
    const g = createGroup([createRect({ width: 10, height: 10, style: { fill: rgb(0, 0, 255), stroke: null } })], {
      blendMode: "difference",
    });
    const doc = createDocument();
    doc.layers[0]!.blendMode = "multiply";
    doc.layers[0]!.children = [r, g];

    const svg = exportSvg(doc, { assets: new Map() });
    expect(svg).toContain('style="mix-blend-mode:multiply;isolation:isolate"');
    expect(svg).toContain('style="mix-blend-mode:overlay"');
    expect(svg).toContain('style="mix-blend-mode:difference;isolation:isolate"');

    const pdfBytes = await exportPdf(doc, { assets: new Map() });
    const parsedPdf = await PDFDocument.load(pdfBytes);
    const page = parsedPdf.getPages()[0]!;
    const extGState = page.node.normalizedEntries().Resources.lookup(PDFName.of("ExtGState"), PDFDict);
    const blendModes = extGState
      .entries()
      .map(([, val]) => parsedPdf.context.lookup(val, PDFDict).get(PDFName.of("BM"))?.toString());
    expect(blendModes).toContain("/Multiply");
    expect(blendModes).toContain("/Overlay");
    expect(blendModes).toContain("/Difference");
  });
});
