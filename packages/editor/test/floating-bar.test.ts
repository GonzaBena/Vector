import { describe, expect, it } from "vitest";
import { fitCount, placeBar } from "../src/view/floating-bar";

const bar = { width: 300, height: 36 };
const stage = { width: 1000, height: 700 };
const at = (x: number, y: number, width = 100, height = 100) => ({ x, y, width, height });

describe("placeBar", () => {
  it("goes centered below the selection, 12 px away", () => {
    expect(placeBar(at(400, 200), bar, stage, null)).toEqual({ left: 300, top: 312, side: "below" });
  });
  it("goes above when it does not fit below", () => {
    expect(placeBar(at(400, 580), bar, stage, null)).toEqual({ left: 300, top: 532, side: "above" });
  });
  it("stays inside, at the bottom, when it fits on neither side", () => {
    expect(placeBar(at(400, 10, 100, 680), bar, stage, null)).toEqual({ left: 300, top: 656, side: "inside" });
  });
  it("never leaves through the sides", () => {
    expect(placeBar(at(0, 200), bar, stage, null)!.left).toBe(8);
    expect(placeBar(at(900, 200), bar, stage, null)!.left).toBe(692);
  });
  it("is null with the selection out of view, unless pinned", () => {
    expect(placeBar(at(-300, 200), bar, stage, null)).toBeNull();
    expect(placeBar(at(400, 900), bar, stage, null)).toBeNull();
    expect(placeBar(at(-300, 200), bar, stage, { x: 50, y: 60 })).toEqual({ left: 50, top: 60, side: "pinned" });
  });
  it("keeps a pinned bar within the stage", () => {
    expect(placeBar(at(400, 200), bar, stage, { x: 5000, y: 5000 })).toEqual({ left: 692, top: 656, side: "pinned" });
  });
  it("starts at the margin when the stage is narrower than the bar", () => {
    expect(placeBar(at(50, 200), bar, { width: 200, height: 700 }, null)!.left).toBe(8);
  });
});

describe("fitCount", () => {
  it("keeps room for the overflow button", () => {
    expect(fitCount([100, 100, 100], 30, 330)).toBe(3);
    expect(fitCount([100, 100, 100], 30, 329)).toBe(2);
    expect(fitCount([100], 30, 50)).toBe(0);
  });
});
