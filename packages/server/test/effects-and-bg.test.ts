import { createCanvas, loadImage } from "@napi-rs/canvas";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createDocument,
  createImage,
  createRect,
  findNode,
  rgb,
  type VctFile,
} from "@vector/core";
import { SystemFonts } from "../src/fonts/system";
import { renderPng } from "../src/render/png";
import { DocumentSession } from "../src/session";

const tmpDirs: string[] = [];
function makeTmpDir(): string {
  const d = mkdtempSync(join(tmpdir(), "vector-fx-test-"));
  tmpDirs.push(d);
  return d;
}

afterEach(() => {
  while (tmpDirs.length > 0) rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

async function makePngWithCircle(size = 80): Promise<Uint8Array> {
  const c = createCanvas(size, size);
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#e02020";
  ctx.beginPath();
  ctx.arc(size / 2, size / 2, size / 4, 0, Math.PI * 2);
  ctx.fill();
  return new Uint8Array(await c.encode("png"));
}

async function samplePixel(png: Uint8Array, x: number, y: number): Promise<[number, number, number, number]> {
  const img = await loadImage(Buffer.from(png));
  const c = createCanvas(img.width, img.height);
  const ctx = c.getContext("2d");
  ctx.drawImage(img, 0, 0);
  const d = ctx.getImageData(x, y, 1, 1).data;
  return [d[0]!, d[1]!, d[2]!, d[3]!];
}

describe("Server effects rendering (PNG, SVG, PDF)", () => {
  it("renders contour outline (gap fill + border color) around a transparent PNG silhouette", async () => {
    const circlePng = await makePngWithCircle(100);
    const doc = createDocument({ name: "Sticker", width: 40, height: 40 });
    doc.assets["img1"] = {
      id: "img1",
      kind: "image",
      mime: "image/png",
      path: "assets/img1.png",
      name: "circle.png",
      width: 100,
      height: 100,
    };
    const img = createImage("img1", {
      id: "n_img",
      width: 20,
      height: 20,
      transform: { x: 10, y: 10, rotation: 0, scaleX: 1, scaleY: 1 },
      effects: {
        outline: {
          enabled: true,
          distance: 3, // mm gap filled with green
          width: 3, // mm border in blue
          fill: rgb(0, 220, 0),
          color: rgb(0, 0, 230),
        },
      },
    });
    doc.layers[0]!.children = [img];
    const file: VctFile = { document: doc, assets: new Map([["img1", circlePng]]) };

    // 25.4 dpi => 1 px = 1 mm (40x40 px canvas). Circle center at (20,20), radius = 5 mm.
    // Distance from center:
    //  0..5 mm  -> red circle
    //  5..8 mm  -> green interior fill (distance=3)
    //  8..11 mm -> blue outer border (width=3)
    // >11 mm    -> transparent background
    const rendered = await renderPng(file, { dpi: 25.4 * 4, background: null });
    const s = 4; // 4 px per mm
    const center = await samplePixel(rendered.png, 20 * s, 20 * s);
    const inGap = await samplePixel(rendered.png, Math.round(26.5 * s), 20 * s);
    const inBorder = await samplePixel(rendered.png, Math.round(29.5 * s), 20 * s);
    const outside = await samplePixel(rendered.png, Math.round(35 * s), 20 * s);

    expect(center[0]).toBeGreaterThan(200);
    expect(center[3]).toBe(255);
    expect(inGap[1]).toBeGreaterThan(180);
    expect(inGap[3]).toBe(255);
    expect(inBorder[2]).toBeGreaterThan(180);
    expect(inBorder[3]).toBe(255);
    expect(outside[3]).toBe(0);
  });

  it("exports PDF and SVG cleanly for nodes with active effects", async () => {
    const dir = makeTmpDir();
    const doc = createDocument({ name: "ExportFx", width: 60, height: 60 });
    const rect = createRect({
      id: "r1",
      width: 20,
      height: 20,
      transform: { x: 20, y: 20, rotation: 0, scaleX: 1, scaleY: 1 },
      style: { fill: rgb(200, 30, 30), stroke: null },
      effects: {
        outline: { enabled: true, width: 2, color: rgb(0, 0, 0), distance: 1.5, fill: rgb(255, 255, 255) },
        dropShadow: { enabled: true, offsetX: 2, offsetY: 2, blur: 2, color: { space: "rgb", r: 0, g: 0, b: 0, a: 0.4 } },
      },
    });
    doc.layers[0]!.children = [rect];

    const session = new DocumentSession(
      { document: doc, assets: new Map() },
      { systemFonts: new SystemFonts([]), readFile: async (p) => new Uint8Array(readFileSync(p)) },
    );

    const pdfPath = join(dir, "out.pdf");
    const svgPath = join(dir, "out.svg");
    const pdfRes = await session.apply({ op: "export", path: join(dir, "doc.vct"), format: "pdf", outPath: pdfPath });
    const svgRes = await session.apply({ op: "export", path: join(dir, "doc.vct"), format: "svg", outPath: svgPath });

    expect(pdfRes.bytes).toBeGreaterThan(400);
    expect(svgRes.bytes).toBeGreaterThan(400);
    expect(readFileSync(svgPath, "utf8")).toContain("data:image/png;base64,");
  });
});

describe("replaceImageAsset session operation", () => {
  it("replaces an image with crop while preserving subject position and supporting undo/redo", async () => {
    const origPng = await makePngWithCircle(100);
    const croppedPng = await makePngWithCircle(50);

    const doc = createDocument({ name: "Bg", width: 100, height: 100 });
    doc.assets["orig"] = {
      id: "orig",
      kind: "image",
      mime: "image/png",
      path: "assets/orig.png",
      name: "photo.png",
      width: 100,
      height: 100,
    };
    const img = createImage("orig", {
      id: "img_node",
      width: 40,
      height: 40,
      transform: { x: 10, y: 20, rotation: 0, scaleX: 1, scaleY: 1 },
    });
    doc.layers[0]!.children = [img];

    const session = new DocumentSession(
      { document: doc, assets: new Map([["orig", origPng]]) },
      { systemFonts: new SystemFonts([]), readFile: async () => new Uint8Array() },
    );

    const res = await session.apply({
      op: "replaceImageAsset",
      path: "/tmp/doc.vct",
      nodeId: "img_node",
      imageData: Buffer.from(croppedPng).toString("base64"),
      sourceAction: "replace",
      crop: { x: 0.25, y: 0.25, width: 0.5, height: 0.5 },
      label: "Quitar fondo",
    });

    expect(res.assetId).toBeTruthy();
    const after = findNode(session.document, "img_node")!.node;
    expect(after.type).toBe("image");
    if (after.type === "image") {
      expect(after.asset).toBe(res.assetId);
      expect(after.width).toBeCloseTo(20, 6);
      expect(after.height).toBeCloseTo(20, 6);
      expect(after.transform.x).toBeCloseTo(20, 6); // 10 + 0.25 * 40
      expect(after.transform.y).toBeCloseTo(30, 6); // 20 + 0.25 * 40
    }

    // Undo restores original asset and geometry in one step
    await session.apply({ op: "undo", path: "/tmp/doc.vct" });
    const undone = findNode(session.document, "img_node")!.node;
    if (undone.type === "image") {
      expect(undone.asset).toBe("orig");
      expect(undone.width).toBe(40);
      expect(undone.transform.x).toBe(10);
    }
  });
});

describe("expandOutline session operation", () => {
  it("traces an image outline into an editable PathNode behind the image, clears outline effect, and supports undo", async () => {
    const circlePng = await makePngWithCircle(100);
    const doc = createDocument({ name: "Expand", width: 60, height: 60 });
    doc.assets["img1"] = {
      id: "img1",
      kind: "image",
      mime: "image/png",
      path: "assets/img1.png",
      name: "circle.png",
      width: 100,
      height: 100,
    };
    const img = createImage("img1", {
      id: "n_img",
      name: "Personaje",
      width: 20,
      height: 20,
      transform: { x: 20, y: 20, rotation: 0, scaleX: 1, scaleY: 1 },
      effects: {
        outline: {
          enabled: true,
          distance: 2,
          width: 1.5,
          color: rgb(230, 0, 126),
          fill: rgb(255, 255, 255),
        },
        blur: { enabled: true, radius: 1 },
      },
    });
    doc.layers[0]!.children = [img];

    const session = new DocumentSession(
      { document: doc, assets: new Map([["img1", circlePng]]) },
      { systemFonts: new SystemFonts([]), readFile: async () => new Uint8Array() },
    );

    const res = await session.apply({ op: "expandOutline", path: "/tmp/doc.vct", nodeId: "n_img" });
    expect(res.pathId).toBeTruthy();

    const layerKids = session.document.layers[0]!.children;
    expect(layerKids).toHaveLength(2);
    // New PathNode is inserted directly BEHIND the image (index 0)
    const pathNode = layerKids[0]!;
    expect(pathNode.id).toBe(res.pathId);
    expect(pathNode.type).toBe("path");
    if (pathNode.type === "path") {
      expect(pathNode.subpaths.length).toBeGreaterThanOrEqual(1);
      expect(pathNode.subpaths[0]!.closed).toBe(true);
      expect(pathNode.style.stroke?.width).toBeCloseTo(1.5, 4);
      expect(pathNode.style.fill).toEqual(rgb(255, 255, 255));
    }
    // Original image loses outline effect but keeps blur
    const imgAfter = layerKids[1]!;
    expect(imgAfter.id).toBe("n_img");
    expect(imgAfter.effects?.outline).toBeUndefined();
    expect(imgAfter.effects?.blur).toEqual({ enabled: true, radius: 1 });

    // Undo restores everything in one step
    await session.apply({ op: "undo", path: "/tmp/doc.vct" });
    expect(session.document.layers[0]!.children).toHaveLength(1);
    expect(findNode(session.document, "n_img")!.node.effects?.outline?.width).toBe(1.5);
  });
});
