import { describe, it, expect } from "vitest";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import {
  createDocument,
  createGroup,
  createRect,
  exportPdf,
  FontLibrary,
  renderToContext,
  rgb,
  type SceneNode,
  type VctFile,
} from "@vector/core";
import { rasterizePdfPage } from "../src/pdf/pdf";
import { renderPng } from "../src/render/png";

// A 40×40 mm page at 10 px/mm (254 dpi). The rect spans 10..30 mm; its 4 mm stroke is centered on
// the edge, so its outer half covers 8..10 mm and its inner half 10..12 mm.
const PX_PER_MM = 10;
const BLACK = rgb(0, 0, 0);

function fileWith(children: SceneNode[]): VctFile {
  const document = createDocument({ name: "T", width: 40, height: 40 });
  document.layers[0]!.children = children;
  return { document, assets: new Map() };
}

const framed = () =>
  createRect({
    opacity: 0.5,
    width: 20,
    height: 20,
    transform: { x: 10, y: 10, rotation: 0, scaleX: 1, scaleY: 1 },
    style: { fill: BLACK, stroke: { color: BLACK, width: 4, cap: "butt", join: "miter", dash: [] } },
  });

const OUTER: [number, number] = [90, 200];
const INNER: [number, number] = [110, 200];
const FILL: [number, number] = [200, 200];

type Pixels = (x: number, y: number) => number[];

function expectClose(a: number[], b: number[]): void {
  for (let i = 0; i < 4; i++) expect(Math.abs(a[i]! - b[i]!), `${a} vs ${b}`).toBeLessThanOrEqual(2);
}

/** Outer stroke half, inner stroke half and fill are the same half-gray. */
function expectOnePiece(px: Pixels): void {
  const fill = px(...FILL);
  expectClose(px(...OUTER), px(...INNER));
  expectClose(px(...INNER), fill);
  expectClose(fill, [128, 128, 128, 255]);
}

/** Draws the nodes with renderToContext on a white napi canvas, with a napi layer factory. */
function drawNapi(children: SceneNode[], withLayers = true): { px: Pixels; layers: number } {
  const size = 40 * PX_PER_MM;
  const canvas = createCanvas(size, size);
  const ctx = canvas.getContext("2d");
  ctx.transform(PX_PER_MM, 0, 0, PX_PER_MM, 0, 0);
  let layers = 0;
  const layer = () => {
    layers++;
    const c = createCanvas(size, size);
    const g = c.getContext("2d");
    return {
      ctx: g,
      image: c,
      width: size,
      height: size,
      clear: () => {
        g.save();
        g.setTransform(1, 0, 0, 1, 0, 0);
        g.clearRect(0, 0, size, size);
        g.restore();
      },
    };
  };
  renderToContext(ctx, fileWith(children).document, {
    fonts: new FontLibrary(),
    images: new Map(),
    background: rgb(255, 255, 255),
    ...(withLayers ? { layer } : {}),
  });
  return { px: (x, y) => Array.from(ctx.getImageData(x, y, 1, 1).data), layers };
}

describe("object and group opacity as one piece", () => {
  it("canvas: a filled, stroked rect at 0.5 is one even gray (outer stroke = inner stroke = fill)", () => {
    const { px, layers } = drawNapi([framed()]);
    expect(layers).toBe(1);
    expectOnePiece(px);
  });

  it("canvas: two overlapping opaque rects in a 0.5 group do not show through each other", () => {
    const sq = (x: number) =>
      createRect({ width: 15, height: 15, transform: { x, y: 10, rotation: 0, scaleX: 1, scaleY: 1 }, style: { fill: BLACK, stroke: null } });
    const { px } = drawNapi([createGroup([sq(5), sq(15)], { opacity: 0.5 })]);
    const overlap = px(170, 150); // 17 mm: in both
    const single = px(70, 150); // 7 mm: in the first only
    expectClose(overlap, single);
    expectClose(single, [128, 128, 128, 255]);
  });

  it("canvas: without a layer factory rendering still works (per-paint alpha)", () => {
    const { px } = drawNapi([framed()], false);
    expectClose(px(...OUTER), [128, 128, 128, 255]);
    expectClose(px(...FILL), [128, 128, 128, 255]);
  });

  it("renderPng (render_preview): outer and inner stroke halves equal the fill", async () => {
    const r = await renderPng(fileWith([framed()]), { dpi: 254 });
    const img = await loadImage(Buffer.from(r.png));
    const c = createCanvas(img.width, img.height);
    const g = c.getContext("2d");
    g.drawImage(img, 0, 0);
    expectOnePiece((x, y) => Array.from(g.getImageData(x, y, 1, 1).data));
  });

  it("PDF export, rasterized: outer and inner stroke halves equal the fill", async () => {
    const bytes = await exportPdf(fileWith([framed()]).document, { assets: new Map() });
    const img = (await rasterizePdfPage(bytes, 1, 254)) as { width: number; height: number };
    const c = createCanvas(img.width, img.height);
    const g = c.getContext("2d");
    g.drawImage(img as Parameters<typeof g.drawImage>[0], 0, 0);
    expectOnePiece((x, y) => Array.from(g.getImageData(x, y, 1, 1).data));
  });
});
