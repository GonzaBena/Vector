import { describe, it, expect } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFStream, PDFString } from "pdf-lib";
import { cmyk, createDocument, createImage, createRect, rgb, type VctFile } from "@vector/core";
import { SystemFonts } from "../src/fonts/system";
import { loadIccProfile, type PdfColorProfileId } from "../src/pdf/icc";
import { rasterizePdfPage } from "../src/pdf/pdf";
import { parseOperation } from "../src/protocol";
import { DocumentSession } from "../src/session";

const RED_PNG = new Uint8Array(
  readFileSync(fileURLToPath(new URL("../../core/test/fixtures/images/red-4x2.png", import.meta.url))),
);

describe("bundled ICC profiles", () => {
  it.each<[PdfColorProfileId, string, string, 3 | 4]>([
    ["swop-v2", "prtr", "CMYK", 4],
    ["us-swop-v2", "prtr", "CMYK", 4],
    ["fogra39", "prtr", "CMYK", 4],
    ["srgb", "mntr", "RGB ", 3],
  ])("loads %s with valid ICC header", (id, expectedClass, expectedSpace, expectedComponents) => {
    const p = loadIccProfile(id);
    expect(p.components).toBe(expectedComponents);
    expect(p.bytes.byteLength).toBeGreaterThan(128);
    const buf = Buffer.from(p.bytes);
    expect(buf.subarray(36, 40).toString("ascii")).toBe("acsp");
    expect(buf.subarray(12, 16).toString("ascii")).toBe(expectedClass);
    expect(buf.subarray(16, 20).toString("ascii")).toBe(expectedSpace);
    expect(buf[8]).toBeLessThanOrEqual(4);
  });
});

