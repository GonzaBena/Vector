import { describe, it, expect } from "vitest";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { PDFDocument, rgb as pdfRgb, degrees } from "pdf-lib";
import { createDocument, createReference, type VctFile } from "@vector/core";
import { pdfInfo, rasterizePdfPage } from "../src/pdf/pdf";
import { clearReferenceCache, renderPng } from "../src/render/png";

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

  it("clips CropBox to MediaBox and applies /UserUnit", async () => {
    const { PDFName, PDFNumber } = await import("pdf-lib");
    const pdf = await PDFDocument.create();
    const page = pdf.addPage([283.465, 283.465]); // 100x100 mm MediaBox
    page.setCropBox(-50, -50, 500, 500); // larger than MediaBox -> clipped to 100x100 mm
    page.node.set(PDFName.of("UserUnit"), PDFNumber.of(2)); // 2x -> 200x200 mm
    const info = await pdfInfo(await pdf.save());
    expect(info.pages[0]!.width).toBeCloseTo(200, 1);
    expect(info.pages[0]!.height).toBeCloseTo(200, 1);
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

  it("rotation agrees with pdfInfo and distinguishes 90 from 270", async () => {
    // Unrotated page 1 has a black rect near the top-left (x 100..200, y 142..242 px from top).
    // 90 clockwise puts it at the top-right; 270 at the bottom-left.
    const at = async (rot: number) => {
      const bytes = await makePdf({ rotate: rot });
      const info = await pdfInfo(bytes);
      const img = (await rasterizePdfPage(bytes, 1, 72)) as { width: number; height: number };
      expect(img.width / img.height).toBeCloseTo(info.pages[0]!.width / info.pages[0]!.height, 2);
      return pixels(img);
    };
    const r90 = await at(90); // 842x595; (x,y) -> (H-y, x) = (652,150)
    expect(r90.at(652, 150)).toEqual([0, 0, 0, 255]);
    expect(r90.at(190, 445)).toEqual([255, 255, 255, 255]);
    const r270 = await at(270); // (x,y) -> (y, W-x) = (190,445)
    expect(r270.at(190, 445)).toEqual([0, 0, 0, 255]);
    expect(r270.at(652, 150)).toEqual([255, 255, 255, 255]);
  });

  it("rejects bad dpi", async () => {
    await expect(rasterizePdfPage(await makePdf(), 1, 0)).rejects.toMatchObject({ code: "INVALID_DPI" });
    await expect(rasterizePdfPage(await makePdf(), 1, NaN)).rejects.toMatchObject({ code: "INVALID_DPI" });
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

describe("reference raster cache", () => {
  const refFile = (bytes: Uint8Array, page = 1): VctFile => {
    const document = createDocument({ name: "T", width: 210, height: 297 });
    document.assets = { pdf: { id: "pdf", kind: "pdf", mime: "application/pdf", path: "assets/t.pdf", name: "t" } } as never;
    document.layers[0]!.children = [createReference("pdf", { width: 210, height: 297, page })];
    return { document, assets: new Map([["pdf", bytes]]) };
  };
  const px = async (png: Uint8Array) => {
    const img = await loadImage(Buffer.from(png));
    const c = createCanvas(img.width, img.height);
    const ctx = c.getContext("2d");
    ctx.drawImage(img, 0, 0);
    return Array.from(ctx.getImageData(150, 190, 1, 1).data);
  };
  const blank = async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage([A4.w, A4.h]);
    return pdf.save();
  };

  it("same asset id with different bytes shows the new content", async () => {
    clearReferenceCache();
    const a = await renderPng(refFile(await makePdf()), { dpi: 72, includeReferences: true });
    expect((await px(a.png))[0]).toBeLessThan(40);
    const b = await renderPng(refFile(await blank()), { dpi: 72, includeReferences: true });
    expect(await px(b.png)).toEqual([255, 255, 255, 255]);
  });

  it("concurrent renders rasterize once", async () => {
    let calls = 0;
    clearReferenceCache({
      rasterizer: async (bytes, page, dpi) => {
        calls++;
        return rasterizePdfPage(bytes, page, dpi);
      },
    });
    const f = refFile(await makePdf());
    await Promise.all([
      renderPng(f, { dpi: 72, includeReferences: true }),
      renderPng(f, { dpi: 72, includeReferences: true }),
    ]);
    expect(calls).toBe(1);
    await renderPng(f, { dpi: 72, includeReferences: true });
    expect(calls).toBe(1);
    clearReferenceCache();
  });

  it("failed rasterization is not cached", async () => {
    let calls = 0;
    clearReferenceCache({
      rasterizer: async () => {
        calls++;
        throw new Error("boom");
      },
    });
    const f = refFile(await makePdf());
    await expect(renderPng(f, { dpi: 72, includeReferences: true })).rejects.toThrow("boom");
    await expect(renderPng(f, { dpi: 72, includeReferences: true })).rejects.toThrow("boom");
    expect(calls).toBe(2);
    clearReferenceCache();
  });

  it("evicts oldest-first over budget and skips oversized entries", async () => {
    const calls: number[] = [];
    // 595x842 px at 72 dpi = ~2.0 MB; budget fits two entries, not three.
    clearReferenceCache({
      budgetBytes: 5_000_000,
      rasterizer: async (bytes, page, dpi) => {
        calls.push(page);
        return rasterizePdfPage(bytes, page, dpi);
      },
    });
    const bytes = await makePdf({ pages: 3 });
    const go = (page: number) => renderPng(refFile(bytes, page), { dpi: 72, includeReferences: true });
    await go(1);
    await go(2);
    await go(1); // hit, refreshes page 1
    expect(calls).toEqual([1, 2]);
    await go(3); // evicts page 2 (oldest)
    await go(1); // still cached
    expect(calls).toEqual([1, 2, 3]);
    await go(2); // evicted: re-rasterized
    expect(calls).toEqual([1, 2, 3, 2]);

    clearReferenceCache({ budgetBytes: 1000, rasterizer: async (b, p, d) => { calls.push(100 + p); return rasterizePdfPage(b, p, d); } });
    await go(1);
    await go(1);
    expect(calls.filter((c) => c === 101)).toHaveLength(2); // too big to cache
    clearReferenceCache();
  });

  it("reference with page 2 shows page 2's content", async () => {
    clearReferenceCache();
    const pdf = await PDFDocument.create();
    pdf.addPage([A4.w, A4.h]);
    const p2 = pdf.addPage([A4.w, A4.h]);
    p2.drawRectangle({ x: 100, y: 600, width: 100, height: 100, color: pdfRgb(0, 0, 0) });
    const bytes = await pdf.save();
    const one = await renderPng(refFile(bytes, 1), { dpi: 72, includeReferences: true });
    const two = await renderPng(refFile(bytes, 2), { dpi: 72, includeReferences: true });
    expect(await px(one.png)).toEqual([255, 255, 255, 255]);
    expect((await px(two.png))[0]).toBeLessThan(40);
  });
});
