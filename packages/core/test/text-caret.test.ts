import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createText } from "../src/model/factory";
import { FontLibrary } from "../src/text/fonts";
import { layoutText } from "../src/text/layout";
import { caretRect, indexAtPoint, selectionRects } from "../src/text/caret";

const lib = new FontLibrary();
lib.add("f1", new Uint8Array(readFileSync(fileURLToPath(new URL("./fixtures/fonts/NotoSans-Regular.ttf", import.meta.url)))));
const node = (extra = {}) => {
  const n = createText({ mode: "box", width: 100, height: 100, ...extra } as never);
  n.font = { ...n.font, size: 12 };
  return n;
};
// narrow enough that "ab cd" wraps after "ab"
const wrapped = () => {
  const n = node();
  const one = layoutText({ ...n, mode: "point" } as never, "ab cd", lib).lines[0]!.width;
  n.width = one * 0.7;
  return n;
};

describe("text caret", () => {
  it("TextLine.start", () => {
    const l = layoutText(wrapped(), "ab cd", lib);
    expect(l.lines.map((x) => x.text)).toEqual(["ab", "cd"]);
    expect(l.lines.map((x) => x.start)).toEqual([0, 3]);
  });
  it("caretRect at start and end of a line", () => {
    const n = wrapped();
    const l = layoutText(n, "ab cd", lib);
    expect(caretRect(n, "ab cd", lib, 0).x).toBeCloseTo(l.lines[0]!.x, 9);
    const end = caretRect(n, "ab cd", lib, 2);
    expect(end.x).toBeCloseTo(l.lines[0]!.x + l.lines[0]!.width, 9);
    expect(end.height).toBeGreaterThan(0);
    expect(caretRect(n, "ab cd", lib, 3).top).toBeGreaterThan(end.top);
  });
  it("indexAtPoint", () => {
    const n = wrapped();
    const l = layoutText(n, "ab cd", lib);
    const y0 = caretRect(n, "ab cd", lib, 0);
    expect(indexAtPoint(n, "ab cd", lib, { x: l.lines[0]!.x + l.lines[0]!.width + 5, y: y0.top + y0.height / 2 })).toBe(2);
    expect(indexAtPoint(n, "ab cd", lib, { x: -50, y: y0.top + y0.height / 2 })).toBe(0);
    const y1 = caretRect(n, "ab cd", lib, 3);
    expect(indexAtPoint(n, "ab cd", lib, { x: 1000, y: y1.top + 1 })).toBe(5);
  });
  it("selectionRects", () => {
    const n = wrapped();
    expect(selectionRects(n, "ab cd", lib, 0, 5)).toHaveLength(2);
    expect(selectionRects(n, "ab cd", lib, 0, 2)).toHaveLength(1);
    expect(selectionRects(n, "ab cd", lib, 2, 2)).toHaveLength(0);
  });
  it("counts trailing spaces", () => {
    const n = node();
    const a = caretRect(n, "ab", lib, 2).x;
    const b = caretRect(n, "ab ", lib, 3).x;
    expect(b).toBeGreaterThan(a);
    expect(indexAtPoint(n, "ab ", lib, { x: 1000, y: 1 })).toBe(3);
    const r = selectionRects(n, "ab ", lib, 2, 3);
    expect(r).toHaveLength(1);
    expect(r[0]!.width).toBeCloseTo(b - a, 9);
  });
  it("wrapped line keeps its trailing space; the next line starts at its own start", () => {
    const n = wrapped();
    const l = layoutText(n, "ab cd", lib);
    const afterSpace = caretRect(n, "ab cd", lib, 3);
    expect(afterSpace.top).toBeGreaterThan(caretRect(n, "ab cd", lib, 0).top);
    expect(afterSpace.x).toBeCloseTo(l.lines[1]!.x, 9);
    // far right of line 1 lands at the end of its text (before the separator), not at the next line
    expect(indexAtPoint(n, "ab cd", lib, { x: 1000, y: caretRect(n, "ab cd", lib, 0).top + 1 })).toBe(2);
  });

  it("handles vertical alignment and paragraph spacing for caret and hit-testing", () => {
    const n = node({ height: 80, verticalAlign: "bottom", paragraphSpacing: 1.5 });
    const c0 = caretRect(n, "uno\ndos", lib, 0);
    const c1 = caretRect(n, "uno\ndos", lib, 4);
    expect(c1.top + c1.height).toBeCloseTo(80, 6);
    expect(c1.top - c0.top).toBeCloseTo((n.lineHeight + 1.5) * 12 * (25.4 / 72), 6);
    expect(indexAtPoint(n, "uno\ndos", lib, { x: c0.x, y: c0.top + c0.height / 2 })).toBe(0);
    expect(indexAtPoint(n, "uno\ndos", lib, { x: c1.x, y: c1.top + c1.height / 2 })).toBe(4);
  });

  it("handles letterSpacing, justify and textTransform consistently in caret and selection", () => {
    const wide = node({ letterSpacing: 0.3 });
    const l = layoutText(wide, "abc", lib);
    const c1 = caretRect(wide, "abc", lib, 1);
    const c3 = caretRect(wide, "abc", lib, 3);
    expect(c3.x).toBeCloseTo(l.lines[0]!.x + l.lines[0]!.width, 6);
    expect(c1.x).toBeGreaterThan(0);
    expect(c1.x).toBeLessThan(c3.x);
    const sel = selectionRects(wide, "abc", lib, 0, 3);
    expect(sel[0]!.width).toBeCloseTo(l.lines[0]!.width, 6);

    const just = node({ width: 25, align: "justify", overflow: "visible" });
    const jl = layoutText(just, "uno dos tres cuatro", lib);
    expect(jl.lines[0]!.width).toBeCloseTo(25, 6);
    const endOfLine0 = caretRect(just, "uno dos tres cuatro", lib, jl.lines[0]!.text.length);
    expect(endOfLine0.x).toBeCloseTo(25, 6);

    const upper = node({ textTransform: "uppercase" });
    const ul = layoutText(upper, "hola", lib);
    expect(caretRect(upper, "hola", lib, 4).x).toBeCloseTo(ul.lines[0]!.width, 6);
  });
});
