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
});
