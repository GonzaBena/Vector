import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { createText } from "../src/model/factory";
import { FontLibrary } from "../src/text/fonts";
import { layoutText, shapeGlyphs } from "../src/text/layout";

const read = (n: string) => new Uint8Array(readFileSync(fileURLToPath(new URL(`./fixtures/fonts/${n}`, import.meta.url))));
const fontOf = (file: string) => {
  const lib = new FontLibrary();
  lib.add("f", read(file));
  return { lib, font: lib.first()!.font };
};

describe("shapeGlyphs", () => {
  const texts = [
    "a",
    " ",
    "office waffle fi",
    "  two  spaces around  ",
    "é a É ñandú ¿qué?",
    "i\u0301 a\u0308 \u0301x", // combining marks, one of them on a space
    "Ελληνικά Кириллица",
    "tab\tand\u00a0nbsp",
    "سلام عليكم abc",
    "ภาษา ไทย",
    "emoji 🎁 box ❤\ufe0f",
  ];
  for (const file of ["NotoSans-Regular.ttf", "NotoSans-Bold.ttf"]) {
    const { font } = fontOf(file);
    for (const liga of [true, false]) {
      it.each(texts)(`${file}, ligatures ${liga}: shapes %j as the font does with the whole text`, (text) => {
        const whole = font.stringToGlyphs(text, { features: { liga, rlig: liga } }).map((g) => g.index);
        expect(shapeGlyphs(font, text, liga).map((g) => g.index)).toEqual(whole);
        // Again, now from the cached words.
        expect(shapeGlyphs(font, text, liga).map((g) => g.index)).toEqual(whole);
      });
    }
  }
});

describe("shrink", () => {
  it("shapes each distinct word once, however many sizes and lines it tries", () => {
    const { lib, font } = fontOf("NotoSans-Regular.ttf");
    const shape = vi.spyOn(font, "stringToGlyphs");
    const content = "Warning: choking hazard, small parts. Not for children under 3 years. ".repeat(8).trim();
    const distinct = new Set(content.split(" ")).size;
    const node = createText({ content, mode: "box", width: 80, height: 60 });
    const r = layoutText({ ...node, font: { ...node.font, size: 24 } }, content, lib);
    expect(r.fontSize).toBeLessThan(24);
    expect(shape.mock.calls.length).toBeLessThanOrEqual(distinct + 1); // + the space
  });
});
