import { execFile } from "node:child_process";
import { mkdir, readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, extname, join } from "node:path";
import { FontLibrary } from "@vector/core";
import { nodeFsFacade, uniqueTmp, writeAtomic } from "../fs";
import { VectorError } from "../protocol";

export type SystemFontEntry = { family: string; weight: number; style: "normal" | "italic"; path: string };

/** Where user-uploaded fonts are kept across sessions ($XDG_DATA_HOME/vector/fonts or ~/.local/share/vector/fonts). */
export function defaultUserFontsDir(env: NodeJS.ProcessEnv = process.env): string {
  const base = env.XDG_DATA_HOME && env.XDG_DATA_HOME.trim() !== "" ? env.XDG_DATA_HOME : join(homedir(), ".local", "share");
  return join(base, "vector", "fonts");
}

async function scanUserFonts(dir: string): Promise<SystemFontEntry[]> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  const out: SystemFontEntry[] = [];
  for (const name of names) {
    const ext = extname(name).toLowerCase();
    if (ext !== ".ttf" && ext !== ".otf") continue;
    const full = join(dir, name);
    try {
      const bytes = new Uint8Array(await readFile(full));
      const { family, weight, style } = new FontLibrary().add(name, bytes);
      out.push({ family, weight, style, path: full });
    } catch {
      // skip unreadable or corrupt font files
    }
  }
  return out;
}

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
  private readonly entries: SystemFontEntry[];
  readonly userFontsDir: string;

  constructor(entries: SystemFontEntry[], userFontsDir: string = defaultUserFontsDir()) {
    this.entries = entries.slice();
    this.userFontsDir = userFontsDir;
  }

  /** Indexes system fonts with fontconfig plus any .ttf/.otf in `userFontsDir`. */
  static async load(opts: { userFontsDir?: string } = {}): Promise<SystemFonts> {
    const userFontsDir = opts.userFontsDir ?? defaultUserFontsDir();
    let outputs: string[] = [];
    try {
      outputs = await Promise.all([fcList(":fontformat=TrueType"), fcList(":fontformat=CFF")]);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    const seen = new Set<string>();
    const entries: SystemFontEntry[] = [];
    const userEntries = await scanUserFonts(userFontsDir);
    for (const entry of [...userEntries, ...outputs.flatMap(parseFcList)]) {
      if (seen.has(entry.path)) continue;
      seen.add(entry.path);
      entries.push(entry);
    }
    return new SystemFonts(entries, userFontsDir);
  }

  /** Validates a .ttf/.otf buffer, persists it into `userFontsDir`, and registers it live. */
  async addUserFont(
    fileName: string,
    bytes: Uint8Array,
  ): Promise<{ family: string; weight: number; style: "normal" | "italic"; name: string }> {
    const raw = basename(fileName).replace(/[^a-zA-Z0-9._-]/g, "_");
    const ext = extname(raw).toLowerCase();
    if (ext !== ".ttf" && ext !== ".otf") {
      throw new VectorError("INVALID_OPERATION", "la fuente debe ser .ttf o .otf");
    }
    let parsed: { family: string; weight: number; style: "normal" | "italic" };
    try {
      parsed = new FontLibrary().add(raw, bytes);
    } catch (e) {
      throw new VectorError("INVALID_OPERATION", e instanceof Error ? e.message : "fuente inválida");
    }
    await mkdir(this.userFontsDir, { recursive: true });
    const dest = join(this.userFontsDir, raw);
    await writeAtomic(nodeFsFacade, dest, bytes, uniqueTmp(dest));
    const next: SystemFontEntry = { family: parsed.family, weight: parsed.weight, style: parsed.style, path: dest };
    const existing = this.entries.findIndex((e) => e.path === dest);
    if (existing >= 0) this.entries[existing] = next;
    else this.entries.unshift(next);
    return { ...parsed, name: raw };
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
