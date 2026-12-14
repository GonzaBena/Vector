import { describe, expect, it } from "vitest";
import { fromTransform, type Matrix } from "@vector/core";
import { handleCursor, resizeCursor, ROTATE_CURSOR } from "../src/view/cursors";

const rotated = (deg: number): Matrix => fromTransform({ x: 0, y: 0, rotation: deg, scaleX: 1, scaleY: 1 });

describe("resizeCursor: the closest of the four resize keywords (45° sectors, y-down screen)", () => {
  it("maps an on-screen direction to its keyword, both ways along the axis", () => {
    expect(resizeCursor(0)).toBe("ew-resize");
    expect(resizeCursor(180)).toBe("ew-resize");
    expect(resizeCursor(45)).toBe("nwse-resize");
    expect(resizeCursor(-135)).toBe("nwse-resize");
    expect(resizeCursor(90)).toBe("ns-resize");
    expect(resizeCursor(-90)).toBe("ns-resize");
    expect(resizeCursor(135)).toBe("nesw-resize");
    expect(resizeCursor(-45)).toBe("nesw-resize");
  });

  it("the sector boundaries are 22,5° either side", () => {
    expect(resizeCursor(20)).toBe("ew-resize");
    expect(resizeCursor(25)).toBe("nwse-resize");
    expect(resizeCursor(-20)).toBe("ew-resize");
    expect(resizeCursor(-25)).toBe("nesw-resize");
    expect(resizeCursor(380)).toBe("ew-resize");
  });
});

describe("handleCursor: a handle's direction on screen through the selection's matrix", () => {
  it("unrotated: e is ew, se is nwse, n is ns, ne is nesw", () => {
    const m = rotated(0);
    expect(handleCursor("e", m)).toBe("ew-resize");
    expect(handleCursor("w", m)).toBe("ew-resize");
    expect(handleCursor("se", m)).toBe("nwse-resize");
    expect(handleCursor("nw", m)).toBe("nwse-resize");
    expect(handleCursor("n", m)).toBe("ns-resize");
    expect(handleCursor("ne", m)).toBe("nesw-resize");
    expect(handleCursor("sw", m)).toBe("nesw-resize");
  });

  it("follows the rotation: 20° on e is ew, 60° on e is nwse, 90° on n is ew", () => {
    expect(handleCursor("e", rotated(20))).toBe("ew-resize");
    expect(handleCursor("e", rotated(60))).toBe("nwse-resize");
    expect(handleCursor("n", rotated(90))).toBe("ew-resize");
    expect(handleCursor("se", rotated(45))).toBe("ns-resize");
  });

  it("30° is nearer 45° than 0°: e at 30° is already nwse", () => {
    expect(handleCursor("e", rotated(30))).toBe("nwse-resize");
  });

  it("a mirrored matrix gives the right diagonal (se sits bottom-left on screen)", () => {
    const flipX: Matrix = [-1, 0, 0, 1, 0, 0];
    expect(handleCursor("se", flipX)).toBe("nesw-resize");
    expect(handleCursor("ne", flipX)).toBe("nwse-resize");
    expect(handleCursor("e", flipX)).toBe("ew-resize");
    const flipY: Matrix = [1, 0, 0, -1, 0, 0];
    expect(handleCursor("se", flipY)).toBe("nesw-resize");
  });

  it("a non-uniform scale doesn't skew the corners off the diagonal", () => {
    expect(handleCursor("se", [10, 0, 0, 0.1, 0, 0])).toBe("nwse-resize");
  });

  it("a degenerate axis falls back to the screen's", () => {
    expect(handleCursor("se", [1, 0, 0, 0, 0, 0])).toBe("nwse-resize");
    expect(handleCursor("n", [0, 0, 0, 0, 0, 0])).toBe("ns-resize");
  });
});

describe("ROTATE_CURSOR", () => {
  it("is an inline SVG with its hotspot at the center and a crosshair fallback", () => {
    expect(ROTATE_CURSOR).toMatch(/^url\("data:image\/svg\+xml,.+"\) 12 12, crosshair$/);
    const svg = decodeURIComponent(/data:image\/svg\+xml,(.+)"\)/.exec(ROTATE_CURSOR)![1]!);
    expect(svg).toContain('width="24"');
    expect(svg).toContain("#fff");
  });
});
