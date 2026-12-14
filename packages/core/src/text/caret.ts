import type { Box } from "../geometry/bounds";
import type { Point, TextNode } from "../model/types";
import type { FontLibrary } from "./fonts";
import { layoutText, type TextLine } from "./layout";

const MM_PER_PT = 25.4 / 72;

type Metrics = { lines: TextLine[]; top: (i: number) => number; height: number; pitch: number; advance: (line: TextLine, n: number) => number };

function metrics(node: TextNode, content: string, fonts: FontLibrary): Metrics {
  const layout = layoutText(node, content, fonts);
  const { font } = fonts.match(node.font.family, node.font.weight, node.font.style);
  const sizeMm = layout.fontSize * MM_PER_PT;
  const scale = sizeMm / font.unitsPerEm;
  return {
    lines: layout.lines,
    top: (i) => layout.lines[i]!.baseline - font.ascender * scale,
    height: (font.ascender - font.descender) * scale,
    pitch: node.lineHeight * sizeMm,
    // Untrimmed advance of the first n characters of the line's text.
    advance: (line, n) => (n <= 0 ? 0 : font.getAdvanceWidth(line.text.slice(0, n), sizeMm)),
  };
}

/** Index of the line holding `index`: the last line starting at or before it. */
function lineOf(lines: TextLine[], index: number): number {
  let found = 0;
  for (let i = 0; i < lines.length; i++) if (lines[i]!.start <= index) found = i;
  return found;
}

/** Caret position for a character index, in the text's local coordinates. */
export function caretRect(node: TextNode, content: string, fonts: FontLibrary, index: number): { x: number; top: number; height: number } {
  const m = metrics(node, content, fonts);
  const i = lineOf(m.lines, Math.max(0, index));
  const line = m.lines[i]!;
  return { x: line.x + m.advance(line, Math.min(index - line.start, line.text.length)), top: m.top(i), height: m.height };
}

/** Character index nearest to a point in the text's local coordinates. */
export function indexAtPoint(node: TextNode, content: string, fonts: FontLibrary, p: Point): number {
  const m = metrics(node, content, fonts);
  const top0 = m.top(0);
  const i = m.pitch > 0 ? Math.max(0, Math.min(m.lines.length - 1, Math.floor((p.y - top0) / m.pitch))) : 0;
  const line = m.lines[i]!;
  let best = 0;
  let bestDist = Infinity;
  for (let k = 0; k <= line.text.length; k++) {
    const code = line.text.charCodeAt(k);
    if (k < line.text.length && code >= 0xdc00 && code <= 0xdfff) continue; // inside a surrogate pair
    const d = Math.abs(p.x - (line.x + m.advance(line, k)));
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
    const e = Math.min(hi, line.start + line.text.length);
    if (s >= e) return;
    const x0 = line.x + m.advance(line, s - line.start);
    const x1 = line.x + m.advance(line, e - line.start);
    out.push({ x: x0, y: m.top(i), width: x1 - x0, height: m.height });
  });
  return out;
}
