import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import {
  cmyk,
  createDocument,
  createGroup,
  createImage,
  createRect,
  createText,
  rgb,
  type SceneNode,
  type VctFile,
} from "@vector/core";
import { imageSize } from "../src/render/images";
import { renderPng } from "../src/render/png";

const fixture = (p: string) =>
  new Uint8Array(readFileSync(fileURLToPath(new URL(`../../core/test/fixtures/${p}`, import.meta.url))));

function fileWith(children: SceneNode[], w = 100, h = 50, withAssets = true): VctFile {
  const document = createDocument({ name: "T", width: w, height: h });
  document.layers[0]!.children = children;
  const assets = new Map<string, Uint8Array>();
  if (withAssets) {
    document.assets = {
      img: { id: "img", kind: "image", mime: "image/png", path: "assets/img.png", name: "img", width: 4, height: 2 },
      font: { id: "font", kind: "font", mime: "font/ttf", path: "assets/font.ttf", name: "NotoSans" },
    };
    assets.set("img", fixture("images/red-4x2.png"));
    assets.set("font", fixture("fonts/NotoSans-Regular.ttf"));
  }
  return { document, assets };
}

async function pixels(png: Uint8Array) {
  const img = await loadImage(Buffer.from(png));
  const c = createCanvas(img.width, img.height);
  const ctx = c.getContext("2d");
  ctx.drawImage(img, 0, 0);
  const at = (x: number, y: number) => Array.from(ctx.getImageData(x, y, 1, 1).data);
  return { width: img.width, height: img.height, at, ctx };
}

const fillRed = { fill: rgb(255, 0, 0), stroke: null };

