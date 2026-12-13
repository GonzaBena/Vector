import { describe, it, expect } from "vitest";
import { rgb, cmyk, rgbToCmyk, cmykToRgb, convertColor, toCssColor } from "../src/color";

describe("color", () => {
  it("cmyk black -> rgb black", () => expect(cmykToRgb(cmyk(0,0,0,100))).toEqual(rgb(0,0,0)));
  it("rgb red -> cmyk", () => expect(rgbToCmyk(rgb(255,0,0))).toEqual(cmyk(0,100,100,0)));
  it("white", () => expect(rgbToCmyk(rgb(255,255,255))).toEqual(cmyk(0,0,0,0)));
  it("rgb black -> 100 K", () => expect(rgbToCmyk(rgb(0,0,0))).toEqual(cmyk(0,0,0,100)));
  it("keeps alpha", () => expect(rgbToCmyk(rgb(0,0,0,0.5)).a).toBe(0.5));
  it("rounds cmyk to 1 decimal", () => expect(rgbToCmyk(rgb(100,150,200))).toEqual(cmyk(50,25,0,21.6)));
  it("convertColor identity", () => { const c = cmyk(1,2,3,4); expect(convertColor(c,"cmyk")).toBe(c); });
  it("css", () => expect(toCssColor(cmyk(0,0,0,100,0.5))).toBe("rgba(0,0,0,0.5)"));
});
