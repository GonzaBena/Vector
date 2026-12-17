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

  it("vertical alignment shifts lines in box mode (top, middle, bottom) and point mode", () => {
    const top = layoutText(t({ mode: "box", width: 80, height: 40, verticalAlign: "top" }), "Hola", lib);
    const mid = layoutText(t({ mode: "box", width: 80, height: 40, verticalAlign: "middle" }), "Hola", lib);
    const bot = layoutText(t({ mode: "box", width: 80, height: 40, verticalAlign: "bottom" }), "Hola", lib);
    expect(top.bounds.y).toBeCloseTo(0, 9);
    expect(mid.bounds.y).toBeCloseTo((40 - top.bounds.height) / 2, 9);
    expect(bot.bounds.y + bot.bounds.height).toBeCloseTo(40, 9);
    expect(mid.lines[0]!.baseline - top.lines[0]!.baseline).toBeCloseTo(mid.bounds.y, 9);
    expect(bot.lines[0]!.baseline - top.lines[0]!.baseline).toBeCloseTo(bot.bounds.y, 9);

    const ptMid = layoutText(t({ mode: "point", verticalAlign: "middle" }), "Hola", lib);
    const ptBot = layoutText(t({ mode: "point", verticalAlign: "bottom" }), "Hola", lib);
    expect(ptMid.bounds.y).toBeCloseTo(-ptMid.bounds.height / 2, 9);
    expect(ptBot.bounds.y).toBeCloseTo(-ptBot.bounds.height, 9);
  });

  it("vertical alignment works together with overflow shrink", () => {
    const n = t({ mode: "box", width: 20, height: 15, size: 40, overflow: "shrink", verticalAlign: "middle" });
    const r = layoutText(n, "BARTOLOMEO", lib);
    expect(r.overflow).toBe(false);
    expect(r.fontSize).toBeLessThan(40);
    expect(r.bounds.y).toBeCloseTo((15 - r.bounds.height) / 2, 9);
    expect(r.bounds.y).toBeGreaterThanOrEqual(-1e-9);
  });

  it("justify expands non-final wrapped lines to box width and keeps last paragraph line left-aligned", () => {
    const n = t({ mode: "box", width: 28, height: 100, align: "justify", overflow: "visible" });
    const r = layoutText(n, "uno dos tres cuatro cinco", lib);
    expect(r.lines.length).toBeGreaterThanOrEqual(2);
    expect(r.lines[0]!.width).toBeCloseTo(28, 9);
    expect(r.lines[0]!.extraSpace).toBeGreaterThan(0);
    const last = r.lines[r.lines.length - 1]!;
    expect(last.extraSpace).toBeUndefined();
    expect(last.x).toBe(0);
  });

  it("letterSpacing adjusts width between glyphs without trailing overhang", () => {
    const base = layoutText(t({ size: 24 }), "ABCD", lib);
    const wide = layoutText(t({ size: 24, letterSpacing: 0.25 }), "ABCD", lib);
    const tight = layoutText(t({ size: 24, letterSpacing: -0.05 }), "ABCD", lib);
    const singleBase = layoutText(t({ size: 24 }), "A", lib);
    const singleWide = layoutText(t({ size: 24, letterSpacing: 0.5 }), "A", lib);
    const sizeMm = 24 * MM;
    expect(wide.lines[0]!.width - base.lines[0]!.width).toBeCloseTo(3 * 0.25 * sizeMm, 6);
    expect(tight.lines[0]!.width - base.lines[0]!.width).toBeCloseTo(-3 * 0.05 * sizeMm, 6);
    expect(singleWide.lines[0]!.width).toBeCloseTo(singleBase.lines[0]!.width, 9);
  });

  it("wordSpacing adds space only on word separators", () => {
    const sizeMm = 24 * MM;
    const base = layoutText(t({ size: 24 }), "a b c", lib);
    const wide = layoutText(t({ size: 24, wordSpacing: 0.5 }), "a b c", lib);
    expect(wide.lines[0]!.width - base.lines[0]!.width).toBeCloseTo(2 * 0.5 * sizeMm, 6);
    const noSpaceBase = layoutText(t({ size: 24 }), "abc", lib);
    const noSpaceWide = layoutText(t({ size: 24, wordSpacing: 0.5 }), "abc", lib);
    expect(noSpaceWide.lines[0]!.width).toBeCloseTo(noSpaceBase.lines[0]!.width, 9);
  });

  it("paragraphSpacing adds vertical gap between paragraphs but not wrapped lines", () => {
    const sizeMm = 12 * MM;
    const base = layoutText(t({ size: 12 }), "uno\ndos\ntres", lib);
    const spaced = layoutText(t({ size: 12, paragraphSpacing: 0.5 }), "uno\ndos\ntres", lib);
    expect(spaced.lines[1]!.baseline - base.lines[1]!.baseline).toBeCloseTo(0.5 * sizeMm, 6);
    expect(spaced.lines[2]!.baseline - base.lines[2]!.baseline).toBeCloseTo(1.0 * sizeMm, 6);
    expect(spaced.bounds.height - base.bounds.height).toBeCloseTo(1.0 * sizeMm, 6);

    const wrappedBase = layoutText(t({ mode: "box", width: 15, height: 100, size: 12, overflow: "visible" }), "uno dos tres cuatro", lib);
    const wrappedSpaced = layoutText(
      t({ mode: "box", width: 15, height: 100, size: 12, overflow: "visible", paragraphSpacing: 1 }),
      "uno dos tres cuatro",
      lib,
    );
    expect(wrappedSpaced.lines.length).toBeGreaterThanOrEqual(2);
    expect(wrappedSpaced.lines[1]!.baseline).toBeCloseTo(wrappedBase.lines[1]!.baseline, 9);
  });

  it("ligatures toggle controls OpenType standard ligatures (fi)", () => {
    const sizeMm = 24 * MM;
    // With letterSpacing > 0, a single `fi` ligature glyph adds 0 inter-glyph spacing, whereas
    // separate `f` + `i` glyphs add 1 * letterSpacing * sizeMm.
    const on = layoutText(t({ size: 24, ligatures: true, letterSpacing: 0.5 }), "fi", lib);
    const off = layoutText(t({ size: 24, ligatures: false, letterSpacing: 0.5 }), "fi", lib);
    expect(off.lines[0]!.width - on.lines[0]!.width).toBeCloseTo(0.5 * sizeMm, 6);
    expect(JSON.stringify(on.outline)).not.toBe(JSON.stringify(off.outline));
  });

  it("kerning toggle controls glyph pair kerning (AV)", () => {
    const on = layoutText(t({ size: 24, kerning: true }), "AV", lib);
    const off = layoutText(t({ size: 24, kerning: false }), "AV", lib);
    expect(on.lines[0]!.width).toBeLessThan(off.lines[0]!.width);
  });

  it("textTransform applies uppercase, lowercase and capitalize non-destructively (including variables)", () => {
    const upper = layoutText(t({ textTransform: "uppercase" }), "¡hola ñandú!", lib);
    expect(upper.lines[0]!.text).toBe("¡HOLA ÑANDÚ!");
    const lower = layoutText(t({ textTransform: "lowercase" }), "HOLA MUNDO", lib);
    expect(lower.lines[0]!.text).toBe("hola mundo");
    const cap = layoutText(t({ textTransform: "capitalize" }), "¡HOLA MUNDO-CAFÉ!", lib);
    expect(cap.lines[0]!.text).toBe("¡Hola Mundo-Café!");

    const doc = createDocument();
    doc.variables = [{ name: "nombre", type: "text", value: "juan pérez" }];
    const node = createText({ content: "{{nombre}}", textTransform: "uppercase" });
    doc.layers[0]!.children = [node];
    const resolved = resolveDocument(doc, lib);
    expect(resolved.layouts.get(node.id)?.lines[0]?.text).toBe("JUAN PÉREZ");
  });

  it("underline and strikethrough append vector bar subpaths for non-empty lines", () => {
    const plain = layoutText(t({ size: 24 }), "Hola", lib);
    const ul = layoutText(t({ size: 24, underline: true }), "Hola", lib);
    const st = layoutText(t({ size: 24, strikethrough: true }), "Hola", lib);
    const both = layoutText(t({ size: 24, underline: true, strikethrough: true }), "Hola\n\nMundo", lib);
    expect(ul.outline.length).toBe(plain.outline.length + 1);
    expect(st.outline.length).toBe(plain.outline.length + 1);
    const plainTwo = layoutText(t({ size: 24 }), "Hola\n\nMundo", lib);
    // Two non-empty lines, empty middle line skipped -> 2 lines * 2 bars = +4 subpaths.
    expect(both.outline.length).toBe(plainTwo.outline.length + 4);
  });
});
