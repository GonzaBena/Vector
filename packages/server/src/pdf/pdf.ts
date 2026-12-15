import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { PDFDocument, PDFName, PDFNumber, PDFPage } from "pdf-lib";
import { VectorError } from "../protocol";

const PT_TO_MM = 25.4 / 72;
const MAX_PX = 4096;

export type PdfInfo = { pageCount: number; pages: { width: number; height: number }[] };

/** Normalized /Rotate (0, 90, 180, 270). */
function rotationOf(page: PDFPage): number {
  const r = page.getRotation().angle;
  return ((Math.round(r / 90) * 90) % 360 + 360) % 360;
}

/**
 * Page sizes in mm. Uses the CropBox clipped to the MediaBox (per PDF spec) and scaled by
 * /UserUnit when present.
 */
export async function pdfInfo(bytes: Uint8Array): Promise<PdfInfo> {
  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(bytes, { ignoreEncryption: false, updateMetadata: false });
  } catch (e) {
    throw new VectorError("INVALID_PDF", e instanceof Error ? e.message : String(e));
  }
  const pages = doc.getPages().map((page) => {
    const media = page.getMediaBox();
    const crop = page.getCropBox();
    const x0 = Math.max(media.x, crop.x);
    const y0 = Math.max(media.y, crop.y);
    const x1 = Math.min(media.x + media.width, crop.x + crop.width);
    const y1 = Math.min(media.y + media.height, crop.y + crop.height);
    const rawUnit = page.node.lookup(PDFName.of("UserUnit"));
    const userUnit = rawUnit instanceof PDFNumber && rawUnit.asNumber() > 0 ? rawUnit.asNumber() : 1;
    const swap = rotationOf(page) % 180 !== 0;
    const w = Math.max(0, x1 - x0) * userUnit * PT_TO_MM;
    const h = Math.max(0, y1 - y0) * userUnit * PT_TO_MM;
    return swap ? { width: h, height: w } : { width: w, height: h };
  });
  return { pageCount: pages.length, pages };
}

let dataUrls: { standardFontDataUrl: string; wasmUrl: string } | undefined;
function pdfjsDataUrls() {
  if (!dataUrls) {
    const root = dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"));
    dataUrls = {
      standardFontDataUrl: pathToFileURL(join(root, "standard_fonts") + "/").href,
      wasmUrl: pathToFileURL(join(root, "wasm") + "/").href,
    };
  }
  return dataUrls;
}

/**
 * Rasterize a 1-based page at `dpi` (scale = dpi/72, pdfjs' default viewport rotation).
 * Returns an `@napi-rs/canvas` Canvas, which is accepted directly by `drawImage`.
 * Each side is capped at 4096 px by reducing the scale.
 */
export async function rasterizePdfPage(bytes: Uint8Array, page: number, dpi: number): Promise<unknown> {
  if (!Number.isFinite(dpi) || dpi <= 0) throw new VectorError("INVALID_DPI", String(dpi));
  const task = getDocument({
    data: new Uint8Array(bytes), // pdfjs takes ownership of the buffer: pass a copy
    verbosity: 0,
    ...pdfjsDataUrls(),
  });
  let doc: Awaited<typeof task.promise>;
  try {
    doc = await task.promise;
  } catch (e) {
    await task.destroy().catch(() => undefined);
    throw new VectorError("INVALID_PDF", e instanceof Error ? e.message : String(e));
  }
  try {
    if (!Number.isInteger(page) || page < 1 || page > doc.numPages) {
      throw new VectorError("PAGE_OUT_OF_RANGE", `${page} (1..${doc.numPages})`);
    }
    let pdfPage;
    try {
      pdfPage = await doc.getPage(page);
    } catch (e) {
      throw new VectorError("INVALID_PDF", e instanceof Error ? e.message : String(e));
    }
    let scale = dpi / 72;
    const base = pdfPage.getViewport({ scale: 1 });
    const largest = Math.max(base.width, base.height) * scale;
    if (largest > MAX_PX) scale = (scale * MAX_PX) / largest;
    const viewport = pdfPage.getViewport({ scale });
    const width = Math.min(MAX_PX, Math.max(1, Math.round(viewport.width)));
    const height = Math.min(MAX_PX, Math.max(1, Math.round(viewport.height)));
    const factory = doc.canvasFactory as {
      create(w: number, h: number): { canvas: unknown; context: unknown };
    };
    const { canvas, context } = factory.create(width, height);
    try {
      await pdfPage.render({
        canvasContext: context as never,
        viewport,
        background: "rgb(255,255,255)",
      } as never).promise;
    } catch (e) {
      throw new VectorError("INVALID_PDF", e instanceof Error ? e.message : String(e));
    }
    return canvas;
  } finally {
    await task.destroy();
  }
}
