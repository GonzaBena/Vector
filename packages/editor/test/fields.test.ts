import { describe, expect, it } from "vitest";
import {
  angle,
  channel,
  formatChannel,
  formatDeg,
  formatLength,
  formatPercent,
  keepAllowed,
  length,
  parseChannel,
  parseDeg,
  parseHex,
  parseLength,
  parsePercent,
  percent,
  size,
  HEX_CHARS,
} from "../src/ui/fields";

describe("parseLength (mm, with units)", () => {
  it("takes a bare number as mm, with a decimal comma or point", () => {
    expect(parseLength("200")).toBe(200);
    expect(parseLength("0.5")).toBe(0.5);
    expect(parseLength("12,5")).toBe(12.5);
    expect(parseLength(",5")).toBe(0.5);
    expect(parseLength("  7 ")).toBe(7);
    expect(parseLength("-3")).toBe(-3);
  });

  it("converts a unit suffix, any case, with or without a space", () => {
    expect(parseLength("20 cm")).toBe(200);
    expect(parseLength("20cm")).toBe(200);
    expect(parseLength("20 CM")).toBe(200);
    expect(parseLength("2,5 mm")).toBe(2.5);
    expect(parseLength("7MM")).toBe(7);
    expect(parseLength("0,1 m")).toBe(100);
    expect(parseLength("1 in")).toBe(25.4);
    expect(parseLength('1"')).toBe(25.4);
    expect(parseLength("1 pulg")).toBe(25.4);
    expect(parseLength("10 pt")).toBeCloseTo(3.5278, 4);
    expect(parseLength("96px")).toBeCloseTo(25.4, 10);
  });

  it("rejects text, unknown units, two numbers, empty, a bare unit and beyond 10000 mm", () => {
    expect(parseLength("abc")).toBeNull();
    expect(parseLength("20 kg")).toBeNull();
    expect(parseLength("1 2")).toBeNull();
    expect(parseLength("")).toBeNull();
    expect(parseLength("   ")).toBeNull();
    expect(parseLength("mm")).toBeNull();
    expect(parseLength("1,2,3")).toBeNull();
    expect(parseLength("1+2")).toBeNull();
    expect(parseLength("NaN")).toBeNull();
    expect(parseLength("1e9")).toBeNull();
    expect(parseLength("10000")).toBe(10000);
    expect(parseLength("10001")).toBeNull();
    expect(parseLength("11 m")).toBeNull();
    expect(parseLength("12 °")).toBeNull();
  });

  it("rejects a value below `min` (sizes pass 0: no sign)", () => {
    expect(parseLength("-3", 0)).toBeNull();
    expect(parseLength("0", 0)).toBe(0);
    expect(parseLength("-3")).toBe(-3);
  });

  it("formatLength: the number only, es-AR, up to 2 decimals, no trailing zeros", () => {
    expect(formatLength(200)).toBe("200");
    expect(formatLength(12.5)).toBe("12,5");
    expect(formatLength(3.5278)).toBe("3,53");
    expect(formatLength(0.35)).toBe("0,35");
    expect(formatLength(-0.001)).toBe("0");
    expect(formatLength(1234.5)).toBe("1234,5");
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

  it("formatDeg: the number only, at most one decimal", () => {
    expect(formatDeg(12.5)).toBe("12,5");
    expect(formatDeg(12.54)).toBe("12,5");
    expect(formatDeg(90)).toBe("90");
    expect(formatDeg(-0.01)).toBe("0");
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

  it("formatPercent: the whole number only", () => {
    expect(formatPercent(100)).toBe("100");
    expect(formatPercent(33.333)).toBe("33");
  });
});

describe("parseChannel / parseHex", () => {
  it("parseChannel takes a plain number from 0 to 100; no letter, no sign", () => {
    expect(parseChannel("80")).toBe(80);
    expect(parseChannel("12,5")).toBe(12.5);
    expect(parseChannel("20,55")).toBe(Number(formatChannel(20.55).replace(",", ".")));
    expect(parseChannel("12,34")).toBe(12.3);
    expect(parseChannel("0")).toBe(0);
    expect(parseChannel("100")).toBe(100);
    expect(parseChannel("M 80")).toBeNull();
    expect(parseChannel("120")).toBeNull();
    expect(parseChannel("-1")).toBeNull();
    expect(parseChannel("")).toBeNull();
  });

  it("formatChannel: the number only, at most one decimal", () => {
    expect(formatChannel(80)).toBe("80");
    expect(formatChannel(12.54)).toBe("12,5");
    expect(formatChannel(0)).toBe("0");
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

describe("what can be typed", () => {
  it("lengths: digits, separators, sign, space, quote and unit letters", () => {
    expect(keepAllowed("abc20 cm", length.allowed)).toBe("c20 cm");
    expect(keepAllowed('-1,5 in"', length.allowed)).toBe('-1,5 in"');
    expect(keepAllowed("10 PT", length.allowed)).toBe("10 PT");
    expect(keepAllowed("2 kg", length.allowed)).toBe("2 g");
  });

  it("sizes take no sign", () => {
    expect(keepAllowed("-3", size.allowed)).toBe("3");
  });

  it("angles, percents and channels take only their own characters", () => {
    expect(keepAllowed("-30° x", angle.allowed)).toBe("-30° ");
    expect(keepAllowed("50 % abc", percent.allowed)).toBe("50 % ");
    expect(keepAllowed("M 8.0,-%", channel.allowed)).toBe("8.0,");
    expect(keepAllowed("#zzF0a9", HEX_CHARS)).toBe("#F0a9");
  });
});

import { formatPt, parseParagraphSpacing, parsePt, parseSpacingPercent } from "../src/ui/fields";

describe("point size", () => {
  it("parsePt takes comma or point, an optional pt, from 1 to 1000", () => {
    expect(parsePt("10,5")).toBe(10.5);
    expect(parsePt("10.5")).toBe(10.5);
    expect(parsePt("12 pt")).toBe(12);
    expect(parsePt("12PT")).toBe(12);
    expect(parsePt("1000")).toBe(1000);
    expect(parsePt("0")).toBeNull();
    expect(parsePt("0,5")).toBeNull();
    expect(parsePt("1001")).toBeNull();
    expect(parsePt("abc")).toBeNull();
    expect(parsePt("")).toBeNull();
    expect(parsePt("-3")).toBeNull();
  });
  it("formatPt shows the unit", () => {
    expect(formatPt(12)).toBe("12 pt");
    expect(formatPt(10.5)).toBe("10,5 pt");
  });
});

describe("typography spacing parsers", () => {
  it("parseSpacingPercent accepts -100 to 500 with optional %", () => {
    expect(parseSpacingPercent("0")).toBe(0);
    expect(parseSpacingPercent("12,5 %")).toBe(12.5);
    expect(parseSpacingPercent("-25%")).toBe(-25);
    expect(parseSpacingPercent("500")).toBe(500);
    expect(parseSpacingPercent("-101")).toBeNull();
    expect(parseSpacingPercent("501")).toBeNull();
    expect(parseSpacingPercent("abc")).toBeNull();
  });

  it("parseParagraphSpacing accepts 0 to 10 with optional ×", () => {
    expect(parseParagraphSpacing("0")).toBe(0);
    expect(parseParagraphSpacing("0,5 ×")).toBe(0.5);
    expect(parseParagraphSpacing("10")).toBe(10);
    expect(parseParagraphSpacing("-0,1")).toBeNull();
    expect(parseParagraphSpacing("10,5")).toBeNull();
  });
});
