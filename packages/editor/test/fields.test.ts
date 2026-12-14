import { describe, expect, it } from "vitest";
import {
  formatDeg,
  formatMm,
  formatPercent,
  parseChannel,
  parseDeg,
  parseHex,
  parseMm,
  parsePercent,
} from "../src/ui/fields";

describe("parseMm (Review Focus 4)", () => {
  it("accepts a decimal comma or point, spaces and an optional mm suffix", () => {
    expect(parseMm("12,5")).toBe(12.5);
    expect(parseMm("12.5")).toBe(12.5);
    expect(parseMm("  7 mm")).toBe(7);
    expect(parseMm("7mm")).toBe(7);
    expect(parseMm("7 MM ")).toBe(7);
    expect(parseMm(",5")).toBe(0.5);
    expect(parseMm("-3")).toBe(-3);
  });

  it("rejects empty, text, NaN, infinity and values beyond 10000", () => {
    expect(parseMm("abc")).toBeNull();
    expect(parseMm("")).toBeNull();
    expect(parseMm("   ")).toBeNull();
    expect(parseMm("mm")).toBeNull();
    expect(parseMm("NaN")).toBeNull();
    expect(parseMm("Infinity")).toBeNull();
    expect(parseMm("1e9")).toBeNull();
    expect(parseMm("10001")).toBeNull();
    expect(parseMm("-10001")).toBeNull();
    expect(parseMm("10000")).toBe(10000);
    expect(parseMm("1,2,3")).toBeNull();
    expect(parseMm("12 °")).toBeNull();
  });

  it("formatMm gives two decimals with a comma and the unit", () => {
    expect(formatMm(70)).toBe("70,00 mm");
    expect(formatMm(12.345)).toBe("12,35 mm");
    expect(formatMm(-0.001)).toBe("0,00 mm");
  });
});

describe("parseDeg / formatDeg", () => {
  it("accepts a comma or point and an optional ° suffix", () => {
    expect(parseDeg("12,5")).toBe(12.5);
    expect(parseDeg("12.5°")).toBe(12.5);
    expect(parseDeg(" -30 ° ")).toBe(-30);
    expect(parseDeg("abc")).toBeNull();
    expect(parseDeg("")).toBeNull();
    expect(parseDeg("1e9")).toBeNull();
    expect(parseDeg("5 mm")).toBeNull();
  });

  it("formatDeg gives at most one decimal with a comma", () => {
    expect(formatDeg(12.5)).toBe("12,5°");
    expect(formatDeg(12.54)).toBe("12,5°");
    expect(formatDeg(90)).toBe("90°");
    expect(formatDeg(-0.01)).toBe("0°");
  });
});

describe("parsePercent / formatPercent", () => {
  it("accepts 0 to 100 with an optional % suffix", () => {
    expect(parsePercent("50")).toBe(50);
    expect(parsePercent("50 %")).toBe(50);
    expect(parsePercent("12,5%")).toBe(12.5);
    expect(parsePercent("0")).toBe(0);
    expect(parsePercent("100")).toBe(100);
    expect(parsePercent("101")).toBeNull();
    expect(parsePercent("-1")).toBeNull();
    expect(parsePercent("")).toBeNull();
    expect(parsePercent("mucho")).toBeNull();
  });

  it("formatPercent rounds to whole percent", () => {
    expect(formatPercent(100)).toBe("100%");
    expect(formatPercent(33.333)).toBe("33%");
  });
});

describe("parseChannel / parseHex", () => {
  it("parseChannel takes a percent with or without its channel letter", () => {
    expect(parseChannel("80", "M")).toBe(80);
    expect(parseChannel("M 80", "M")).toBe(80);
    expect(parseChannel("m80", "M")).toBe(80);
    expect(parseChannel("C 80", "M")).toBeNull();
    expect(parseChannel("120", "M")).toBeNull();
  });

  it("parseHex takes #rrggbb or #rgb, with or without #", () => {
    expect(parseHex("#ff8000")).toEqual({ r: 255, g: 128, b: 0 });
    expect(parseHex(" FF8000 ")).toEqual({ r: 255, g: 128, b: 0 });
    expect(parseHex("#f80")).toEqual({ r: 255, g: 136, b: 0 });
    expect(parseHex("#ff80")).toBeNull();
    expect(parseHex("rojo")).toBeNull();
    expect(parseHex("")).toBeNull();
  });
});
