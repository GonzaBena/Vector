import { execFile } from "node:child_process";

export type SystemFontEntry = { family: string; weight: number; style: "normal" | "italic"; path: string };

/** fontconfig weight -> CSS weight. 0 (thin) is added to the brief's table so Thin maps to 100, not 200. */
const FC_TO_CSS: ReadonlyArray<readonly [number, number]> = [
  [0, 100],
  [40, 200],
  [50, 300],
  [80, 400],
  [100, 500],
  [180, 600],
  [200, 700],
  [205, 800],
  [210, 900],
];

function cssWeight(fc: number): number {
  let best = FC_TO_CSS[0]!;
  for (const p of FC_TO_CSS) if (Math.abs(p[0] - fc) < Math.abs(best[0] - fc)) best = p;
  return best[1];
}

/** Parses `fc-list --format '%{file}|%{family[0]}|%{weight}|%{slant}\n'`. Drops anything but .ttf/.otf. */
export function parseFcList(output: string): SystemFontEntry[] {
  const entries: SystemFontEntry[] = [];
  for (const line of output.split("\n")) {
    if (!line.trim()) continue;
    // Split from the right: the file path may contain "|", the family may not be empty.
    const parts = line.split("|");
    if (parts.length < 4) continue;
    const slant = Number(parts.pop());
    const weight = Number(parts.pop());
    const family = (parts.pop() ?? "").trim();
    const path = parts.join("|");
    const ext = path.slice(path.lastIndexOf(".")).toLowerCase();
    if (ext !== ".ttf" && ext !== ".otf") continue;
    if (!family || !Number.isFinite(weight) || !Number.isFinite(slant)) continue;
    entries.push({ family, weight: cssWeight(weight), style: slant > 0 ? "italic" : "normal", path });
  }
  return entries;
}

const FORMAT = "%{file}|%{family[0]}|%{weight}|%{slant}\n";

function fcList(pattern: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("fc-list", ["--format", FORMAT, pattern], { maxBuffer: 64 * 1024 * 1024 }, (err, stdout) => {
      if (err) reject(err);
      else resolve(stdout);
    });
  });
}

export class SystemFonts {
  constructor(private readonly entries: SystemFontEntry[]) {}

  /** Indexes system fonts with fontconfig. An empty index (not an error) when `fc-list` is missing. */
  static async load(): Promise<SystemFonts> {
    let outputs: string[];
    try {
      outputs = await Promise.all([fcList(":fontformat=TrueType"), fcList(":fontformat=CFF")]);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return new SystemFonts([]);
      throw e;
    }
    const seen = new Set<string>();
    const entries: SystemFontEntry[] = [];
    for (const entry of outputs.flatMap(parseFcList)) {
      if (seen.has(entry.path)) continue;
      seen.add(entry.path);
      entries.push(entry);
    }
    return new SystemFonts(entries);
  }

  /** Exact family (case-insensitive), nearest weight, preferring the same style. */
  match(family: string, weight: number, style: "normal" | "italic"): SystemFontEntry | null {
    const key = family.toLowerCase();
    const same = this.entries.filter((e) => e.family.toLowerCase() === key);
    const pool = same.some((e) => e.style === style) ? same.filter((e) => e.style === style) : same;
    let best: SystemFontEntry | null = null;
    for (const e of pool) {
      if (!best || Math.abs(e.weight - weight) < Math.abs(best.weight - weight)) best = e;
    }
    return best;
  }

  /** The distinct (weight, style) faces of an exact family, lightest first (normal before italic). */
  faces(family: string): { weight: number; style: "normal" | "italic" }[] {
    const seen = new Set<string>();
    const out: { weight: number; style: "normal" | "italic" }[] = [];
    for (const e of this.entries) {
      const key = `${e.weight}/${e.style}`;
      if (e.family !== family || seen.has(key)) continue;
      seen.add(key);
      out.push({ weight: e.weight, style: e.style });
    }
    return out.sort((a, b) => a.weight - b.weight || (a.style === b.style ? 0 : a.style === "normal" ? -1 : 1));
  }

  families(): string[] {
    return [...new Set(this.entries.map((e) => e.family))].sort((a, b) => a.localeCompare(b));
  }
}
