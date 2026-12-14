import { describe, it, expect } from "vitest";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { PDFDocument, rgb as pdfRgb, degrees } from "pdf-lib";
import { createDocument, createReference, type VctFile } from "@vector/core";
import { pdfInfo, rasterizePdfPage } from "../src/pdf/pdf";
import { renderPng } from "../src/render/png";

const A4 = { w: 595.28, h: 841.89 };

/** A4 page(s); page 1 has a black 100x100 pt rect with its lower-left at (100, 600) pt. */
async function makePdf(opts: { pages?: number; rotate?: number; landscape?: boolean } = {}): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  for (let i = 0; i < (opts.pages ?? 1); i++) {
    const page = pdf.addPage(opts.landscape ? [A4.h, A4.w] : [A4.w, A4.h]);
    if (opts.rotate !== undefined) page.setRotation(degrees(opts.rotate));
    if (i === 0) page.drawRectangle({ x: 100, y: 600, width: 100, height: 100, color: pdfRgb(0, 0, 0) });
  }
  return pdf.save();
}

async function pixels(img: unknown) {
  const i = img as { width: number; height: number };
  const c = createCanvas(i.width, i.height);
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, i.width, i.height);
  ctx.drawImage(img as Parameters<typeof ctx.drawImage>[0], 0, 0);
  return { width: i.width, height: i.height, at: (x: number, y: number) => Array.from(ctx.getImageData(x, y, 1, 1).data) };
}

describe("pdfInfo", () => {
  it("A4 is 210x297 mm", async () => {
    const info = await pdfInfo(await makePdf());
    expect(info.pageCount).toBe(1);
    expect(info.pages[0]!.width).toBeCloseTo(210, 1);
    expect(info.pages[0]!.height).toBeCloseTo(297, 1);
  });

  it.each([90, 270, -90, 450])("portrait with /Rotate %s is 297x210 mm", async (rot) => {
    const info = await pdfInfo(await makePdf({ rotate: rot }));
    expect(info.pages[0]!.width).toBeCloseTo(297, 1);
    expect(info.pages[0]!.height).toBeCloseTo(210, 1);
  });

  it("rotated landscape page swaps to 297x210", async () => {
    const info = await pdfInfo(await makePdf({ landscape: true, rotate: 90 }));
    expect(info.pages[0]!.width).toBeCloseTo(210, 1);
    const info2 = await pdfInfo(await makePdf({ rotate: 90 }));
    expect(info2.pages[0]!.width).toBeCloseTo(297, 1);
    expect(info2.pages[0]!.height).toBeCloseTo(210, 1);
  });

  it("3 pages", async () => {
    expect((await pdfInfo(await makePdf({ pages: 3 }))).pageCount).toBe(3);
  });

  it("uses the CropBox when present", async () => {
    const pdf = await PDFDocument.create();
    const page = pdf.addPage([A4.w, A4.h]);
    page.setCropBox(0, 0, 283.465, 283.465); // 100 mm
    const info = await pdfInfo(await pdf.save());
    expect(info.pages[0]!.width).toBeCloseTo(100, 1);
    expect(info.pages[0]!.height).toBeCloseTo(100, 1);
  });

  it("garbage is INVALID_PDF", async () => {
    await expect(pdfInfo(new Uint8Array([1, 2, 3, 4]))).rejects.toMatchObject({ code: "INVALID_PDF" });
  });

  it("encrypted is INVALID_PDF", async () => {
    const enc = new TextEncoder().encode(
      "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n" +
        "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 10 10]>>endobj\n4 0 obj<</Filter/Standard/V 1/R 2/O(aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa)/U(bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb)/P -4>>endobj\n" +
        "trailer<</Root 1 0 R/Size 5/Encrypt 4 0 R/ID[<00><00>]>>\n%%EOF",
    );
    await expect(pdfInfo(enc)).rejects.toMatchObject({ code: "INVALID_PDF" });
  });
});

