import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { decodePDFRawStream, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream } from "pdf-lib";
import { cmyk, rgb, type Color } from "../src/color";
import {
  createDocument,
  createEllipse,
  createGroup,
  createImage,
  createRect,
  createReference,
  createText,
} from "../src/model/factory";
import type { SceneNode, VectorDocument } from "../src/model/types";
import { FontLibrary } from "../src/text/fonts";
import { ExportError, exportPdf } from "../src/index";
import { pageContent } from "./helpers/pdf-content";

const read = (p: string) => new Uint8Array(readFileSync(fileURLToPath(new URL(`./fixtures/${p}`, import.meta.url))));
const lib = new FontLibrary();
lib.add("f1", read("fonts/NotoSans-Regular.ttf"));
const png = read("images/red-4x2.png");

function docWith(children: SceneNode[]): VectorDocument {
  const d = createDocument({ name: "Caja Funko" });
  d.layers[0]!.children = children;
  d.assets = {
    img: { id: "img", kind: "image", mime: "image/png", path: "assets/img.png", name: "img", width: 4, height: 2 },
    gif: { id: "gif", kind: "image", mime: "image/gif", path: "assets/a.gif", name: "gif" },
    ref: { id: "ref", kind: "pdf", mime: "application/pdf", path: "assets/ref.pdf", name: "ref" },
  };
  return d;
}
const assets = () =>
  new Map([
    ["img", png],
    ["gif", new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61])],
    ["ref", new Uint8Array([1, 2, 3])],
  ]);
const red = { fill: rgb(255, 0, 0), stroke: null };
const pdf = (children: SceneNode[], extra: { includeReferences?: boolean; fonts?: FontLibrary } = {}) =>
  exportPdf(docWith(children), { assets: assets(), ...extra });

async function resourceDict(bytes: Uint8Array, key: "ExtGState" | "XObject"): Promise<PDFDict | undefined> {
  const doc = await PDFDocument.load(bytes);
  const res = doc.getPage(0).node.Resources();
  return res?.lookupMaybe(PDFName.of(key), PDFDict);
}

async function extGStates(bytes: Uint8Array): Promise<{ ca: number; CA: number }[]> {
  const dict = await resourceDict(bytes, "ExtGState");
  if (!dict) return [];
  return dict.keys().map((k) => {
    const gs = dict.lookup(k, PDFDict);
    return {
      ca: gs.lookup(PDFName.of("ca"), PDFNumber).asNumber(),
      CA: gs.lookup(PDFName.of("CA"), PDFNumber).asNumber(),
    };
  });
}

async function expectExportError(p: Promise<unknown>, code: string): Promise<void> {
  try {
    await p;
    expect.unreachable();
  } catch (e) {
    expect(e).toBeInstanceOf(ExportError);
    expect((e as ExportError).code).toBe(code);
  }
}

