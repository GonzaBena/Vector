import type { Box } from "../geometry/bounds";
import type { Segment, Subpath } from "../geometry/shapes";
import type { TextNode } from "../model/types";
import type { FontLibrary } from "./fonts";

export type TextLine = { text: string; start: number; x: number; baseline: number; width: number };
export type TextLayout = { lines: TextLine[]; fontSize: number; overflow: boolean; bounds: Box; outline: Subpath[] };

const MM_PER_PT = 25.4 / 72;
const EPS = 1e-9;

type Font = ReturnType<FontLibrary["match"]>["font"];

function measure(font: Font, text: string, sizeMm: number): number {
  const t = text.replace(/ +$/, "");
  return t === "" ? 0 : font.getAdvanceWidth(t, sizeMm);
}

type RawLine = { text: string; start: number };

function breakLines(font: Font, content: string, sizeMm: number, wrapWidth: number | null): RawLine[] {
  const out: RawLine[] = [];
  let paraStart = 0;
  for (const para of content.split("\n")) {
    if (wrapWidth === null || para === "") {
      out.push({ text: para, start: paraStart });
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
        if (measure(font, cand, sizeMm) <= wrapWidth + EPS) cur = cand;
        else {
          out.push({ text: cur, start: curStart });
          cur = word;
          curStart = wordStart;
        }
      }
      out.push({ text: cur, start: curStart });
    }
    paraStart += para.length + 1;
  }
  return out;
}

function build(node: TextNode, font: Font, content: string, sizePt: number) {
  const sizeMm = sizePt * MM_PER_PT;
  const scale = sizeMm / font.unitsPerEm;
  const box = node.mode === "box";
  const texts = breakLines(font, content, sizeMm, box ? node.width : null);
  const lines: TextLine[] = texts.map((raw, i) => {
    const text = raw.text.replace(/ +$/, "");
    const width = measure(font, text, sizeMm);
    let x = 0;
    if (node.align === "center") x = box ? (node.width - width) / 2 : -width / 2;
    else if (node.align === "right") x = box ? node.width - width : -width;
    return { text, start: raw.start, x, baseline: font.ascender * scale + i * node.lineHeight * sizeMm, width };
  });
  const height = (lines.length - 1) * node.lineHeight * sizeMm + (font.ascender - font.descender) * scale;
  const minX = Math.min(...lines.map((l) => l.x));
  const maxX = Math.max(...lines.map((l) => l.x + l.width));
  const bounds: Box = { x: minX, y: 0, width: maxX - minX, height };
  const fits = height <= node.height + EPS && lines.every((l) => l.width <= node.width + EPS);
  return { lines, bounds, fits, sizeMm };
}

function outlineOf(font: Font, lines: TextLine[], sizeMm: number): Subpath[] {
  const out: Subpath[] = [];
  for (const l of lines) {
    if (l.text === "") continue;
    const cmds = font.getPath(l.text, l.x, l.baseline, sizeMm).commands as Array<Record<string, number | string>>;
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
  return out;
}

export function layoutText(node: TextNode, content: string, fonts: FontLibrary): TextLayout {
  const { font } = fonts.match(node.font.family, node.font.weight, node.font.style);
  return layoutTextWithFont(node, content, font);
}

/** Internal helper so callers (resolveDocument) can pass an already-matched or fallback face. */
export function layoutTextWithFont(node: TextNode, content: string, font: Font): TextLayout {
  const finish = (sizePt: number, overflow: boolean, r: ReturnType<typeof build>): TextLayout => ({
    lines: r.lines,
    fontSize: sizePt,
    overflow,
    bounds: r.bounds,
    outline: outlineOf(font, r.lines, r.sizeMm),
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
