/// <reference path="./opentype.d.ts" />
import * as opentypeNs from "opentype.js";

/**
 * opentype.js ships a UMD build as `main` and an ESM one as `module`. Bundlers (Vite, vitest)
 * take the ESM one and give named exports; Node's ESM loader (`vector serve` runs under tsx)
 * loads the UMD build as CommonJS, whose namespace only carries `default`. Take whichever has
 * `parse`.
 */
type OpenType = typeof opentypeNs;
const opentype: OpenType =
  typeof opentypeNs.parse === "function" ? opentypeNs : (opentypeNs as unknown as { default: OpenType }).default;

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

export class FontParseError extends Error {
  readonly code = "INVALID_FONT" as const;
  constructor(detail?: string) {
    super(detail ? `INVALID_FONT: ${detail}` : "INVALID_FONT");
    this.name = "FontParseError";
  }
}

type FontStyle = "normal" | "italic";
type Entry = { assetId: string; font: opentypeNs.Font; family: string; weight: number; style: FontStyle };

function nameOf(font: opentypeNs.Font, key: string): string | undefined {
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
  private rev = 0;

  /** Changes whenever a face is added or replaced (what was resolved with the library may be outdated). */
  get revision(): number {
    return this.rev;
  }

  add(assetId: string, bytes: Uint8Array): { family: string; weight: number; style: FontStyle } {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    let font: opentypeNs.Font;
    try {
      font = opentype.parse(copy.buffer);
    } catch (e) {
      throw new FontParseError(e instanceof Error ? e.message : String(e));
    }
    const family = nameOf(font, "preferredFamily") ?? nameOf(font, "fontFamily") ?? "Unknown";
    const os2 = font.tables["os2"] as { usWeightClass?: number; fsSelection?: number } | undefined;
    const weight = os2?.usWeightClass ?? 400;
    const sub = (nameOf(font, "fontSubfamily") ?? "").toLowerCase();
    const style: FontStyle = ((os2?.fsSelection ?? 0) & 1) !== 0 || sub.includes("italic") ? "italic" : "normal";
    this.entries = this.entries.filter((e) => e.assetId !== assetId);
    this.entries.push({ assetId, font, family, weight, style });
    this.rev++;
    return { family, weight, style };
  }

  match(
    family: string,
    weight: number,
    style: FontStyle,
  ): { assetId: string; font: opentypeNs.Font; substituted: boolean } {
    const same = this.entries.filter((e) => e.family === family);
    const pool = same.some((e) => e.style === style) ? same.filter((e) => e.style === style) : same;
    let best: Entry | undefined;
    for (const e of pool) {
      if (!best || Math.abs(e.weight - weight) < Math.abs(best.weight - weight)) best = e;
    }
    if (!best) throw new FontNotFoundError(family, weight, style);
    return {
      assetId: best.assetId,
      font: best.font,
      substituted: best.weight !== weight || best.style !== style,
    };
  }

  /** First loaded face (preferring normal 400 when available), or null if empty. */
  first(): { assetId: string; font: opentypeNs.Font; family: string; weight: number; style: FontStyle } | null {
    const best =
      this.entries.find((e) => e.style === "normal" && e.weight === 400) ??
      this.entries.find((e) => e.style === "normal") ??
      this.entries[0];
    return best ? { assetId: best.assetId, font: best.font, family: best.family, weight: best.weight, style: best.style } : null;
  }

  families(): string[] {
    return [...new Set(this.entries.map((e) => e.family))];
  }
}