describe("renderPng", () => {
  it("100x50 mm at 254 dpi is 1000x500 px", async () => {
    const r = await renderPng(fileWith([]), { dpi: 254 });
    expect([r.width, r.height, r.dpi]).toEqual([1000, 500, 254]);
    const p = await pixels(r.png);
    expect([p.width, p.height]).toEqual([1000, 500]);
  });

  it("red rect on white background", async () => {
    const f = fileWith([createRect({ transform: { x: 10, y: 10, rotation: 0, scaleX: 1, scaleY: 1 }, width: 20, height: 20, style: fillRed })]);
    const p = await pixels((await renderPng(f, { dpi: 254 })).png);
    expect(p.at(200, 200)).toEqual([255, 0, 0, 255]);
    expect(p.at(50, 50)).toEqual([255, 255, 255, 255]);
  });

  it("transparent background when null", async () => {
    const p = await pixels((await renderPng(fileWith([]), { dpi: 25.4, background: null })).png);
    expect(p.at(5, 5)[3]).toBe(0);
  });

  it("cmyk black rect renders black", async () => {
    const f = fileWith([createRect({ width: 20, height: 20, style: { fill: cmyk(0, 0, 0, 100), stroke: null } })]);
    const p = await pixels((await renderPng(f, { dpi: 254 })).png);
    const [r, g, b, a] = p.at(100, 100);
    expect(r! + g! + b!).toBeLessThan(60);
    expect(a).toBe(255);
  });

  it("clip group masks an image", async () => {
    const mask = createRect({ width: 20, height: 20, style: fillRed });
    const img = createImage("img", { width: 40, height: 40 });
    const f = fileWith([createGroup([mask, img], { clip: true })]);
    const p = await pixels((await renderPng(f, { dpi: 254 })).png);
    expect(p.at(100, 100)).toEqual([255, 0, 0, 255]);
    expect(p.at(300, 300)).toEqual([255, 255, 255, 255]);
  });

  it("throws MISSING_ASSET when image bytes are absent", async () => {
    const f = fileWith([createImage("img")]);
    f.assets.delete("img");
    await expect(renderPng(f, { dpi: 50 })).rejects.toMatchObject({ code: "MISSING_ASSET" });
  });

  it("variable-bound image decodes the bound asset, not the node's own", async () => {
    const f = fileWith([createImage("A", { width: 40, height: 40, bindings: [{ property: "asset", variable: "foto" }] })]);
    f.document.assets["A"] = { id: "A", kind: "image", mime: "image/png", path: "assets/a.png", name: "A", width: 4, height: 2 };
    f.document.variables = [{ name: "foto", type: "image", value: "img" }];
    const p = await pixels((await renderPng(f, { dpi: 254 })).png);
    expect(p.at(100, 100)).toEqual([255, 0, 0, 255]);
  });

  it("hidden image with garbage bytes does not throw", async () => {
    const f = fileWith([createImage("bad", { visible: false })]);
    f.document.assets["bad"] = { id: "bad", kind: "image", mime: "image/png", path: "assets/bad.png", name: "bad", width: 1, height: 1 };
    f.assets.set("bad", new Uint8Array([1, 2, 3]));
    await expect(renderPng(f, { dpi: 50 })).resolves.toBeDefined();
  });

  it("clip mask child's asset is not decoded", async () => {
    const f = fileWith([createGroup([createImage("bad"), createRect({ width: 5, height: 5 })], { clip: true })]);
    f.document.assets["bad"] = { id: "bad", kind: "image", mime: "image/png", path: "assets/bad.png", name: "bad", width: 1, height: 1 };
    f.assets.set("bad", new Uint8Array([1, 2, 3]));
    await expect(renderPng(f, { dpi: 50 })).resolves.toBeDefined();
  });

  it.each([0, -1, NaN, Infinity])("rejects dpi %s with INVALID_DPI", async (dpi) => {
    await expect(renderPng(fileWith([]), { dpi })).rejects.toMatchObject({ code: "INVALID_DPI" });
  });

  it("text draws dark pixels inside its box", async () => {
    const t = createText({
      content: "TETE",
      transform: { x: 10, y: 10, rotation: 0, scaleX: 1, scaleY: 1 },
      font: { family: "Noto Sans", weight: 400, style: "normal", size: 40 },
    });
    const f = fileWith([t]);
    const p = await pixels((await renderPng(f, { dpi: 254 })).png);
    let dark = 0;
    for (let y = 100; y < 250; y += 2) for (let x = 100; x < 500; x += 2) if (p.at(x, y)[0]! < 100) dark++;
    expect(dark).toBeGreaterThan(20);
  });

  it("nodeId crops to bounds plus 2 mm each side", async () => {
    const rect = createRect({ transform: { x: 10, y: 10, rotation: 0, scaleX: 1, scaleY: 1 }, width: 20, height: 10, style: fillRed });
    const r = await renderPng(fileWith([rect]), { dpi: 254, nodeId: rect.id });
    expect([r.width, r.height]).toEqual([240, 140]);
    const p = await pixels(r.png);
    expect(p.at(120, 70)).toEqual([255, 0, 0, 255]);
    expect(p.at(5, 5)).toEqual([255, 255, 255, 255]);
  });

  it("unknown nodeId throws NODE_NOT_FOUND", async () => {
    await expect(renderPng(fileWith([]), { dpi: 100, nodeId: "nope" })).rejects.toMatchObject({ code: "NODE_NOT_FOUND", detail: "nope" });
  });

  it("caps pixel size at maxPx and reports effective dpi", async () => {
    const r = await renderPng(fileWith([], 2000, 2000, false), { dpi: 300 });
    expect(Math.max(r.width, r.height)).toBeLessThanOrEqual(4096);
    expect(r.dpi).toBeCloseTo((300 * 4096) / ((2000 * 300) / 25.4), 5);
    expect(r.dpi).toBeLessThan(300);
  });

  it("corrupt image bytes throw INVALID_IMAGE", async () => {
    const f = fileWith([createImage("bad", { width: 10, height: 10 })]);
    f.document.assets["bad"] = { id: "bad", kind: "image", mime: "image/png", path: "assets/bad.png", name: "bad.png" };
    f.assets.set("bad", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]));
    await expect(renderPng(f, { dpi: 72 })).rejects.toMatchObject({ code: "INVALID_IMAGE" });
  });

  it("nodeId crop margin accounts for half stroke width", async () => {
    const rect = createRect({
      transform: { x: 20, y: 20, rotation: 0, scaleX: 1, scaleY: 1 },
      width: 10,
      height: 10,
      style: { fill: null, stroke: { color: { space: "rgb", r: 0, g: 0, b: 0, a: 1 }, width: 6, cap: "butt", join: "miter", dash: [] } },
    });
    // bounds 10x10 + 2mm margin + 3mm half-stroke each side = 20x20 mm -> 200x200 px at 254 dpi
    const r = await renderPng(fileWith([rect]), { dpi: 254, nodeId: rect.id });
    expect([r.width, r.height]).toEqual([200, 200]);
  });
});

describe("imageSize", () => {
  it("reads PNG dimensions", async () => {
    expect(await imageSize(fixture("images/red-4x2.png"))).toEqual({ width: 4, height: 2 });
  });
  it("garbage throws INVALID_IMAGE", async () => {
    await expect(imageSize(new Uint8Array([1, 2, 3]))).rejects.toMatchObject({ code: "INVALID_IMAGE" });
  });
});