describe("rasterizePdfPage", () => {
  it("draws the black rect where expected (72 dpi = 1 px per pt)", async () => {
    const img = await rasterizePdfPage(await makePdf(), 1, 72);
    const p = await pixels(img);
    expect(p.width).toBeCloseTo(595, 0);
    expect(p.height).toBeCloseTo(842, 0);
    // rect y 600..700 pt from bottom => 142..242 px from top
    expect(p.at(150, 190)).toEqual([0, 0, 0, 255]);
    expect(p.at(50, 50)).toEqual([255, 255, 255, 255]);
    expect(p.at(150, 300)).toEqual([255, 255, 255, 255]);
  });

  it("scales with dpi", async () => {
    const p = await pixels(await rasterizePdfPage(await makePdf(), 1, 144));
    expect(p.width).toBeCloseTo(1191, 0);
    expect(p.at(300, 380)).toEqual([0, 0, 0, 255]);
  });

  it("caps at 4096 px per side", async () => {
    const img = (await rasterizePdfPage(await makePdf(), 1, 1000)) as { width: number; height: number };
    expect(Math.max(img.width, img.height)).toBeLessThanOrEqual(4096);
    expect(Math.max(img.width, img.height)).toBeGreaterThan(4000);
  });

  it("rotation agrees with pdfInfo", async () => {
    const bytes = await makePdf({ rotate: 90 });
    const info = await pdfInfo(bytes);
    const img = (await rasterizePdfPage(bytes, 1, 72)) as { width: number; height: number };
    expect(img.width / img.height).toBeCloseTo(info.pages[0]!.width / info.pages[0]!.height, 2);
  });

  it("page out of range", async () => {
    const bytes = await makePdf({ pages: 3 });
    await expect(rasterizePdfPage(bytes, 4, 72)).rejects.toMatchObject({ code: "PAGE_OUT_OF_RANGE" });
    await expect(rasterizePdfPage(bytes, 0, 72)).rejects.toMatchObject({ code: "PAGE_OUT_OF_RANGE" });
  });

  it("garbage is INVALID_PDF", async () => {
    await expect(rasterizePdfPage(new Uint8Array([1, 2, 3]), 1, 72)).rejects.toMatchObject({ code: "INVALID_PDF" });
  });

  it("does not detach the caller's buffer", async () => {
    const bytes = await makePdf();
    const n = bytes.byteLength;
    await rasterizePdfPage(bytes, 1, 36);
    expect(bytes.byteLength).toBe(n);
  });
});

describe("renderPng with references", () => {
  async function fileWithRef(withBytes = true, visible = true): Promise<VctFile> {
    const document = createDocument({ name: "T", width: 210, height: 297 });
    document.assets = { pdf: { id: "pdf", kind: "pdf", mime: "application/pdf", path: "assets/t.pdf", name: "t" } } as never;
    document.layers[0]!.children = [createReference("pdf", { width: 210, height: 297, visible })];
    const assets = new Map<string, Uint8Array>();
    if (withBytes) assets.set("pdf", await makePdf());
    return { document, assets };
  }
  // rect at x 100..200 pt = 35.3..70.5 mm; y 600..700 pt from bottom = 50..85 mm from top; at 72 dpi px = pt
  const dark = async (png: Uint8Array) => {
    const img = await loadImage(Buffer.from(png));
    const c = createCanvas(img.width, img.height);
    const ctx = c.getContext("2d");
    ctx.drawImage(img, 0, 0);
    return Array.from(ctx.getImageData(150, 190, 1, 1).data);
  };

  it("includeReferences true shows the PDF", async () => {
    const r = await renderPng(await fileWithRef(), { dpi: 72, includeReferences: true });
    expect((await dark(r.png))[0]).toBeLessThan(40);
  });

  it("includeReferences false is white", async () => {
    const r = await renderPng(await fileWithRef(), { dpi: 72, includeReferences: false });
    expect(await dark(r.png)).toEqual([255, 255, 255, 255]);
  });

  it("missing asset bytes: placeholder, no throw", async () => {
    const r = await renderPng(await fileWithRef(false), { dpi: 72, includeReferences: true });
    expect(await dark(r.png)).toEqual([255, 255, 255, 255]);
  });

  it("hidden reference is not rasterized", async () => {
    const r = await renderPng(await fileWithRef(true, false), { dpi: 72, includeReferences: true });
    expect(await dark(r.png)).toEqual([255, 255, 255, 255]);
  });

  it("caller references win", async () => {
    const c = createCanvas(10, 10);
    const cx = c.getContext("2d");
    cx.fillStyle = "#f00";
    cx.fillRect(0, 0, 10, 10);
    const r = await renderPng(await fileWithRef(), {
      dpi: 72,
      includeReferences: true,
      references: new Map([["pdf#1", c]]),
    });
    expect(await dark(r.png)).toEqual([255, 0, 0, 255]);
  });
});
