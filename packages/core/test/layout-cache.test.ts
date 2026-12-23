import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createDocument, createText } from "../src/model/factory";
import type { TextNode, VectorDocument } from "../src/model/types";
import { FontLibrary } from "../src/text/fonts";
import { LAYOUT_CACHE_MAX_CHARS, layoutText } from "../src/text/layout";
import { resolveDocument, resolveDocumentCached } from "../src/variables/resolve";

const read = (n: string) => new Uint8Array(readFileSync(fileURLToPath(new URL(`./fixtures/fonts/${n}`, import.meta.url))));
const REGULAR = read("NotoSans-Regular.ttf");
const BOLD = read("NotoSans-Bold.ttf");
/** A library with its own parsed fonts, hence an empty layout cache. */
const freshLib = () => {
  const l = new FontLibrary();
  l.add("f1", REGULAR);
  return l;
};

const CONTENT = "office Warning: small parts.\nNot for children under 3 years";
const base = createText({ content: CONTENT, mode: "box", width: 40, height: 20 });

describe("layoutText cache", () => {
  it("reuses the layout when only the position or the paint changed", () => {
    const lib = freshLib();
    const first = layoutText(base, CONTENT, lib);
    const moved: TextNode = { ...base, id: "other", opacity: 0.5, transform: { ...base.transform, x: 33 } };
    expect(layoutText(moved, CONTENT, lib)).toBe(first);
  });

  const variants: [string, Partial<TextNode>][] = [
    ["mode", { mode: "point" }],
    ["width", { width: 25 }],
    ["height", { height: 8 }],
    ["overflow", { height: 8, overflow: "visible" }],
    ["font size", { font: { ...base.font, size: 5 } }],
    ["align", { align: "right" }],
    ["justify", { align: "justify" }],
    ["verticalAlign", { verticalAlign: "bottom" }],
    ["lineHeight", { lineHeight: 2 }],
    ["paragraphSpacing", { paragraphSpacing: 1 }],
    ["letterSpacing", { letterSpacing: 0.1 }],
    ["wordSpacing", { wordSpacing: 0.3 }],
    ["kerning", { kerning: false }],
    ["ligatures", { ligatures: false }],
    ["textTransform", { textTransform: "uppercase" }],
    ["underline", { underline: true }],
    ["strikethrough", { strikethrough: true }],
  ];
  const warm = freshLib();
  layoutText(base, CONTENT, warm);
  layoutText({ ...base, height: 8 }, CONTENT, warm);
  it.each(variants)("a change of %s gives what an empty cache gives", (_name, patch) => {
    const node = { ...base, ...patch };
    expect(layoutText(node, CONTENT, warm)).toEqual(layoutText(node, CONTENT, freshLib()));
  });

  it("lays out new content", () => {
    expect(layoutText(base, "other", warm)).toEqual(layoutText(base, "other", freshLib()));
  });

  it("drops the least recently used layouts past the size limit", () => {
    const lib = freshLib();
    const point: TextNode = { ...base, mode: "point" };
    const first = layoutText(point, "first", lib);
    const second = layoutText(point, "second", lib);
    // Empty lines: as many characters, quick to lay out.
    const chunk = Math.ceil(LAYOUT_CACHE_MAX_CHARS / 2);
    layoutText(point, "\n".repeat(chunk), lib);
    expect(layoutText(point, "first", lib)).toBe(first); // now used more recently than "second"
    layoutText(point, "\n".repeat(chunk - 8), lib);
    expect(layoutText(point, "first", lib)).toBe(first);
    expect(layoutText(point, "second", lib)).not.toBe(second);
  });
});

describe("resolveDocumentCached", () => {
  const docWith = (node: TextNode): VectorDocument => {
    const doc = createDocument();
    doc.layers[0]!.children = [node];
    return doc;
  };

  it("returns the same resolution for the same document, equal to resolveDocument's", () => {
    const lib = freshLib();
    const doc = docWith(base);
    const r = resolveDocumentCached(doc, lib);
    expect(resolveDocumentCached(doc, lib)).toBe(r);
    expect(r).toEqual(resolveDocument(doc, lib));
  });

  it("resolves an edited document again", () => {
    const lib = freshLib();
    const doc = docWith(base);
    resolveDocumentCached(doc, lib);
    const edited: VectorDocument = { ...doc, layers: [{ ...doc.layers[0]!, children: [{ ...base, content: "new" }] }] };
    expect(resolveDocumentCached(edited, lib).layouts.get(base.id)!.lines[0]!.text).toBe("new");
  });

  it("resolves again when a font arrives", () => {
    const lib = new FontLibrary();
    const doc = docWith(base);
    expect(resolveDocumentCached(doc, lib).layouts.size).toBe(0);
    lib.add("f1", REGULAR);
    expect(resolveDocumentCached(doc, lib).layouts.size).toBe(1);
  });

  it("resolves again when the fallback font arrives, and with another library", () => {
    const lib = new FontLibrary();
    const fallbackFont = new FontLibrary();
    const doc = docWith(base);
    expect(resolveDocumentCached(doc, lib, { fallbackFont }).layouts.size).toBe(0);
    fallbackFont.add("fb", BOLD);
    expect(resolveDocumentCached(doc, lib, { fallbackFont }).layouts.size).toBe(1);
    expect(resolveDocumentCached(doc, lib).layouts.size).toBe(0);
    expect(resolveDocumentCached(doc, freshLib()).layouts.size).toBe(1);
  });
});
