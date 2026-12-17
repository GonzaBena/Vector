import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFStream,
  PDFString,
} from "pdf-lib";
import { cmyk, rgb } from "../src/color";
import {
  createDocument,
  createGroup,
  createImage,
  createRect,
  createReference,
} from "../src/model/factory";
import type { SceneNode, VectorDocument } from "../src/model/types";
import { ExportError, exportPdf, type PdfIccProfile } from "../src/index";
import { pageContent } from "./helpers/pdf-content";

const readFixture = (p: string) =>
  new Uint8Array(readFileSync(fileURLToPath(new URL(`./fixtures/${p}`, import.meta.url))));

const png = readFixture("images/red-4x2.png");

/** Minimal valid-header synthetic ICC payloads for fast unit tests (real ICC profiles are verified in server tests). */
function fakeIcc(space: "CMYK" | "RGB "): Uint8Array {
  const b = new Uint8Array(132);
  b[3] = 132; // profile size
  b[8] = 2; // ICC v2.1
  b[9] = 0x10;
  const enc = new TextEncoder();
  b.set(enc.encode(space === "CMYK" ? "prtr" : "mntr"), 12);
  b.set(enc.encode(space), 16);
  b.set(enc.encode(space === "CMYK" ? "Lab " : "XYZ "), 20);
  b.set(enc.encode("acsp"), 36);
  return b;
}

const SWOP_PROFILE: PdfIccProfile = {
  bytes: fakeIcc("CMYK"),
  components: 4,
  space: "cmyk",
  outputConditionIdentifier: "CGATS TR003",
  info: "SWOP2006_Coated3v2",
  registryName: "http://www.color.org",
};

const SRGB_PROFILE: PdfIccProfile = {
  bytes: fakeIcc("RGB "),
  components: 3,
  space: "rgb",
  outputConditionIdentifier: "sRGB",
  info: "sRGB IEC61966-2.1",
  registryName: "http://www.color.org",
};

const FIXED_DATE = new Date("2026-12-17T16:45:30.987Z");

function docWith(children: SceneNode[], name = "Caja <Test> & \"1\""): VectorDocument {
  const d = createDocument({ name, colorMode: "cmyk", width: 210, height: 297 });
  d.layers[0]!.children = children;
  d.assets = {
    img: { id: "img", kind: "image", mime: "image/png", path: "assets/img.png", name: "img", width: 4, height: 2 },
    ref: { id: "ref", kind: "pdf", mime: "application/pdf", path: "assets/ref.pdf", name: "ref" },
  };
  return d;
}

const assets = () =>
  new Map([
    ["img", png],
    ["ref", new Uint8Array([1, 2, 3])],
  ]);