describe("DocumentSession PDF/X-4:2008 export", () => {
  it("exports PDF/X-4:2008 with SWOP v2 OutputIntent by default, supports FOGRA39/standard, and rasterizes cleanly", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vector-pdfx4-"));
    try {
      const doc = createDocument({ name: "Caja Test", width: 100, height: 80, colorMode: "cmyk" });
      doc.assets = {
        img: { id: "img", kind: "image", mime: "image/png", path: "assets/red.png", name: "red.png", width: 4, height: 2 },
      };
      doc.layers[0]!.children = [
        createRect({ width: 40, height: 30, opacity: 0.75, style: { fill: cmyk(0, 80, 90, 0), stroke: null } }),
        createRect({ width: 30, height: 20, style: { fill: rgb(40, 120, 220), stroke: null } }),
        createImage("img", { width: 20, height: 10 }),
      ];
      const file: VctFile = { document: doc, assets: new Map([["img", RED_PNG]]) };
      const s = new DocumentSession(file, {
        systemFonts: new SystemFonts([]),
        readFile: async (p) => new Uint8Array(readFileSync(p)),
      });
      const docPath = join(dir, "caja.vct");

      // Default PDF export -> PDF/X-4:2008 with SWOP v2 and images converted to DeviceCMYK
      const outPath = join(dir, "caja.pdf");
      const defaultOp = parseOperation({ op: "export", path: docPath, format: "pdf", outPath });
      if (defaultOp.op !== "export") throw new Error("unexpected op");
      await s.apply(defaultOp);

      const bytes = new Uint8Array(readFileSync(outPath));
      expect(Buffer.from(bytes.subarray(0, 8)).toString("ascii")).toBe("%PDF-1.6");

      const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
      const ois = pdf.catalog.lookup(PDFName.of("OutputIntents"), PDFArray);
      const oi = ois.lookup(0, PDFDict);
      expect(oi.get(PDFName.of("S"))).toBe(PDFName.of("GTS_PDFX"));
      expect((oi.get(PDFName.of("OutputConditionIdentifier")) as PDFString).decodeText()).toBe("CGATS TR003");
      expect((oi.get(PDFName.of("Info")) as PDFString).decodeText()).toBe("SWOP2006_Coated3v2");

      // Default CMYK export pre-converts RGB raster images to DeviceCMYK
      const xobjs = pdf.getPage(0).node.Resources()!.lookup(PDFName.of("XObject"), PDFDict);
      const imgStreams: PDFStream[] = [];
      for (const k of xobjs.keys()) {
        const st = xobjs.lookup(k, PDFStream);
        if (st.dict.get(PDFName.of("Subtype")) === PDFName.of("Image")) imgStreams.push(st);
      }
      expect(imgStreams.length).toBeGreaterThan(0);
      for (const st of imgStreams) {
        expect(st.dict.get(PDFName.of("ColorSpace"))).toBe(PDFName.of("DeviceCMYK"));
      }

      // Opt-out convertImagesToCmyk: false keeps ICCBased sRGB images
      const keepRgbPath = join(dir, "caja-keep-rgb.pdf");
      const keepRgbOp = parseOperation({
        op: "export",
        path: docPath,
        format: "pdf",
        outPath: keepRgbPath,
        convertImagesToCmyk: false,
      });
      if (keepRgbOp.op !== "export") throw new Error("unexpected op");
      await s.apply(keepRgbOp);
      const keepRgbPdf = await PDFDocument.load(readFileSync(keepRgbPath), { updateMetadata: false });
      const keepXobjs = keepRgbPdf.getPage(0).node.Resources()!.lookup(PDFName.of("XObject"), PDFDict);
      let checkedKeep = 0;
      for (const k of keepXobjs.keys()) {
        const st = keepXobjs.lookup(k, PDFStream);
        if (st.dict.get(PDFName.of("Subtype")) === PDFName.of("Image")) {
          checkedKeep++;
          const cs = st.dict.lookup(PDFName.of("ColorSpace"));
          expect(cs).toBeInstanceOf(PDFArray);
          expect((cs as PDFArray).get(0)).toBe(PDFName.of("ICCBased"));
        }
      }
      expect(checkedKeep).toBeGreaterThan(0);

      // U.S. Web Coated (SWOP) v2 profile option
      const usSwopPath = join(dir, "caja-us-swop.pdf");
      const usSwopOp = parseOperation({
        op: "export",
        path: docPath,
        format: "pdf",
        outPath: usSwopPath,
        colorProfile: "us-swop-v2",
      });
      if (usSwopOp.op !== "export") throw new Error("unexpected op");
      await s.apply(usSwopOp);
      const usSwopPdf = await PDFDocument.load(readFileSync(usSwopPath), { updateMetadata: false });
      const usSwopOi = usSwopPdf.catalog.lookup(PDFName.of("OutputIntents"), PDFArray).lookup(0, PDFDict);
      expect((usSwopOi.get(PDFName.of("OutputConditionIdentifier")) as PDFString).decodeText()).toBe("CGATS TR001");
      expect((usSwopOi.get(PDFName.of("Info")) as PDFString).decodeText()).toBe("U.S. Web Coated (SWOP) v2");

      const meta = pdf.catalog.lookup(PDFName.of("Metadata"), PDFStream);
      expect(meta).toBeInstanceOf(PDFRawStream);
      expect(Buffer.from((meta as PDFRawStream).contents).toString("utf8")).toContain(
        "<pdfxid:GTS_PDFXVersion>PDF/X-4</pdfxid:GTS_PDFXVersion>",
      );

      // Verify pdfjs-dist renders the PDF/X-4 page without errors
      const canvas = (await rasterizePdfPage(bytes, 1, 72)) as { width: number; height: number };
      expect(canvas.width).toBeGreaterThan(200);
      expect(canvas.height).toBeGreaterThan(200);

      // FOGRA39 option
      const fograPath = join(dir, "caja-fogra.pdf");
      const fograOp = parseOperation({ op: "export", path: docPath, format: "pdf", outPath: fograPath, colorProfile: "fogra39" });
      if (fograOp.op !== "export") throw new Error("unexpected op");
      await s.apply(fograOp);
      const fograPdf = await PDFDocument.load(readFileSync(fograPath), { updateMetadata: false });
      const fograOi = fograPdf.catalog.lookup(PDFName.of("OutputIntents"), PDFArray).lookup(0, PDFDict);
      expect((fograOi.get(PDFName.of("OutputConditionIdentifier")) as PDFString).decodeText()).toBe("FOGRA39");

      // sRGB option
      const srgbPath = join(dir, "caja-srgb.pdf");
      const srgbOp = parseOperation({ op: "export", path: docPath, format: "pdf", outPath: srgbPath, colorProfile: "srgb" });
      if (srgbOp.op !== "export") throw new Error("unexpected op");
      await s.apply(srgbOp);
      const srgbPdf = await PDFDocument.load(readFileSync(srgbPath), { updateMetadata: false });
      const srgbOi = srgbPdf.catalog.lookup(PDFName.of("OutputIntents"), PDFArray).lookup(0, PDFDict);
      expect((srgbOi.get(PDFName.of("OutputConditionIdentifier")) as PDFString).decodeText()).toBe("sRGB");

      // Standard PDF 1.7 fallback option
      const stdPath = join(dir, "caja-std.pdf");
      const stdOp = parseOperation({ op: "export", path: docPath, format: "pdf", outPath: stdPath, pdfStandard: "standard" });
      if (stdOp.op !== "export") throw new Error("unexpected op");
      await s.apply(stdOp);
      const stdBytes = new Uint8Array(readFileSync(stdPath));
      expect(Buffer.from(stdBytes.subarray(0, 8)).toString("ascii")).toBe("%PDF-1.7");
      const stdPdf = await PDFDocument.load(stdBytes, { updateMetadata: false });
      expect(stdPdf.catalog.get(PDFName.of("OutputIntents"))).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