describe("exportPdf", () => {
  it("A4 size in points", async () => {
    const bytes = await pdf([]);
    const p = (await PDFDocument.load(bytes)).getPage(0);
    expect(p.getWidth()).toBeCloseTo(595.28, 1);
    expect(p.getHeight()).toBeCloseTo(841.89, 1);
  });

  it("first operator maps mm with y down", async () => {
    const content = await pageContent(await pdf([]));
    const m = content.trim().match(/^(\S+) (\S+) (\S+) (\S+) (\S+) (\S+) cm/);
    expect(m).not.toBeNull();
    const [a, b, c, d, e, f] = m!.slice(1).map(Number) as [number, number, number, number, number, number];
    expect(a).toBeCloseTo(72 / 25.4, 6);
    expect(b).toBe(0);
    expect(c).toBe(0);
    expect(d).toBeCloseTo(-72 / 25.4, 6);
    expect(e).toBe(0);
    expect(f).toBeCloseTo((297 * 72) / 25.4, 4);
  });

  it("metadata", async () => {
    const doc = await PDFDocument.load(await pdf([]), { updateMetadata: false });
    expect(doc.getTitle()).toBe("Caja Funko");
    expect(doc.getProducer()).toBe("Vector");
    expect(doc.getCreator()).toBe("Vector");
  });

  it("cmyk black stays cmyk", async () => {
    const bytesCmykBlack = await pdf([createRect({ style: { fill: cmyk(0, 0, 0, 100), stroke: null } })]);
    const content = await pageContent(bytesCmykBlack);
    expect(content).toMatch(/\b0 0 0 1 k\b/);
    expect(content).not.toMatch(/\brg\b/);
    expect(content).toMatch(/\bf\b/);
  });

  it("cmyk stroke exact values", async () => {
    const bytes = await pdf([
      createRect({
        style: { fill: null, stroke: { color: cmyk(10, 20, 30, 40), width: 0.5, cap: "round", join: "bevel", dash: [1, 2] } },
      }),
    ]);
    const content = await pageContent(bytes);
    expect(content).toMatch(/\b0\.1 0\.2 0\.3 0\.4 K\b/);
    expect(content).toMatch(/\b0\.5 w\b/);
    expect(content).toMatch(/\b1 J\b/);
    expect(content).toMatch(/\b2 j\b/);
    expect(content).toMatch(/\[1 2\] 0 d/);
    expect(content).toMatch(/\bS\b/);
    expect(content).not.toMatch(/\b[fB]\b/);
  });

  it("rgb red", async () => {
    const bytesRed = await pdf([createRect({ width: 10, height: 5, style: red })]);
    const content = await pageContent(bytesRed);
    expect(content).toMatch(/\b1 0 0 rg\b/);
    expect(content).toMatch(/0 0 m\s+10 0 l\s+10 5 l\s+0 5 l\s+h\s+f/);
  });

  it("fill and stroke paints with B; neither skips", async () => {
    const both = await pageContent(
      await pdf([
        createRect({
          style: { fill: rgb(0, 0, 255), stroke: { color: rgb(255, 0, 0), width: 1, cap: "butt", join: "miter", dash: [] } },
        }),
      ]),
    );
    expect(both).toMatch(/\bB\b/);
    expect(both).toMatch(/\b1 0 0 RG\b/);
    expect(both).not.toMatch(/\bd\b/);
    const none = await pageContent(await pdf([createRect({ style: { fill: null, stroke: null } })]));
    expect(none).not.toMatch(/\b(m|re|f|S|B)\b/);
  });

  it("node transform via cm", async () => {
    const n = createRect({ style: red });
    n.transform = { x: 3, y: 4, rotation: 0, scaleX: 1, scaleY: 1 };
    expect(await pageContent(await pdf([n]))).toMatch(/q\s+1 0 0 1 3 4 cm/);
  });

  it("clip uses W n", async () => {
    const g = createGroup(
      [createEllipse({ width: 8, height: 8, style: red }), createImage("img", { width: 20, height: 10 })],
      { clip: true },
    );
    const bytesClip = await pdf([g]);
    const content = await pageContent(bytesClip);
    expect(content).toMatch(/W\s+n/);
    // the mask is not painted
    expect(content).not.toMatch(/\b(f|B|S)\b/);
    expect(content).not.toMatch(/\brg\b/);
  });

  it("group mask: no clip, mask not drawn", async () => {
    const mask = createGroup([createRect({ style: red })]);
    const g = createGroup([mask, createRect({ style: { fill: rgb(0, 255, 0), stroke: null } })], { clip: true });
    const content = await pageContent(await pdf([g]));
    expect(content).not.toMatch(/W\s+n/);
    expect(content).toMatch(/\b0 1 0 rg\b/);
    expect(content).not.toMatch(/\b1 0 0 rg\b/);
  });

  it("image xobject drawn", async () => {
    const bytesImg = await pdf([createImage("img", { width: 4, height: 2 })]);
    const content = await pageContent(bytesImg);
    expect(content).toMatch(/\/\S+ Do/);
    expect(content).toMatch(/\b4 0 0 -2 0 2 cm\s+\/\S+ Do/);
  });

  it("two image nodes sharing an asset embed one XObject", async () => {
    const bytes = await pdf([createImage("img"), createImage("img", { width: 8, height: 4 })]);
    const xobjects = await resourceDict(bytes, "XObject");
    expect(xobjects?.keys()).toHaveLength(1);
    expect((await pageContent(bytes)).match(/ Do\b/g)).toHaveLength(2);
  });

  it("missing image bytes throw MISSING_ASSET", async () => {
    await expectExportError(exportPdf(docWith([createImage("img")]), { assets: new Map() }), "MISSING_ASSET");
  });

  it("unsupported image mime throws UNSUPPORTED_ASSET", async () => {
    await expectExportError(pdf([createImage("gif")]), "UNSUPPORTED_ASSET");
  });

  it("webp image embeds via transcodeImageToPng when provided, and throws UNSUPPORTED_ASSET without it", async () => {
    const d = docWith([createImage("webp", { width: 4, height: 2 })]);
    d.assets.webp = { id: "webp", kind: "image", mime: "image/webp", path: "assets/w.webp", name: "w", width: 4, height: 2 };
    const map = assets();
    map.set("webp", new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]));
    await expectExportError(exportPdf(d, { assets: map }), "UNSUPPORTED_ASSET");
    const out = await exportPdf(d, {
      assets: map,
      pdf: {
        standard: "standard",
        transcodeImageToPng: async (_b, mime) => (mime === "image/webp" ? png : null),
      },
    });
    expect(await pageContent(out)).toMatch(/\b4 0 0 -2 0 2 cm\s+\/\S+ Do/);
  });

  it("reference excluded", async () => {
    const bytesRef = await pdf([createReference("ref", { width: 20, height: 10 })]);
    const content = await pageContent(bytesRef);
    expect(content).not.toMatch(/ Do/);
    expect(content).not.toMatch(/\b(f|B|S)\b/);
  });

  it("reference placeholder when included", async () => {
    const content = await pageContent(
      await pdf([createReference("ref", { width: 20, height: 10 })], { includeReferences: true }),
    );
    expect(content).not.toMatch(/ Do/);
    expect(content).toMatch(/\b0\.50196\d* 0\.50196\d* 0\.50196\d* RG\b/);
    expect(content).toMatch(/\b0\.25 w\b/);
    expect(content).toMatch(/\[2 2\] 0 d/);
    expect(content).toMatch(/0 0 m\s+20 0 l\s+20 10 l\s+0 10 l\s+h\s+S/);
  });

  it("hidden excluded", async () => {
    const content = await pageContent(await pdf([createRect({ width: 77, height: 33, visible: false, style: red })]));
    expect(content).not.toMatch(/\b(f|B)\b/);
    expect(content).not.toMatch(/\b77\b/);
    const d = docWith([createRect({ width: 77, height: 33, style: red })]);
    d.layers[0]!.visible = false;
    expect(await pageContent(await exportPdf(d, { assets: assets() }))).not.toMatch(/\b(f|B)\b/);
  });

  it("text exported as outline", async () => {
    const t = createText({ content: "07", style: { fill: rgb(0, 0, 0), stroke: null } });
    const content = await pageContent(await pdf([t], { fonts: lib }));
    expect(content).toMatch(/\bc\b/);
    expect(content).toMatch(/\bf\b/);
    expect(content).not.toMatch(/\bBT\b/);
  });

  it("box text clips to its container rect in PDF", async () => {
    const t = createText({ mode: "box", width: 14, height: 7, overflow: "visible", content: "10", style: { fill: rgb(0, 0, 0), stroke: null } });
    const content = await pageContent(await pdf([t], { fonts: lib }));
    expect(content).toMatch(/0 0 m\s+14 0 l\s+14 7 l\s+0 7 l\s+h\s+W\s+n/);
  });

  it("opacity multiplies through groups into one ExtGState", async () => {
    const g = createGroup([createRect({ opacity: 0.5, style: red })], { opacity: 0.5 });
    const bytes = await pdf([g]);
    expect(await extGStates(bytes)).toEqual([{ ca: 0.25, CA: 0.25 }]);
    expect(await pageContent(bytes)).toMatch(/\/\S+ gs/);
  });

  describe("opacity as one piece (transparency groups)", () => {
    const framed = (opacity: number, fill: Color = rgb(0, 0, 0)) =>
      createRect({
        opacity,
        width: 10,
        height: 10,
        style: { fill, stroke: { color: rgb(0, 0, 0), width: 4, cap: "butt", join: "miter", dash: [] } },
      });

    type Form = { name: string; dict: PDFDict; content: string };
    async function forms(bytes: Uint8Array): Promise<Form[]> {
      const doc = await PDFDocument.load(bytes);
      const xobjects = doc.getPage(0).node.Resources()?.lookupMaybe(PDFName.of("XObject"), PDFDict);
      if (!xobjects) return [];
      return xobjects.keys().flatMap((k) => {
        const stream = xobjects.lookup(k);
        if (!(stream instanceof PDFRawStream)) return [];
        if (stream.dict.get(PDFName.of("Subtype")) !== PDFName.of("Form")) return [];
        const content = new TextDecoder("latin1").decode(decodePDFRawStream(stream).decode());
        return [{ name: k.asString(), dict: stream.dict, content }];
      });
    }

    it("a filled and stroked node at 0.5 is one isolated transparency group painted at 0.5", async () => {
      const bytes = await pdf([framed(0.5)]);
      const fs = await forms(bytes);
      expect(fs).toHaveLength(1);
      const group = fs[0]!.dict.lookup(PDFName.of("Group"), PDFDict);
      expect(group.get(PDFName.of("S"))).toBe(PDFName.of("Transparency"));
      expect(group.get(PDFName.of("I"))?.toString()).toBe("true");
      expect(group.get(PDFName.of("K"))?.toString()).toBe("false");
      // No blending space: it inherits (CMYK stays CMYK).
      expect(group.get(PDFName.of("CS"))).toBeUndefined();
      expect(fs[0]!.dict.get(PDFName.of("BBox"))).toBeDefined();
      expect(fs[0]!.dict.get(PDFName.of("Resources"))).toBeDefined();
      // The page paints the form at 0.5; inside, fill and stroke are opaque.
      const page = await pageContent(bytes);
      expect(page).toMatch(new RegExp(`/\\S+ gs\\s+${fs[0]!.name} Do`));
      expect(await extGStates(bytes)).toEqual([{ ca: 0.5, CA: 0.5 }]);
      expect(page).not.toMatch(/\bB\b/);
      expect(fs[0]!.content).toMatch(/\bB\b/);
      expect(fs[0]!.content).not.toMatch(/ gs\b/);
    });

    it("a fill-only node at 0.5 has no form XObject", async () => {
      const bytes = await pdf([createRect({ opacity: 0.5, style: red })]);
      expect(await forms(bytes)).toEqual([]);
      expect(await pageContent(bytes)).not.toMatch(/ Do\b/);
    });

    it("a group at 0.5 with two children is one group; nested isolation nests forms", async () => {
      const two = await pdf([createGroup([createRect({ style: red }), createRect({ style: red })], { opacity: 0.5 })]);
      expect(await forms(two)).toHaveLength(1);
      const nested = await pdf([createGroup([framed(0.5), createRect({ style: red })], { opacity: 0.5 })]);
      const fs = await forms(nested);
      expect(fs).toHaveLength(2);
      const outer = fs.find((f) => / Do\b/.test(f.content))!;
      const inner = fs.find((f) => f !== outer)!;
      expect(outer.content).toContain(`${inner.name} Do`);
      expect(await pageContent(nested)).toContain(`${outer.name} Do`);
    });

    it("CMYK colors stay CMYK inside the group", async () => {
      const fs = await forms(await pdf([framed(0.5, cmyk(0, 100, 100, 0))]));
      expect(fs[0]!.content).toMatch(/\bk\b/);
      expect(fs[0]!.content).not.toMatch(/\brg\b/);
    });
  });

  it("ExtGState reused per distinct opacity; none at opacity 1", async () => {
    const bytes = await pdf([
      createRect({ opacity: 0.5, style: red }),
      createRect({ opacity: 0.5, style: red }),
      createRect({ opacity: 0.3, style: red }),
    ]);
    const states = await extGStates(bytes);
    expect(states).toHaveLength(2);
    expect((await pageContent(bytes)).match(/ gs\b/g)).toHaveLength(3);
    const opaque = await pdf([createRect({ style: red })]);
    expect(await extGStates(opaque)).toEqual([]);
    expect(await pageContent(opaque)).not.toMatch(/ gs\b/);
  });

  describe("final review fixes", () => {
    const stroked = (dash: number[], join: "miter" | "round" | "bevel" = "miter") =>
      createRect({ style: { fill: null, stroke: { color: rgb(0, 0, 0), width: 1, cap: "butt", join, dash } } });

    it("I1: all-zero dash renders solid (no d operator)", async () => {
      const content = await pageContent(await pdf([stroked([0, 0]), stroked([0])]));
      expect(content).not.toMatch(/\bd\b/);
      expect(content).toMatch(/\bS\b/);
      expect(await pageContent(await pdf([stroked([0, 2])]))).toMatch(/\[0 2\] 0 d/);
    });

    it("M1: miter joins set miter limit 10 explicitly; other joins don't", async () => {
      expect(await pageContent(await pdf([stroked([])]))).toMatch(/\b10 M\b/);
      expect(await pageContent(await pdf([stroked([], "round"), stroked([], "bevel")]))).not.toMatch(/\bM\b/);
    });

    it("I2: visible text without fonts throws MISSING_FONT naming node and font", async () => {
      const t = createText({ content: "Hi" });
      await expectExportError(pdf([t]), "MISSING_FONT");
      await expect(pdf([t])).rejects.toThrow(t.id);
      await expect(pdf([t])).rejects.toThrow("Noto Sans 400 normal");
    });

    it("I2: unmatched family throws MISSING_FONT", async () => {
      const t = createText({ content: "Hi", font: { family: "Nope", weight: 700, style: "italic", size: 12 } });
      await expectExportError(pdf([t], { fonts: lib }), "MISSING_FONT");
      await expect(pdf([t], { fonts: lib })).rejects.toThrow("Nope 700 italic");
    });

    it("I2: text clip mask without layout throws", async () => {
      const mask = createText({ content: "Hi", visible: false });
      await expectExportError(pdf([createGroup([mask, createRect({ style: red })], { clip: true })]), "MISSING_FONT");
    });

    it("I2: empty and hidden text stay silently omitted", async () => {
      const content = await pageContent(
        await pdf([
          createText({ content: "" }),
          createText({ content: "Hi", visible: false }),
          createGroup([createText({ content: "Hi" })], { visible: false }),
        ]),
      );
      expect(content).not.toMatch(/\b(c|f)\b/);
    });
  });
});
