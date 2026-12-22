import { describe, expect, it } from "vitest";
import { PDFDocument } from "pdf-lib";
import { applyCommand } from "../src/commands/apply";
import { bleedOf, outputMargins } from "../src/export/bleed";
import { createDocument, createRect } from "../src/model/factory";
import { DocumentSchema } from "../src/model/schema";
import { summarizeDocument } from "../src/summary";
import { exportPdf, exportSvg } from "../src/index";
import { pageContent } from "./helpers/pdf-content";

const MM = 72 / 25.4;
const mm = (n: number) => n * MM;
const bleed = { top: 3, right: 2, bottom: 4, left: 1 };
const withBleed = () => createDocument({ width: 100, height: 50, bleed });
const opts = { assets: new Map() };

async function boxes(bytes: Uint8Array) {
  const page = (await PDFDocument.load(bytes)).getPage(0);
  const pick = (b: { x: number; y: number; width: number; height: number }) => [b.x, b.y, b.width, b.height];
  return { media: pick(page.getMediaBox()), trim: pick(page.getTrimBox()), bleed: pick(page.getBleedBox()) };
}
const near = (a: number[], b: number[]) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i]!, 3));

describe("bleed model", () => {
  it("is optional, validated and reported", () => {
    const d = createDocument({ width: 10, height: 10 });
    expect(d.bleed).toBeUndefined();
    expect(bleedOf(d)).toEqual({ top: 0, right: 0, bottom: 0, left: 0 });
    expect(DocumentSchema.safeParse(withBleed()).success).toBe(true);
    expect(DocumentSchema.safeParse({ ...d, bleed: { ...bleed, left: -1 } }).success).toBe(false);
    expect(summarizeDocument(d).bleed).toBeUndefined();
    expect(summarizeDocument(withBleed()).bleed).toEqual(bleed);
  });

  it("updateDocument sets, undoes and clears it", () => {
    const d = createDocument({ width: 10, height: 10 });
    const set = applyCommand(d, { type: "updateDocument", patch: { bleed } });
    expect(set.doc.bleed).toEqual(bleed);
    const undone = applyCommand(set.doc, set.inverse);
    expect(undone.doc.bleed).toBeUndefined();
    const cleared = applyCommand(set.doc, { type: "updateDocument", patch: { bleed: null } });
    expect(cleared.doc.bleed).toBeUndefined();
    expect(() => applyCommand(d, { type: "updateDocument", patch: { bleed: { ...bleed, top: -2 } } })).toThrow();
  });
});

describe("outputMargins", () => {
  it("is zero unless the export asks for the bleed; marks add a slug", () => {
    const d = withBleed();
    expect(outputMargins(d, {})).toMatchObject({ top: 0, right: 0, bottom: 0, left: 0, cropMarks: false });
    expect(outputMargins(d, { cropMarks: true }).cropMarks).toBe(false);
    expect(outputMargins(d, { includeBleed: true })).toMatchObject({ top: 3, right: 2, bottom: 4, left: 1 });
    expect(outputMargins(d, { includeBleed: true, cropMarks: true })).toMatchObject({ top: 9, right: 8, bottom: 10, left: 7, cropMarks: true });
  });
});

describe("export with bleed", () => {
  it("SVG: default is the page; includeBleed extends the viewBox", () => {
    const d = withBleed();
    expect(exportSvg(d, opts)).toContain('width="100mm" height="50mm" viewBox="0 0 100 50"');
    expect(exportSvg(d, { ...opts, includeBleed: true })).toContain('width="103mm" height="57mm" viewBox="-1 -3 103 57"');
  });

  it("PDF: default page is unchanged", async () => {
    const b = await boxes(await exportPdf(withBleed(), opts));
    near(b.media, [0, 0, mm(100), mm(50)]);
  });

  it("PDF: includeBleed grows the media box, keeps the trim box on the page", async () => {
    const b = await boxes(await exportPdf(withBleed(), { ...opts, includeBleed: true }));
    near(b.media, [0, 0, mm(103), mm(57)]);
    near(b.trim, [mm(1), mm(4), mm(100), mm(50)]);
    near(b.bleed, [0, 0, mm(103), mm(57)]);
  });

  it("PDF: the artwork keeps its place relative to the trim box", async () => {
    const d = withBleed();
    d.layers[0]!.children = [createRect({ width: 10, height: 10 })];
    const plain = await pageContent(await exportPdf(d, opts));
    const grown = await pageContent(await exportPdf(d, { ...opts, includeBleed: true }));
    expect(firstMatrix(plain)).toEqual([MM, 0, 0, -MM, 0, mm(50)].map(r4));
    expect(firstMatrix(grown)).toEqual([MM, 0, 0, -MM, mm(1), mm(57 - 3)].map(r4));
  });

  it("PDF: crop marks widen the media box and draw eight lines outside the bleed", async () => {
    const bytes = await exportPdf(withBleed(), { ...opts, includeBleed: true, cropMarks: true });
    const b = await boxes(bytes);
    near(b.media, [0, 0, mm(100 + 8 + 7), mm(50 + 9 + 10)]);
    near(b.trim, [mm(7), mm(10), mm(100), mm(50)]);
    near(b.bleed, [mm(6), mm(6), mm(103), mm(57)]);
    const content = await pageContent(bytes);
    expect(content.match(/^S$/gm)?.length ?? 0).toBe(8);
  });
});

/** The first `a b c d e f cm` in a content stream, rounded to 4 decimals. */
function firstMatrix(content: string): number[] {
  const hit = /([-\d.e]+) ([-\d.e]+) ([-\d.e]+) ([-\d.e]+) ([-\d.e]+) ([-\d.e]+) cm/.exec(content);
  expect(hit).not.toBeNull();
  return hit!.slice(1, 7).map((n) => Math.round(Number(n) * 1e4) / 1e4 + 0);
}

const r4 = (n: number) => Math.round(n * 1e4) / 1e4 + 0;
