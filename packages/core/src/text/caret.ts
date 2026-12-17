import type { Box } from "../geometry/bounds";
import type { Point, TextNode } from "../model/types";
import type { FontLibrary } from "./fonts";
import { applyTextTransform, layoutText, measureTextRun, shapeGlyphs, shapingOf, type TextLine } from "./layout";

const MM_PER_PT = 25.4 / 72;

type Metrics = {
  lines: TextLine[];
  raw: string[];
  top: (i: number) => number;
  height: number;
  advance: (i: number, n: number) => number;
};

function metrics(node: TextNode, content: string, fonts: FontLibrary): Metrics {
  const layout = layoutText(node, content, fonts);
  const { font } = fonts.match(node.font.family, node.font.weight, node.font.style);
  const sizeMm = layout.fontSize * MM_PER_PT;
  const scale = sizeMm / font.unitsPerEm;
  const shaping = shapingOf(node);
  const letterMm = shaping.letterSpacing * sizeMm;
  const transformed = applyTextTransform(content, node.textTransform);
  // layout trims trailing spaces from each line; the caret works on the untrimmed text. A line runs up
  // to the separator (one space or newline) before the next line, so trailing spaces belong to it.
  const raw = layout.lines.map((l, i) => {
    const next = layout.lines[i + 1];
    return transformed.slice(l.start, next ? next.start - 1 : transformed.length);
  });
  return {
    lines: layout.lines,
    raw,
    top: (i) => layout.lines[i]!.baseline - font.ascender * scale,
    height: (font.ascender - font.descender) * scale,
    // Advance of the first n characters of the line's untrimmed text.
    advance: (i, n) => {
      if (n <= 0) return 0;
      const full = raw[i]!;
      const extraSpace = layout.lines[i]!.extraSpace ?? 0;
      if (n >= full.length) return measureTextRun(font, full, sizeMm, shaping, extraSpace);
      const prefix = full.slice(0, n);
      const w = measureTextRun(font, prefix, sizeMm, shaping, extraSpace);
      if (letterMm === 0) return w;
      // Place the caret centered inside the inter-character gap, unless `n` splits a ligature.
      const totalGlyphs = shapeGlyphs(font, full, shaping.ligatures).length;
      const splitGlyphs =
        shapeGlyphs(font, prefix, shaping.ligatures).length +
        shapeGlyphs(font, full.slice(n), shaping.ligatures).length;
      return splitGlyphs === totalGlyphs ? w + letterMm / 2 : w;
    },
  };
}

/** Index of the line holding `index`: the last line starting at or before it. */
function lineOf(lines: TextLine[], index: number): number {
  let found = 0;
  for (let i = 0; i < lines.length; i++) if (lines[i]!.start <= index) found = i;
  return found;
}

/** Index of the line vertically nearest to `y` (handles variable line/paragraph spacing and vertical alignment). */
function lineAtY(m: Metrics, y: number): number {
  let best = 0;
  let bestDist = Infinity;
  for (let i = 0; i < m.lines.length; i++) {
    const mid = m.top(i) + m.height / 2;
    const d = Math.abs(y - mid);
    if (d < bestDist) {
      bestDist = d;
      best = i;
    }
  }
  return best;
}

/** Caret position for a character index, in the text's local coordinates. */
export function caretRect(node: TextNode, content: string, fonts: FontLibrary, index: number): { x: number; top: number; height: number } {
  const m = metrics(node, content, fonts);
  const i = lineOf(m.lines, Math.max(0, index));
  const line = m.lines[i]!;
  return { x: line.x + m.advance(i, Math.min(index - line.start, m.raw[i]!.length)), top: m.top(i), height: m.height };
}

/** Character index nearest to a point in the text's local coordinates. */
export function indexAtPoint(node: TextNode, content: string, fonts: FontLibrary, p: Point): number {
  const m = metrics(node, content, fonts);
  const i = lineAtY(m, p.y);
  const line = m.lines[i]!;
  const rawText = m.raw[i]!;
  let best = 0;
  let bestDist = Infinity;
  for (let k = 0; k <= rawText.length; k++) {
    const code = rawText.charCodeAt(k);
    if (k < rawText.length && code >= 0xdc00 && code <= 0xdfff) continue; // inside a surrogate pair
    const d = Math.abs(p.x - (line.x + m.advance(i, k)));
    if (d < bestDist) {
      bestDist = d;
      best = k;
    }
  }
  return line.start + best;
}

/** One rectangle per line touched by the selection [start, end). */
export function selectionRects(node: TextNode, content: string, fonts: FontLibrary, start: number, end: number): Box[] {
  const lo = Math.min(start, end);
  const hi = Math.max(start, end);
  const m = metrics(node, content, fonts);
  const out: Box[] = [];
  m.lines.forEach((line, i) => {
    const s = Math.max(lo, line.start);
    const e = Math.min(hi, line.start + m.raw[i]!.length);
    if (s >= e) return;
    const x0 = line.x + m.advance(i, s - line.start);
    const x1 = line.x + m.advance(i, e - line.start);
    out.push({ x: x0, y: m.top(i), width: x1 - x0, height: m.height });
  });
  return out;
}
