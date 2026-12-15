import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as opentype from "opentype.js";
import { createText } from "../src/model/factory";
import type { TextNode } from "../src/model/types";
import { FontLibrary, FontNotFoundError, FontParseError } from "../src/text/fonts";
import { resolveDocument } from "../src/variables/resolve";
import { createDocument } from "../src/model/factory";
import { layoutText } from "../src/text/layout";

const readFixture = (n: string) => new Uint8Array(readFileSync(fileURLToPath(new URL(`./fixtures/fonts/${n}`, import.meta.url))));
const lib = new FontLibrary();
lib.add("f1", readFixture("NotoSans-Regular.ttf"));
lib.add("f2", readFixture("NotoSans-Bold.ttf"));

const t = (p: Partial<TextNode> & { size?: number }): TextNode => {
  const { size, ...rest } = p;
  const n = createText(rest);
  if (size !== undefined) n.font = { ...n.font, size };
  return n;
};
const MM = 25.4 / 72;

describe("FontLibrary", () => {
  it("reads family, weight and style", () => {
    const l = new FontLibrary();
    expect(l.add("a", readFixture("NotoSans-Regular.ttf"))).toEqual({ family: "Noto Sans", weight: 400, style: "normal" });
    expect(l.add("b", readFixture("NotoSans-Bold.ttf"))).toEqual({ family: "Noto Sans", weight: 700, style: "normal" });
    expect(l.families()).toEqual(["Noto Sans"]);
  });
  it("accepts a Uint8Array view with offset", () => {
    const src = readFixture("NotoSans-Regular.ttf");
    const padded = new Uint8Array(src.length + 16);
    padded.set(src, 8);
    const l = new FontLibrary();
    expect(l.add("a", padded.subarray(8, 8 + src.length)).family).toBe("Noto Sans");
  });
  it("match nearest weight", () => {
    expect(lib.match("Noto Sans", 600, "normal").assetId).toBe("f2");
    expect(lib.match("Noto Sans", 400, "normal").assetId).toBe("f1");
    expect(lib.match("Noto Sans", 400, "italic").assetId).toBe("f1");
  });
  it("missing family", () => {
    expect(() => lib.match("Arial", 400, "normal")).toThrow(FontNotFoundError);
  });
});