describe("exportPdf (PDF/X-4:2008)", () => {
  it("writes %PDF-1.6 header, trailer /ID, TrimBox, Page /Group, OutputIntents and uncompressed XMP", async () => {
    const rect = createRect({ width: 50, height: 30, style: { fill: cmyk(10, 20, 30, 0), stroke: null } });
    const bytes = await exportPdf(docWith([rect]), {
      assets: assets(),
      pdf: { standard: "pdf-x4", outputIntent: SWOP_PROFILE, srgbProfile: SRGB_PROFILE, date: FIXED_DATE },
    });

    // 1. Header is %PDF-1.6
    expect(new TextDecoder("ascii").decode(bytes.slice(0, 8))).toBe("%PDF-1.6");

    const pdf = await PDFDocument.load(bytes, { updateMetadata: false });

    // 2. Trailer /ID present with two 16-byte hex strings
    const id = pdf.context.trailerInfo.ID;
    expect(id).toBeInstanceOf(PDFArray);
    const idArr = id as PDFArray;
    expect(idArr.size()).toBe(2);
    expect(idArr.get(0)).toBeInstanceOf(PDFHexString);
    expect((idArr.get(0) as PDFHexString).asString()).toMatch(/^[0-9A-F]{32}$/);

    // 3. Page boxes: MediaBox === TrimBox, no ArtBox
    const p = pdf.getPage(0);
    const media = p.getMediaBox();
    const trim = p.getTrimBox();
    expect(trim.x).toBe(media.x);
    expect(trim.y).toBe(media.y);
    expect(trim.width).toBeCloseTo(media.width, 4);
    expect(trim.height).toBeCloseTo(media.height, 4);
    expect(p.node.get(PDFName.of("ArtBox"))).toBeUndefined();

    // 4. Page /Group transparency blending space matches OutputIntent
    const group = p.node.lookup(PDFName.of("Group"), PDFDict);
    expect(group.get(PDFName.of("S"))).toBe(PDFName.of("Transparency"));
    expect(group.get(PDFName.of("CS"))).toBe(PDFName.of("DeviceCMYK"));

    // 5. OutputIntents with /S /GTS_PDFX and embedded ICC stream (/N 4)
    const ois = pdf.catalog.lookup(PDFName.of("OutputIntents"), PDFArray);
    expect(ois.size()).toBe(1);
    const oi = ois.lookup(0, PDFDict);
    expect(oi.get(PDFName.of("Type"))).toBe(PDFName.of("OutputIntent"));
    expect(oi.get(PDFName.of("S"))).toBe(PDFName.of("GTS_PDFX"));
    expect((oi.get(PDFName.of("OutputConditionIdentifier")) as PDFString).decodeText()).toBe("CGATS TR003");
    expect((oi.get(PDFName.of("RegistryName")) as PDFString).decodeText()).toBe("http://www.color.org");
    expect((oi.get(PDFName.of("Info")) as PDFString).decodeText()).toBe("SWOP2006_Coated3v2");
    const icc = oi.lookup(PDFName.of("DestOutputProfile"), PDFStream);
    expect(icc.dict.lookup(PDFName.of("N"), PDFNumber).asNumber()).toBe(4);
    expect(icc.dict.get(PDFName.of("Alternate"))).toBe(PDFName.of("DeviceCMYK"));

    // 6. Info dict has /Trapped /False and matching dates
    const info = pdf.context.lookup(pdf.context.trailerInfo.Info, PDFDict);
    expect(info.get(PDFName.of("Trapped"))).toBe(PDFName.of("False"));
    expect(pdf.getCreationDate()?.toISOString()).toBe("2026-12-17T16:45:30.000Z");
    expect(pdf.getModificationDate()?.toISOString()).toBe("2026-12-17T16:45:30.000Z");

    // 7. Uncompressed XMP metadata stream synchronized with Info dict
    const meta = pdf.catalog.lookup(PDFName.of("Metadata"), PDFStream);
    expect(meta).toBeInstanceOf(PDFRawStream);
    expect(meta.dict.get(PDFName.of("Type"))).toBe(PDFName.of("Metadata"));
    expect(meta.dict.get(PDFName.of("Subtype"))).toBe(PDFName.of("XML"));
    expect(meta.dict.get(PDFName.of("Filter"))).toBeUndefined();
    const xml = new TextDecoder().decode((meta as PDFRawStream).contents);
    expect(xml).toContain("<pdfxid:GTS_PDFXVersion>PDF/X-4</pdfxid:GTS_PDFXVersion>");
    expect(xml).toContain("<pdf:Trapped>False</pdf:Trapped>");
    expect(xml).toContain("<pdf:Producer>Vector</pdf:Producer>");
    expect(xml).toContain("<xmp:CreatorTool>Vector</xmp:CreatorTool>");
    expect(xml).toContain("<xmp:CreateDate>2026-12-17T16:45:30Z</xmp:CreateDate>");
    expect(xml).toContain("<xmp:ModifyDate>2026-12-17T16:45:30Z</xmp:ModifyDate>");
    expect(xml).toContain("Caja &lt;Test&gt; &amp; &quot;1&quot;");
  });

  it("tags RGB vectors with ICCBased /CSsRGB instead of DeviceRGB under CMYK OutputIntent", async () => {
    const rgbRect = createRect({
      width: 40,
      height: 20,
      style: { fill: rgb(255, 0, 128), stroke: { color: rgb(0, 128, 255), width: 1, cap: "butt", join: "miter", dash: [] } },
    });
    const cmykRect = createRect({
      width: 20,
      height: 20,
      style: { fill: cmyk(0, 100, 100, 0), stroke: null },
    });
    const bytes = await exportPdf(docWith([rgbRect, cmykRect]), {
      assets: assets(),
      pdf: { standard: "pdf-x4", outputIntent: SWOP_PROFILE, srgbProfile: SRGB_PROFILE, date: FIXED_DATE },
    });

    const content = await pageContent(bytes);
    // No bare DeviceRGB operators (`rg` / `RG`) allowed in CMYK PDF/X-4!
    expect(content).not.toMatch(/\brg\b/);
    expect(content).not.toMatch(/\bRG\b/);
    // RGB uses /CSsRGB + scn/SCN; CMYK still uses DeviceCMYK (`k`)
    expect(content).toContain("/CSsRGB cs");
    expect(content).toContain("scn");
    expect(content).toContain("/CSsRGB CS");
    expect(content).toContain("SCN");
    expect(content).toMatch(/0 1 1 0 k/);

    // Verify /CSsRGB is declared as [/ICCBased <stream>] in page Resources
    const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
    const csDict = pdf.getPage(0).node.Resources()?.lookupMaybe(PDFName.of("ColorSpace"), PDFDict);
    expect(csDict).toBeDefined();
    const srgbArr = csDict!.lookup(PDFName.of("CSsRGB"), PDFArray);
    expect(srgbArr.get(0)).toBe(PDFName.of("ICCBased"));
    const icc = srgbArr.lookup(1, PDFStream);
    expect(icc.dict.lookup(PDFName.of("N"), PDFNumber).asNumber()).toBe(3);
  });

  it("tags embedded PNG images and effect rasters with ICCBased sRGB under CMYK OutputIntent", async () => {
    const imgNode = createImage("img", { width: 30, height: 15 });
    const fxRect = createRect({
      width: 20,
      height: 20,
      style: { fill: cmyk(100, 0, 0, 0), stroke: null },
      effects: { blur: { enabled: true, radius: 2 } },
    });
    const bytes = await exportPdf(docWith([imgNode, fxRect]), {
      assets: assets(),
      effectRasters: new Map([[fxRect.id, { png, bounds: { x: 0, y: 0, width: 24, height: 24 } }]]),
      pdf: { standard: "pdf-x4", outputIntent: SWOP_PROFILE, srgbProfile: SRGB_PROFILE, date: FIXED_DATE },
    });

    const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
    const xobjs = pdf.getPage(0).node.Resources()?.lookupMaybe(PDFName.of("XObject"), PDFDict);
    expect(xobjs).toBeDefined();
    let checked = 0;
    for (const k of xobjs!.keys()) {
      const stream = xobjs!.lookup(k, PDFStream);
      if (stream.dict.get(PDFName.of("Subtype")) === PDFName.of("Image")) {
        checked++;
        const cs = stream.dict.lookup(PDFName.of("ColorSpace"));
        expect(cs).not.toBe(PDFName.of("DeviceRGB"));
        expect(cs).toBeInstanceOf(PDFArray);
        expect((cs as PDFArray).get(0)).toBe(PDFName.of("ICCBased"));
      }
    }
    expect(checked).toBe(2);
  });

  it("shares /CSsRGB with isolated transparency Form XObjects and preserves live transparency", async () => {
    const child = createRect({ width: 30, height: 30, style: { fill: rgb(200, 50, 50), stroke: null } });
    const child2 = createRect({ width: 20, height: 20, style: { fill: rgb(50, 200, 50), stroke: null } });
    const group = createGroup([child, child2], { opacity: 0.5 });
    const bytes = await exportPdf(docWith([group]), {
      assets: assets(),
      pdf: { standard: "pdf-x4", outputIntent: SWOP_PROFILE, srgbProfile: SRGB_PROFILE, date: FIXED_DATE },
    });

    const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
    const pageRes = pdf.getPage(0).node.Resources()!;
    const xobjs = pageRes.lookup(PDFName.of("XObject"), PDFDict);
    const fmKey = xobjs.keys().find((k) => k.asString().startsWith("/Fm"))!;
    const fm = xobjs.lookup(fmKey, PDFStream);
    // Form XObject has isolated Transparency group and shares page Resources (which includes /CSsRGB)
    const fmGroup = fm.dict.lookup(PDFName.of("Group"), PDFDict);
    expect(fmGroup.get(PDFName.of("S"))).toBe(PDFName.of("Transparency"));
    const fmRes = fm.dict.lookup(PDFName.of("Resources"), PDFDict);
    expect(fmRes.lookupMaybe(PDFName.of("ColorSpace"), PDFDict)?.get(PDFName.of("CSsRGB"))).toBeDefined();
  });

  it("keeps reference placeholders compliant under CMYK PDF/X-4 when includeReferences is true", async () => {
    const ref = createReference("ref", { page: 1, width: 50, height: 50 });
    const bytes = await exportPdf(docWith([ref]), {
      assets: assets(),
      includeReferences: true,
      pdf: { standard: "pdf-x4", outputIntent: SWOP_PROFILE, srgbProfile: SRGB_PROFILE, date: FIXED_DATE },
    });
    const content = await pageContent(bytes);
    expect(content).not.toMatch(/\bRG\b/);
    expect(content).toContain("/CSsRGB CS");
  });

  it("supports RGB OutputIntent (sRGB) and tags CMYK vectors with ICCBased /CScmyk", async () => {
    const cmykRect = createRect({ width: 20, height: 20, style: { fill: cmyk(50, 0, 50, 0), stroke: null } });
    const imgNode = createImage("img", { width: 20, height: 10 });
    const bytes = await exportPdf(docWith([cmykRect, imgNode]), {
      assets: assets(),
      pdf: { standard: "pdf-x4", outputIntent: SRGB_PROFILE, cmykProfile: SWOP_PROFILE, date: FIXED_DATE },
    });

    const content = await pageContent(bytes);
    expect(content).not.toMatch(/\bk\b/);
    expect(content).toContain("/CScmyk cs");

    const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
    const group = pdf.getPage(0).node.lookup(PDFName.of("Group"), PDFDict);
    expect(group.get(PDFName.of("CS"))).toBe(PDFName.of("DeviceRGB"));
  });

  it("throws INVALID_PDF_OPTIONS when pdf-x4 is requested without outputIntent or missing srgbProfile for RGB image", async () => {
    await expect(
      exportPdf(docWith([]), { assets: assets(), pdf: { standard: "pdf-x4" } }),
    ).rejects.toMatchObject({ name: "ExportError", code: "INVALID_PDF_OPTIONS" });

    const imgNode = createImage("img", { width: 20, height: 10 });
    await expect(
      exportPdf(docWith([imgNode]), {
        assets: assets(),
        pdf: { standard: "pdf-x4", outputIntent: SWOP_PROFILE },
      }),
    ).rejects.toThrow(ExportError);
  });

  it("preserves standard PDF 1.7 output when pdf option is omitted or standard", async () => {
    const bytes = await exportPdf(docWith([]), { assets: assets(), pdf: { standard: "standard" } });
    expect(new TextDecoder("ascii").decode(bytes.slice(0, 8))).toBe("%PDF-1.7");
    const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
    expect(pdf.catalog.get(PDFName.of("OutputIntents"))).toBeUndefined();
    expect(pdf.catalog.get(PDFName.of("Metadata"))).toBeUndefined();
  });

  it("embeds images and effect rasters as DeviceCMYK (with optional SMask) when convertImageToCmyk is supplied", async () => {
    const imgNode = createImage("img", { width: 30, height: 15 });
    const fxRect = createRect({
      width: 20,
      height: 20,
      style: { fill: cmyk(100, 0, 0, 0), stroke: null },
      effects: { blur: { enabled: true, radius: 2 } },
    });
    let calls = 0;
    const bytes = await exportPdf(docWith([imgNode, fxRect]), {
      assets: assets(),
      effectRasters: new Map([[fxRect.id, { png, bounds: { x: 0, y: 0, width: 24, height: 24 } }]]),
      pdf: {
        standard: "pdf-x4",
        outputIntent: SWOP_PROFILE,
        srgbProfile: SRGB_PROFILE,
        date: FIXED_DATE,
        convertImageToCmyk: async () => {
          calls++;
          // First call: opaque 4x2 CMYK image; second call: 2x2 CMYK image with alpha SMask
          if (calls === 1) {
            return { width: 4, height: 2, cmyk: new Uint8Array(4 * 2 * 4).fill(128) };
          }
          return {
            width: 2,
            height: 2,
            cmyk: new Uint8Array(2 * 2 * 4).fill(64),
            alpha: new Uint8Array([255, 128, 0, 255]),
          };
        },
      },
    });

    expect(calls).toBe(2);
    const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
    const xobjs = pdf.getPage(0).node.Resources()!.lookup(PDFName.of("XObject"), PDFDict);
    const images: PDFStream[] = [];
    for (const k of xobjs.keys()) {
      const stream = xobjs.lookup(k, PDFStream);
      if (stream.dict.get(PDFName.of("Subtype")) === PDFName.of("Image")) images.push(stream);
    }
    expect(images).toHaveLength(2);
    for (const im of images) {
      expect(im.dict.get(PDFName.of("ColorSpace"))).toBe(PDFName.of("DeviceCMYK"));
      expect(im.dict.lookup(PDFName.of("BitsPerComponent"), PDFNumber).asNumber()).toBe(8);
    }
    const withSmask = images.filter((im) => im.dict.get(PDFName.of("SMask")) !== undefined);
    expect(withSmask).toHaveLength(1);
    const smask = withSmask[0]!.dict.lookup(PDFName.of("SMask"), PDFStream);
    expect(smask.dict.get(PDFName.of("ColorSpace"))).toBe(PDFName.of("DeviceGray"));
  });
});
