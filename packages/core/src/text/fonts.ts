/// <reference path="./opentype.d.ts" />
import * as opentype from "opentype.js";

export class FontNotFoundError extends Error {
  constructor(
    public family: string,
    public weight: number,
    public style: string,
  ) {
    super(`Font not found: ${family} ${weight} ${style}`);
    this.name = "FontNotFoundError";
  }
}

type FontStyle = "normal" | "italic";
type Entry = { assetId: string; font: opentype.Font; family: string; weight: number; style: FontStyle };

function nameOf(font: opentype.Font, key: string): string | undefined {
  const names = font.names as unknown as Record<string, unknown>;
  const pick = (rec: unknown): string | undefined => {
    if (!rec || typeof rec !== "object") return undefined;
    const r = rec as Record<string, string>;
    return r["en"] ?? Object.values(r)[0];
  };
  const direct = pick(names[key]);
  if (direct) return direct;
  for (const platform of ["windows", "unicode", "macintosh"]) {
    const v = pick((names[platform] as Record<string, unknown> | undefined)?.[key]);
    if (v) return v;
  }
  return undefined;
}

export class FontLibrary {
  private entries: Entry[] = [];

  add(assetId: string, bytes: Uint8Array): { family: string; weight: number; style: FontStyle } {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const font = opentype.parse(copy.buffer);
    const family = nameOf(font, "preferredFamily") ?? nameOf(font, "fontFamily") ?? "Unknown";
    const os2 = font.tables["os2"] as { usWeightClass?: number; fsSelection?: number } | undefined;
    const weight = os2?.usWeightClass ?? 400;
    const sub = (nameOf(font, "fontSubfamily") ?? "").toLowerCase();
    const style: FontStyle = ((os2?.fsSelection ?? 0) & 1) !== 0 || sub.includes("italic") ? "italic" : "normal";
    this.entries = this.entries.filter((e) => e.assetId !== assetId);
    this.entries.push({ assetId, font, family, weight, style });
    return { family, weight, style };
  }

  match(family: string, weight: number, style: FontStyle): { assetId: string; font: opentype.Font } {
    const same = this.entries.filter((e) => e.family === family);
    const pool = same.some((e) => e.style === style) ? same.filter((e) => e.style === style) : same;
    let best: Entry | undefined;
    for (const e of pool) {
      if (!best || Math.abs(e.weight - weight) < Math.abs(best.weight - weight)) best = e;
    }
    if (!best) throw new FontNotFoundError(family, weight, style);
    return { assetId: best.assetId, font: best.font };
  }

  families(): string[] {
    return [...new Set(this.entries.map((e) => e.family))];
  }
}