describe("layoutText", () => {
  it("point width = advances + kerning", () => {
    const font = lib.match("Noto Sans", 400, "normal").font;
    const scale = (72 * MM) / font.unitsPerEm;
    const gl = font.stringToGlyphs("TETE");
    let units = 0;
    gl.forEach((g, i) => {
      units += g.advanceWidth ?? 0;
      const next = gl[i + 1];
      if (next) units += font.getKerningValue(g, next);
    });
    const r = layoutText(t({ content: "TETE", size: 72 }), "TETE", lib);
    expect(r.lines).toHaveLength(1);
    expect(r.lines[0]!.width).toBeCloseTo(units * scale, 6);
    expect(r.fontSize).toBe(72);
    expect(r.overflow).toBe(false);
    expect(r.bounds.width).toBeCloseTo(units * scale, 6);
    const sizeMm = 72 * MM;
    expect(r.lines[0]!.baseline).toBeCloseTo(font.ascender * (sizeMm / font.unitsPerEm), 6);
    expect(r.bounds.y).toBe(0);
    expect(r.bounds.height).toBeCloseTo((font.ascender - font.descender) * (sizeMm / font.unitsPerEm), 6);
  });
  it("box wraps", () => {
    const n = t({ mode: "box", width: 20, height: 100, overflow: "visible" });
    const r = layoutText(n, "COLLECT THEM ALL!", lib);
    expect(r.lines.length).toBeGreaterThanOrEqual(2);
    for (const l of r.lines) expect(l.width).toBeLessThanOrEqual(20);
    expect(r.overflow).toBe(false);
  });
  it("newline breaks", () => {
    expect(layoutText(t({ content: "a\nb" }), "a\nb", lib).lines).toHaveLength(2);
  });
  it("empty content is one empty line", () => {
    const r = layoutText(t({}), "", lib);
    expect(r.lines).toHaveLength(1);
    expect(r.lines[0]!.width).toBe(0);
    expect(r.bounds.width).toBe(0);
  });
  it("center align point", () => {
    const r = layoutText(t({ align: "center" }), "Hello", lib);
    expect(r.lines[0]!.x).toBeCloseTo(-r.lines[0]!.width / 2, 9);
    const rr = layoutText(t({ align: "right" }), "Hello", lib);
    expect(rr.lines[0]!.x).toBeCloseTo(-rr.lines[0]!.width, 9);
  });
  it("box alignment within width", () => {
    const r = layoutText(t({ mode: "box", width: 50, align: "right" }), "Hi", lib);
    expect(r.lines[0]!.x + r.lines[0]!.width).toBeCloseTo(50, 9);
  });
  it("shrink fits", () => {
    const n = t({ mode: "box", width: 20, height: 8, size: 40, overflow: "shrink" });
    const r = layoutText(n, "BARTOLOMEO", lib);
    expect(r.fontSize).toBeLessThan(40);
    expect(r.overflow).toBe(false);
    expect(r.bounds.height).toBeLessThanOrEqual(8);
    for (const l of r.lines) expect(l.width).toBeLessThanOrEqual(20 + 1e-9);
    expect(Math.round(r.fontSize * 10)).toBeCloseTo(r.fontSize * 10, 6);
  });
  it("shrink keeps font size when it fits", () => {
    const n = t({ mode: "box", width: 100, height: 50, size: 12, overflow: "shrink" });
    expect(layoutText(n, "Hi", lib).fontSize).toBe(12);
  });
  it("shrink gives up at 1pt", () => {
    const w = "W".repeat(200);
    const r = layoutText(t({ mode: "box", width: 5, height: 5, size: 40, overflow: "shrink" }), w, lib);
    expect(r.fontSize).toBe(1);
    expect(r.overflow).toBe(true);
  });
  it("never enlarges when font.size is below 1pt", () => {
    const r = layoutText(t({ mode: "box", width: 1, height: 1, size: 0.5, overflow: "shrink" }), "W".repeat(50), lib);
    expect(r.fontSize).toBe(0.5);
    expect(r.overflow).toBe(true);
  });
  it("visible does not shrink", () => {
    const w = "W".repeat(200);
    const r = layoutText(t({ mode: "box", width: 5, height: 5, size: 40, overflow: "visible" }), w, lib);
    expect(r.fontSize).toBe(40);
    expect(r.overflow).toBe(true);
  });
  it("missing glyph ok", () => {
    expect(() => layoutText(t({}), "Hola 🦄", lib)).not.toThrow();
    expect(layoutText(t({}), "Hola 🦄", lib).lines[0]!.width).toBeGreaterThan(layoutText(t({}), "Hola", lib).lines[0]!.width);
  });
  it("outline non-empty and made of M/L/C/Z", () => {
    const r = layoutText(t({}), "07", lib);
    expect(r.outline.length).toBeGreaterThan(0);
    for (const sp of r.outline) for (const s of sp) expect(["M", "L", "C", "Z"]).toContain(s.type);
  });
  it("outline extent matches measured width", () => {
    const r = layoutText(t({ size: 72 }), "TETE", lib);
    let max = -Infinity;
    for (const sp of r.outline) for (const s of sp) if ("x" in s) max = Math.max(max, s.x);
    expect(max).toBeLessThanOrEqual(r.lines[0]!.width + 1e-6);
    expect(max).toBeGreaterThan(r.lines[0]!.width * 0.9);
  });
  it("FontLibrary.add wraps corrupt bytes in FontParseError", () => {
    const f = new FontLibrary();
    expect(() => f.add("bad", new Uint8Array([1, 2, 3, 4]))).toThrow(FontParseError);
    try {
      f.add("bad", new Uint8Array([1, 2, 3, 4]));
    } catch (e) {
      expect((e as FontParseError).code).toBe("INVALID_FONT");
    }
  });
  it("reports font_substituted when weight or style is approximated", () => {
    expect(lib.match("Noto Sans", 900, "normal").substituted).toBe(true);
    expect(lib.match("Noto Sans", 400, "italic").substituted).toBe(true);
    expect(lib.match("Noto Sans", 400, "normal").substituted).toBe(false);
    expect(lib.match("Noto Sans", 700, "normal").substituted).toBe(false);

    const doc = createDocument();
    const heavy = createText({
      content: "Hola",
      font: { family: "Noto Sans", weight: 900, style: "italic", size: 12 },
    });
    doc.layers[0]!.children = [heavy];
    const resolved = resolveDocument(doc, lib);
    expect(resolved.issues).toContainEqual(
      expect.objectContaining({ nodeId: heavy.id, kind: "font_substituted" }),
    );
  });
});
