import { describe, expect, it } from "vitest";
import { PDFDocument } from "pdf-lib";
import { addArtboardCommands } from "../src/edit/artboards";
import { applyCommand } from "../src/commands/apply";
import { createDocument, createRect } from "../src/model/factory";
import { exportPdf, exportSvg, type VectorDocument } from "../src/index";
import { pageContent } from "./helpers/pdf-content";

const MM = 72 / 25.4;
const opts = { assets: new Map() };
const tf = (x: number, y: number) => ({ x, y, rotation: 0, scaleX: 1, scaleY: 1 });

function twoBoards(): VectorDocument {
  let doc = createDocument({ width: 100, height: 50, bleed: { top: 2, right: 2, bottom: 2, left: 2 } });
  doc = applyCommand(doc, { type: "batch", label: "x", commands: addArtboardCommands(doc, { id: "b", name: "Lomo", x: 150, y: 10, width: 60, height: 40 }) }).doc;
  doc.layers[0]!.children.push(
    createRect({ id: "r1", width: 10, height: 10, transform: tf(5, 5) }),
    createRect({ id: "r2", width: 10, height: 10, transform: tf(160, 20) }),
  );
  return doc;
}
const sizes = async (bytes: Uint8Array) =>
  (await PDFDocument.load(bytes)).getPages().map((p) => [p.getWidth() / MM, p.getHeight() / MM].map((v) => Math.round(v * 100) / 100));

describe("exports per artboard", () => {
  it("PDF has one page per artboard, in order, each at its own size", async () => {
    expect(await sizes(await exportPdf(twoBoards(), opts))).toEqual([[100, 50], [60, 40]]);
  });

  it("PDF `artboards` picks pages; unknown ids fail", async () => {
    const doc = twoBoards();
    expect(await sizes(await exportPdf(doc, { ...opts, artboards: ["b"] }))).toEqual([[60, 40]]);
    await expect(exportPdf(doc, { ...opts, artboards: ["nope"] })).rejects.toMatchObject({ code: "INVALID_ARTBOARD" });
  });

  it("PDF puts each artboard's origin at its trim corner and adds bleed per page", async () => {
    const bytes = await exportPdf(twoBoards(), { ...opts, includeBleed: true });
    expect(await sizes(bytes)).toEqual([[104, 54], [64, 44]]);
    const second = await pageContent(bytes, 1);
    // r2 at (160,20) on an artboard at (150,10): 10 mm right/down of the trim corner (+2 bleed).
    const m = /([-\d.e]+) ([-\d.e]+) ([-\d.e]+) ([-\d.e]+) ([-\d.e]+) ([-\d.e]+) cm/.exec(second);
    expect(m).not.toBeNull();
    expect(Number(m![5]) / MM).toBeCloseTo(2 - 150, 3);
    expect(Number(m![6]) / MM).toBeCloseTo(44 + (10 - 2), 3);
  });

  it("SVG exports the chosen artboard (default: the first) with its own viewBox", () => {
    const doc = twoBoards();
    expect(exportSvg(doc, opts)).toContain('viewBox="0 0 100 50"');
    expect(exportSvg(doc, { ...opts, artboards: ["b"] })).toContain('viewBox="150 10 60 40"');
    expect(exportSvg(doc, { ...opts, artboards: ["b"], includeBleed: true })).toContain('viewBox="148 8 64 44"');
    expect(() => exportSvg(doc, { ...opts, artboards: ["nope"] })).toThrow();
  });
});
