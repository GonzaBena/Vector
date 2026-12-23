import { execFile } from "node:child_process";
import { mkdir, readdir, readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, extname, join } from "node:path";
import { FontLibrary } from "@vector/core";
import { nodeFsFacade, uniqueTmp, writeAtomic } from "../fs";
import { VectorError } from "../protocol";

export type SystemFontEntry = { family: string; weight: number; style: "normal" | "italic"; path: string };

/** Where user-uploaded fonts are kept across sessions ($XDG_DATA_HOME/vector/fonts or ~/.local/share/vector/fonts). */
export function defaultUserFontsDir(env: NodeJS.ProcessEnv = process.env): string {
  const base = env.XDG_DATA_HOME && env.XDG_DATA_HOME.trim() !== "" ? env.XDG_DATA_HOME : join(homedir(), ".local", "share");
  return join(base, "vector", "fonts");
}

/** Where directory-scanned system font metadata is cached ($XDG_CACHE_HOME/vector/fonts-cache.json). */
export function defaultFontCachePath(env: NodeJS.ProcessEnv = process.env): string {
  const base = env.XDG_CACHE_HOME && env.XDG_CACHE_HOME.trim() !== "" ? env.XDG_CACHE_HOME : join(homedir(), ".cache");
  return join(base, "vector", "fonts-cache.json");
}

/** Standard font directories on macOS. */
export function defaultMacFontDirs(home: string = homedir()): string[] {
  return ["/System/Library/Fonts", "/Library/Fonts", join(home, "Library", "Fonts")];
}

/** Fallback font directories on POSIX systems when `fc-list` is not installed. */
export function defaultPosixFontDirs(home: string = homedir()): string[] {
  return ["/usr/share/fonts", "/usr/local/share/fonts", join(home, ".local", "share", "fonts"), join(home, ".fonts")];
}

type FontCacheRecord = { mtimeMs: number; size: number; entry: SystemFontEntry | null };
type FontCacheFile = { version: 1; entries: Record<string, FontCacheRecord> };

async function readFontCache(cacheFile: string | undefined): Promise<Record<string, FontCacheRecord>> {
  if (cacheFile === undefined) return {};
  try {
    const raw = JSON.parse(await readFile(cacheFile, "utf8")) as Partial<FontCacheFile>;
    if (raw?.version !== 1 || typeof raw.entries !== "object" || raw.entries === null) return {};
    return raw.entries;
  } catch {
    return {};
  }
}

async function writeFontCache(cacheFile: string | undefined, entries: Record<string, FontCacheRecord>): Promise<void> {
  if (cacheFile === undefined) return;
  try {
    await mkdir(dirname(cacheFile), { recursive: true });
    const payload = Buffer.from(JSON.stringify({ version: 1, entries } satisfies FontCacheFile));
    await writeAtomic(nodeFsFacade, cacheFile, payload, uniqueTmp(cacheFile));
  } catch {
    // Read-only or unavailable cache directory must never block startup.
  }
}

async function collectFontFiles(dirs: readonly string[]): Promise<{ path: string; mtimeMs: number; size: number }[]> {
  const visitedDirs = new Set<string>();
  const seenFiles = new Set<string>();
  const out: { path: string; mtimeMs: number; size: number }[] = [];

  const walk = async (dir: string): Promise<void> => {
    let real: string;
    try {
      real = await realpath(dir);
    } catch {
      return;
    }
    if (visitedDirs.has(real)) return;
    visitedDirs.add(real);

    let items;
    try {
      items = await readdir(real, { withFileTypes: true });
    } catch {
      return;
    }
    for (const item of items) {
      if (item.name.startsWith(".")) continue;
      const full = join(real, item.name);
      if (item.isDirectory()) {
        await walk(full);
        continue;
      }
      if (item.isSymbolicLink()) {
        try {
          const st = await stat(full);
          if (st.isDirectory()) {
            await walk(full);
            continue;
          }
          if (!st.isFile()) continue;
          const ext = extname(item.name).toLowerCase();
          if (ext !== ".ttf" && ext !== ".otf") continue;
          const fileReal = await realpath(full);
          if (seenFiles.has(fileReal)) continue;
          seenFiles.add(fileReal);
          out.push({ path: fileReal, mtimeMs: st.mtimeMs, size: st.size });
        } catch {
          // broken symlink or unreadable
        }
        continue;
      }
      if (!item.isFile()) continue;
      const ext = extname(item.name).toLowerCase();
      if (ext !== ".ttf" && ext !== ".otf") continue;
      if (seenFiles.has(full)) continue;
      try {
        const st = await stat(full);
        seenFiles.add(full);
        out.push({ path: full, mtimeMs: st.mtimeMs, size: st.size });
      } catch {
        // unreadable
      }
    }
  };

  for (const dir of dirs) await walk(dir);
  return out;
}

