import type { Box } from "../geometry/bounds";
import type { Segment, Subpath } from "../geometry/shapes";
import type { TextNode, TextTransform } from "../model/types";
import type { FontLibrary } from "./fonts";

export type TextLine = {
  text: string;
  start: number;
  x: number;
  baseline: number;
  width: number;
  /** Extra spacing (mm) added to each space character on justified lines (omitted when 0). */
  extraSpace?: number;
};
export type TextLayout = { lines: TextLine[]; fontSize: number; overflow: boolean; bounds: Box; outline: Subpath[] };

export type TextShaping = {
  letterSpacing: number;
  wordSpacing: number;
  kerning: boolean;
  ligatures: boolean;
};

const MM_PER_PT = 25.4 / 72;
const EPS = 1e-9;

type Font = ReturnType<FontLibrary["match"]>["font"];
type Glyph = ReturnType<Font["stringToGlyphs"]>[number];

/** Normalizes shaping properties of a `TextNode` with backwards-compatible defaults. */
export function shapingOf(node: TextNode): TextShaping {
  return {
    letterSpacing: node.letterSpacing ?? 0,
    wordSpacing: node.wordSpacing ?? 0,
    kerning: node.kerning ?? true,
    ligatures: node.ligatures ?? true,
  };
}

/** Applies a non-destructive text case transformation. */
export function applyTextTransform(content: string, transform?: TextTransform): string {
  switch (transform) {
    case "uppercase":
      return content.toUpperCase();
    case "lowercase":
      return content.toLowerCase();
    case "capitalize":
      return content
        .toLowerCase()
        .replace(/(^|[\s\-/(["'«¿¡])(\p{L})/gu, (_, sep: string, ch: string) => sep + ch.toUpperCase());
    default:
      return content;
  }
}

/** Shapes the whole `text`, explicitly passing feature flags to avoid opentype.js default-array quirk. */
function shapeWhole(font: Font, text: string, ligatures: boolean): Glyph[] {
  return font.stringToGlyphs(text, { features: { liga: ligatures, rlig: ligatures } });
}

/**
 * Text whose words shape the same alone as in a sentence: Latin, Greek, Cyrillic, punctuation and
 * symbols. Arabic and Thai, combining marks and variation selectors may depend on what is around.
 */
const WORD_BY_WORD = /^[\u0000-\u02ff\u0370-\u0482\u048a-\u052f\u1e00-\u1fff\u2010-\u2027\u2030-\u205e\u20a0-\u20cf\u2100-\u2bff]*$/;

/** Words kept per face and ligature setting; past it the cache starts over. */
const WORD_CACHE_MAX = 5_000;
type WordCache = { space: Glyph; words: Map<string, Glyph[]> };
const wordCaches = new WeakMap<Font, { on?: WordCache; off?: WordCache }>();

function wordCacheOf(font: Font, ligatures: boolean): WordCache {
  let both = wordCaches.get(font);
  if (!both) wordCaches.set(font, (both = {}));
  return (both[ligatures ? "on" : "off"] ??= { space: shapeWhole(font, " ", ligatures)[0]!, words: new Map() });
}

/**
 * Shapes `text` into OpenType glyphs. Shaping is by far the slowest part of a layout, and breaking
 * lines or shrinking asks for the same words over and over: each word is shaped once per face.
 */
export function shapeGlyphs(font: Font, text: string, ligatures: boolean): Glyph[] {
  if (text === "") return [];
  if (text.length === 1 || !WORD_BY_WORD.test(text)) return shapeWhole(font, text, ligatures);
  const { space, words } = wordCacheOf(font, ligatures);
  const out: Glyph[] = [];
  const parts = text.split(" ");
  for (let i = 0; i < parts.length; i++) {
    const word = parts[i]!;
    if (i > 0) out.push(space);
    if (word === "") continue;
    let glyphs = words.get(word);
    if (!glyphs) {
      // With a space after it: opentype.js skips some substitutions on a text of a single character.
      glyphs = shapeWhole(font, `${word} `, ligatures).slice(0, -1);
      if (words.size >= WORD_CACHE_MAX) words.clear();
      words.set(word, glyphs);
    }
    for (const g of glyphs) out.push(g);
  }
  return out;
}

function forEachPositionedGlyph(
  font: Font,
  text: string,
  x0: number,
  sizeMm: number,
  shaping: TextShaping,
  extraSpaceMm: number,
  visit?: (glyph: Glyph, x: number) => void,
): number {
  const glyphs = shapeGlyphs(font, text, shaping.ligatures);
  if (glyphs.length === 0) return x0;
  const scale = sizeMm / font.unitsPerEm;
  const letterMm = shaping.letterSpacing * sizeMm;
  const wordMm = shaping.wordSpacing * sizeMm;
  const spaceIdx = font.charToGlyphIndex(" ");
  let x = x0;
  for (let i = 0; i < glyphs.length; i++) {
    const g = glyphs[i]!;
    visit?.(g, x);
    x += (g.advanceWidth ?? 0) * scale;
    if (spaceIdx > 0 && g.index === spaceIdx) x += wordMm + extraSpaceMm;
    if (i < glyphs.length - 1) {
      if (shaping.kerning) x += font.getKerningValue(g, glyphs[i + 1]!) * scale;
      x += letterMm;
    }
  }
  return x;
}

/** Measures an untrimmed run of text in mm with full shaping (kerning, ligatures, letter/word spacing, justify gap). */
export function measureTextRun(
  font: Font,
  text: string,
  sizeMm: number,
  shaping: TextShaping,
  extraSpaceMm = 0,
): number {
  if (text === "") return 0;
  return forEachPositionedGlyph(font, text, 0, sizeMm, shaping, extraSpaceMm);
}

function measure(font: Font, text: string, sizeMm: number, shaping: TextShaping): number {
  const t = text.replace(/ +$/, "");
  return t === "" ? 0 : Math.max(0, measureTextRun(font, t, sizeMm, shaping, 0));
}

function countSpaces(text: string): number {
  let n = 0;
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 32) n++;
  return n;
}

type RawLine = { text: string; start: number; paragraph: number; isParagraphEnd: boolean };

function breakLines(font: Font, content: string, sizeMm: number, wrapWidth: number | null, shaping: TextShaping): RawLine[] {
  const out: RawLine[] = [];
  let paraStart = 0;
  const paras = content.split("\n");
  for (let p = 0; p < paras.length; p++) {
    const para = paras[p]!;
    if (wrapWidth === null || para === "") {
      out.push({ text: para, start: paraStart, paragraph: p, isParagraphEnd: true });
    } else {
      let cur = "";
      let curStart = paraStart;
      let have = false;
      let pos = paraStart;
      for (const word of para.split(" ")) {
        const wordStart = pos;
        pos += word.length + 1;
        if (!have) {
          cur = word;
          curStart = wordStart;
          have = true;
          continue;
        }
        const cand = cur + " " + word;
        if (measure(font, cand, sizeMm, shaping) <= wrapWidth + EPS) cur = cand;
        else {
          out.push({ text: cur, start: curStart, paragraph: p, isParagraphEnd: false });
          cur = word;
          curStart = wordStart;
        }
      }
      out.push({ text: cur, start: curStart, paragraph: p, isParagraphEnd: true });
    }
    paraStart += para.length + 1;
  }
  return out;
}

function build(node: TextNode, font: Font, rawContent: string, sizePt: number) {
  const content = applyTextTransform(rawContent, node.textTransform);
  const sizeMm = sizePt * MM_PER_PT;
  const scale = sizeMm / font.unitsPerEm;
  const box = node.mode === "box";
  const shaping = shapingOf(node);
  const texts = breakLines(font, content, sizeMm, box ? node.width : null, shaping);
  const lineStep = node.lineHeight * sizeMm;
  const paraGap = (node.paragraphSpacing ?? 0) * sizeMm;
  const lastParagraph = texts[texts.length - 1]!.paragraph;
  const height = (texts.length - 1) * lineStep + lastParagraph * paraGap + (font.ascender - font.descender) * scale;

  const verticalAlign = node.verticalAlign ?? "top";
  let offsetY = 0;
  if (verticalAlign === "middle") offsetY = box ? (node.height - height) / 2 : -height / 2;
  else if (verticalAlign === "bottom") offsetY = box ? node.height - height : -height;

  const lines: TextLine[] = texts.map((raw, i) => {
    const text = raw.text.replace(/ +$/, "");
    let width = measure(font, text, sizeMm, shaping);
    let extraSpace = 0;
    let x = 0;
    if (node.align === "justify" && box && !raw.isParagraphEnd) {
      const spaces = countSpaces(text);
      if (spaces > 0 && width < node.width) {
        extraSpace = (node.width - width) / spaces;
        width = node.width;
      }
    } else if (node.align === "center") {
      x = box ? (node.width - width) / 2 : -width / 2;
    } else if (node.align === "right") {
      x = box ? node.width - width : -width;
    }
    const baseline = offsetY + font.ascender * scale + i * lineStep + raw.paragraph * paraGap;
    return extraSpace > 0 ? { text, start: raw.start, x, baseline, width, extraSpace } : { text, start: raw.start, x, baseline, width };
  });

  const minX = Math.min(...lines.map((l) => l.x));
  const maxX = Math.max(...lines.map((l) => l.x + l.width));
  const bounds: Box = { x: minX, y: offsetY, width: Math.max(0, maxX - minX), height };
  const fits = height <= node.height + EPS && lines.every((l) => l.width <= node.width + EPS);
  return { lines, bounds, fits, sizeMm, shaping };
}

function appendCommands(out: Subpath[], cmds: Array<Record<string, number | string>>): void {
  let cur: Subpath | null = null;
  let cx = 0;
  let cy = 0;
  const push = (s: Segment) => cur?.push(s);
  for (const c of cmds) {
    const x = c["x"] as number;
    const y = c["y"] as number;
    switch (c["type"]) {
      case "M":
        cur = [];
        out.push(cur);
        push({ type: "M", x, y });
        break;
      case "L":
        push({ type: "L", x, y });
        break;
      case "C":
        push({ type: "C", x1: c["x1"] as number, y1: c["y1"] as number, x2: c["x2"] as number, y2: c["y2"] as number, x, y });
        break;
      case "Q": {
        const qx = c["x1"] as number;
        const qy = c["y1"] as number;
        push({
          type: "C",
          x1: cx + (2 / 3) * (qx - cx),
          y1: cy + (2 / 3) * (qy - cy),
          x2: x + (2 / 3) * (qx - x),
          y2: y + (2 / 3) * (qy - y),
          x,
          y,
        });
        break;
      }
      case "Z":
        push({ type: "Z" });
        break;
    }
    if (c["type"] !== "Z") {
      cx = x;
      cy = y;
    }
  }
}

function pushDecorationRect(out: Subpath[], x: number, y: number, w: number, h: number, reverseWinding: boolean): void {
  if (w <= 0 || h <= 0) return;
  if (reverseWinding) {
    out.push([
      { type: "M", x, y },
      { type: "L", x, y: y + h },
      { type: "L", x: x + w, y: y + h },
      { type: "L", x: x + w, y },
      { type: "Z" },
    ]);
  } else {
    out.push([
      { type: "M", x, y },
      { type: "L", x: x + w, y },
      { type: "L", x: x + w, y: y + h },
      { type: "L", x, y: y + h },
      { type: "Z" },
    ]);
  }
}

function outlineOf(font: Font, lines: TextLine[], sizeMm: number, shaping: TextShaping, node: TextNode): Subpath[] {
  const out: Subpath[] = [];
  const scale = sizeMm / font.unitsPerEm;
  const reverseWinding = Boolean(font.tables["cff"]);
  const post = font.tables["post"] as { underlinePosition?: number; underlineThickness?: number } | undefined;
  const os2 = font.tables["os2"] as { yStrikeoutPosition?: number; yStrikeoutSize?: number } | undefined;
  const ulPos = typeof post?.underlinePosition === "number" && post.underlinePosition !== 0 ? post.underlinePosition : -Math.round(font.unitsPerEm * 0.1);
  const ulThick = post?.underlineThickness && post.underlineThickness > 0 ? post.underlineThickness : Math.round(font.unitsPerEm * 0.05);
  const stPos = typeof os2?.yStrikeoutPosition === "number" && os2.yStrikeoutPosition !== 0 ? os2.yStrikeoutPosition : Math.round(font.unitsPerEm * 0.3);
  const stThick = os2?.yStrikeoutSize && os2.yStrikeoutSize > 0 ? os2.yStrikeoutSize : Math.round(font.unitsPerEm * 0.05);

  for (const l of lines) {
    if (l.text === "") continue;
    forEachPositionedGlyph(font, l.text, l.x, sizeMm, shaping, l.extraSpace ?? 0, (glyph, gx) => {
      const cmds = glyph.getPath(gx, l.baseline, sizeMm, undefined, font).commands as Array<Record<string, number | string>>;
      if (cmds.length > 0) appendCommands(out, cmds);
    });
    if (node.underline && l.width > 0) {
      pushDecorationRect(out, l.x, l.baseline - ulPos * scale, l.width, ulThick * scale, reverseWinding);
    }
    if (node.strikethrough && l.width > 0) {
      pushDecorationRect(out, l.x, l.baseline - stPos * scale, l.width, stThick * scale, reverseWinding);
    }
  }
  return out;
}

export function layoutText(node: TextNode, content: string, fonts: FontLibrary): TextLayout {
  const { font } = fonts.match(node.font.family, node.font.weight, node.font.style);
  return layoutTextWithFont(node, content, font);
}

/** Characters of laid out text kept per font face; the least recently used layouts go first. */
export const LAYOUT_CACHE_MAX_CHARS = 20_000;

type LayoutCache = { entries: Map<string, { layout: TextLayout; chars: number }>; chars: number };
/** Keyed by the parsed face, so a replaced font starts over and its layouts are collected with it. */
const layoutCaches = new WeakMap<Font, LayoutCache>();

/** Everything a layout depends on. Drops what is known not to matter, so a new text property is in by default. */
function layoutKey(node: TextNode, content: string): string {
  const { id, name, visible, locked, opacity, transform, style, effects, bindings, content: _raw, ...shape } = node;
  return JSON.stringify([content, shape]);
}

/**
 * Internal helper so callers (resolveDocument) can pass an already-matched or fallback face.
 * Layouts are cached and shared between calls: treat them as read-only.
 */
export function layoutTextWithFont(node: TextNode, content: string, font: Font): TextLayout {
  let cache = layoutCaches.get(font);
  if (!cache) layoutCaches.set(font, (cache = { entries: new Map(), chars: 0 }));
  const { entries } = cache;
  const key = layoutKey(node, content);
  const hit = entries.get(key);
  if (hit) {
    // Map keeps insertion order: re-inserting makes it the most recently used.
    entries.delete(key);
    entries.set(key, hit);
    return hit.layout;
  }
  const layout = computeLayout(node, content, font);
  const chars = Math.max(1, content.length);
  entries.set(key, { layout, chars });
  cache.chars += chars;
  for (const [k, e] of entries) {
    if (cache.chars <= LAYOUT_CACHE_MAX_CHARS || k === key) break;
    entries.delete(k);
    cache.chars -= e.chars;
  }
  return layout;
}

function computeLayout(node: TextNode, content: string, font: Font): TextLayout {
  const finish = (sizePt: number, overflow: boolean, r: ReturnType<typeof build>): TextLayout => ({
    lines: r.lines,
    fontSize: sizePt,
    overflow,
    bounds: r.bounds,
    outline: outlineOf(font, r.lines, r.sizeMm, r.shaping, node),
  });

  const base = build(node, font, content, node.font.size);
  if (node.mode !== "box") return finish(node.font.size, false, base);
  if (base.fits) return finish(node.font.size, false, base);
  if (node.overflow !== "shrink") return finish(node.font.size, true, base);

  // Binary search in integer tenths of a point.
  let lo = 10; // 1.0 pt
  let hi = Math.floor(node.font.size * 10 - 1e-9); // largest tenth strictly below font.size (base did not fit)
  if (hi < lo) return finish(node.font.size, true, base); // font.size <= 1pt: never enlarge
  const atLo = build(node, font, content, 1);
  if (!atLo.fits) return finish(1, true, atLo);
  let best = atLo;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const r = build(node, font, content, mid / 10);
    if (r.fits) {
      lo = mid;
      best = r;
    } else hi = mid - 1;
  }
  if (lo === 10) best = atLo;
  return finish(lo / 10, false, best);
}