/** Recursively scans directories for `.ttf`/`.otf` fonts, reusing cached metadata by `(mtimeMs, size)`. */
export async function scanFontDirs(
  dirs: readonly string[],
  opts: { cacheFile?: string } = {},
): Promise<SystemFontEntry[]> {
  const prevCache = await readFontCache(opts.cacheFile);
  const files = await collectFontFiles(dirs);
  const nextCache: Record<string, FontCacheRecord> = {};
  const entries: SystemFontEntry[] = [];
  let dirty = false;

  for (const file of files) {
    const cached = prevCache[file.path];
    if (
      cached !== undefined &&
      cached.mtimeMs === file.mtimeMs &&
      cached.size === file.size &&
      (cached.entry === null ||
        (typeof cached.entry.family === "string" &&
          typeof cached.entry.weight === "number" &&
          (cached.entry.style === "normal" || cached.entry.style === "italic") &&
          cached.entry.path === file.path))
    ) {
      nextCache[file.path] = cached;
      if (cached.entry !== null) entries.push(cached.entry);
      continue;
    }

    dirty = true;
    let entry: SystemFontEntry | null = null;
    try {
      const bytes = new Uint8Array(await readFile(file.path));
      const { family, weight, style } = new FontLibrary().add(basename(file.path), bytes);
      entry = { family, weight, style, path: file.path };
    } catch {
      // skip unreadable or unsupported font files (e.g. corrupt or variable-only quirks)
    }
    nextCache[file.path] = { mtimeMs: file.mtimeMs, size: file.size, entry };
    if (entry !== null) entries.push(entry);
  }

  if (!dirty && Object.keys(prevCache).length !== Object.keys(nextCache).length) dirty = true;
  if (dirty) await writeFontCache(opts.cacheFile, nextCache);
  return entries;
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
  private pending: Promise<void> | null = null;

  constructor(entries: SystemFontEntry[], userFontsDir: string = defaultUserFontsDir()) {
    this.entries = entries.slice();
    this.userFontsDir = userFontsDir;
  }

  /**
   * Returns immediately and indexes system + user fonts in the background.
   * Callers that query fonts (`ready()`) wait only if the background scan is still running.
   */
  static createDeferred(
    opts: {
      userFontsDir?: string;
      platform?: NodeJS.Platform;
      systemDirs?: readonly string[];
      cacheFile?: string | null;
      onWarn?: (message: string) => void;
    } = {},
  ): SystemFonts {
    const userFontsDir = opts.userFontsDir ?? defaultUserFontsDir();
    const instance = new SystemFonts([], userFontsDir);
    instance.pending = SystemFonts.load(opts)
      .then((loaded) => {
        const seen = new Set(instance.entries.map((e) => e.path));
        for (const entry of loaded.entries) {
          if (seen.has(entry.path)) continue;
          seen.add(entry.path);
          instance.entries.push(entry);
        }
      })
      .catch((e: unknown) => {
        opts.onWarn?.(`no se pudieron leer las fuentes del sistema: ${e instanceof Error ? e.message : String(e)}`);
      })
      .finally(() => {
        instance.pending = null;
      });
    return instance;
  }

  /** Resolves once background font indexing (if created with `createDeferred`) has finished. */
  async ready(): Promise<this> {
    if (this.pending !== null) await this.pending;
    return this;
  }

  /**
   * Indexes system fonts (macOS directories on darwin, fontconfig on Linux with directory fallback)
   * plus any `.ttf`/`.otf` in `userFontsDir`.
   */
  static async load(
    opts: {
      userFontsDir?: string;
      platform?: NodeJS.Platform;
      systemDirs?: readonly string[];
      cacheFile?: string | null;
      onWarn?: (message: string) => void;
    } = {},
  ): Promise<SystemFonts> {
    const userFontsDir = opts.userFontsDir ?? defaultUserFontsDir();
    const platform = opts.platform ?? process.platform;
    const cacheFile = opts.cacheFile === undefined ? defaultFontCachePath() : (opts.cacheFile ?? undefined);
    const userEntries = await scanUserFonts(userFontsDir);

    let systemEntries: SystemFontEntry[] = [];
    if (opts.systemDirs !== undefined) {
      systemEntries = await scanFontDirs(opts.systemDirs, { ...(cacheFile === undefined ? {} : { cacheFile }) });
    } else if (platform === "darwin") {
      systemEntries = await scanFontDirs(defaultMacFontDirs(), { ...(cacheFile === undefined ? {} : { cacheFile }) });
    } else {
      try {
        const outputs = await Promise.all([fcList(":fontformat=TrueType"), fcList(":fontformat=CFF")]);
        systemEntries = outputs.flatMap(parseFcList);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") {
          systemEntries = await scanFontDirs(defaultPosixFontDirs(), { ...(cacheFile === undefined ? {} : { cacheFile }) });
        } else {
          throw e;
        }
      }
    }

    const seen = new Set<string>();
    const entries: SystemFontEntry[] = [];
    for (const entry of [...userEntries, ...systemEntries]) {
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
