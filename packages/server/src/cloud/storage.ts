import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, realpath, rename, rmdir, stat, unlink } from "node:fs/promises";
import { basename, dirname, extname, join, posix, resolve, sep } from "node:path";
import {
  EffectPresetLibrarySchema,
  FontLibrary,
  mergeEffectPresetLibraries,
  readVct,
  VctError,
  type ColorMode,
  type EffectPresetLibrary,
} from "@vector/core";
import { isEnoent, nodeFsFacade, uniqueTmp, writeAtomic } from "../fs";
import { renderPreviewPng } from "../render/png";

export type CloudItemKind = "project" | "template";

export type CloudItemMeta = {
  id: string;
  name: string;
  folder: string;
  kind: CloudItemKind;
  hash: string;
  size: number;
  mtimeMs: number;
  widthMm: number;
  heightMm: number;
  colorMode: ColorMode;
  hasPreview: boolean;
};

export type CloudFontMeta = {
  name: string;
  family: string;
  weight: number;
  style: "normal" | "italic";
  hash: string;
  size: number;
  mtimeMs: number;
};

export class CloudError extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 404 | 409 | 413,
    readonly code: string,
    readonly detail?: string,
    readonly extra?: Record<string, unknown>,
  ) {
    super(detail ?? code);
    this.name = "CloudError";
  }
}

export const MAX_CLOUD_FILE_BYTES = 64 * 1024 * 1024;
export const MAX_CLOUD_FONT_BYTES = 15 * 1024 * 1024;

type CachedItem = {
  mtimeMs: number;
  size: number;
  hash: string;
  widthMm: number;
  heightMm: number;
  colorMode: ColorMode;
  hasPreview: boolean;
};

type CachedFont = {
  mtimeMs: number;
  size: number;
  hash: string;
  family: string;
  weight: number;
  style: "normal" | "italic";
};

const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

const isInside = (root: string, target: string): boolean =>
  target === root || target.startsWith(root.endsWith(sep) ? root : root + sep);

/** Normalizes an ETag header (`"abc"`, `W/"abc"`, `abc`) to its raw hash string. */
export function normalizeEtag(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  let v = raw.trim();
  if (v === "") return undefined;
  if (v === "*") return "*";
  if (v.startsWith("W/")) v = v.slice(2).trim();
  if (v.startsWith('"') && v.endsWith('"') && v.length >= 2) v = v.slice(1, -1);
  return v.trim() || undefined;
}

/** Validates a relative POSIX id inside `projects/` (`.vct`) or `templates/` (`.vctt`). */
export function validateCloudItemId(kind: CloudItemKind, rawId: string): { id: string; name: string; folder: string } {
  const id = rawId.trim();
  if (id === "" || id.includes("\\") || id.includes("\0") || id.startsWith("/") || id.endsWith("/")) {
    throw new CloudError(400, "INVALID_PATH", `id inválido: ${rawId}`);
  }
  const parts = id.split("/");
  for (const part of parts) {
    if (part === "" || part === "." || part === ".." || part.startsWith(".")) {
      throw new CloudError(400, "INVALID_PATH", `segmento de ruta inválido: ${rawId}`);
    }
  }
  const name = parts[parts.length - 1]!;
  const expectedExt = kind === "project" ? ".vct" : ".vctt";
  if (extname(name).toLowerCase() !== expectedExt) {
    throw new CloudError(400, "INVALID_PATH", `se esperaba extensión ${expectedExt}: ${rawId}`);
  }
  const folder = parts.length > 1 ? parts.slice(0, -1).join("/") : "";
  return { id, name, folder };
}

/** Validates a flat font file name (`.ttf` or `.otf`, no slashes). */
export function validateCloudFontName(rawName: string): string {
  const name = rawName.trim();
  if (name === "" || name.includes("/") || name.includes("\\") || name.includes("\0") || name.startsWith(".") || name === "..") {
    throw new CloudError(400, "INVALID_PATH", `nombre de fuente inválido: ${rawName}`);
  }
  const ext = extname(name).toLowerCase();
  if (ext !== ".ttf" && ext !== ".otf") {
    throw new CloudError(400, "INVALID_PATH", `la fuente debe ser .ttf o .otf: ${rawName}`);
  }
  return name;
}

const MAX_RENDERED_PREVIEWS = 64;

/**
 * Sandboxed file storage for Vector Cloud (`projects/`, `templates/`, `fonts/`).
 * Uses atomic writes, strict path containment, SHA-256 optimistic concurrency, and an in-memory
 * metadata cache keyed by `(path, mtimeMs, size)`.
 */
export class CloudStorage {
  readonly rootDir: string;
  private readonly itemCache = new Map<string, CachedItem>();
  private readonly fontCache = new Map<string, CachedFont>();
  private readonly renderedPreviews = new Map<string, Uint8Array>();
  private resolvedRoot: string | undefined;

  constructor(rootDir: string) {
    this.rootDir = resolve(rootDir);
  }

  private async ensureRoot(): Promise<string> {
    if (this.resolvedRoot !== undefined) return this.resolvedRoot;
    await mkdir(join(this.rootDir, "projects"), { recursive: true });
    await mkdir(join(this.rootDir, "templates"), { recursive: true });
    await mkdir(join(this.rootDir, "fonts"), { recursive: true });
    this.resolvedRoot = await realpath(this.rootDir);
    return this.resolvedRoot;
  }

  private async bucketDir(bucket: "projects" | "templates" | "fonts" | "presets"): Promise<string> {
    const root = await this.ensureRoot();
    const dir = join(root, bucket);
    await mkdir(dir, { recursive: true });
    const real = await realpath(dir);
    if (!isInside(root, real)) throw new CloudError(403, "INVALID_PATH", "fuera del directorio de nube");
    return real;
  }

  private bucketOf(kind: CloudItemKind): "projects" | "templates" {
    return kind === "project" ? "projects" : "templates";
  }

  private async resolveItemPath(kind: CloudItemKind, rawId: string): Promise<{
    id: string;
    name: string;
    folder: string;
    bucketRoot: string;
    absPath: string;
  }> {
    const { id, name, folder } = validateCloudItemId(kind, rawId);
    const bucketRoot = await this.bucketDir(this.bucketOf(kind));
    const absPath = resolve(bucketRoot, ...id.split("/"));
    if (!isInside(bucketRoot, absPath)) throw new CloudError(403, "INVALID_PATH", "ruta fuera del directorio de nube");
    // If any existing ancestor or the file itself is a symlink escaping bucketRoot, reject it.
    let probe = absPath;
    while (probe !== bucketRoot && isInside(bucketRoot, probe)) {
      try {
        const real = await realpath(probe);
        if (!isInside(bucketRoot, real)) throw new CloudError(403, "INVALID_PATH", "symlink fuera del directorio de nube");
        break;
      } catch (e) {
        if (e instanceof CloudError) throw e;
        if (!isEnoent(e)) throw e;
        probe = dirname(probe);
      }
    }
    return { id, name, folder, bucketRoot, absPath };
  }

  private async resolveFontPath(rawName: string): Promise<{ name: string; bucketRoot: string; absPath: string }> {
    const name = validateCloudFontName(rawName);
    const bucketRoot = await this.bucketDir("fonts");
    const absPath = resolve(bucketRoot, name);
    if (!isInside(bucketRoot, absPath)) throw new CloudError(403, "INVALID_PATH", "ruta fuera del directorio de nube");
    try {
      const real = await realpath(absPath);
      if (!isInside(bucketRoot, real)) throw new CloudError(403, "INVALID_PATH", "symlink fuera del directorio de nube");
    } catch (e) {
      if (e instanceof CloudError) throw e;
      if (!isEnoent(e)) throw e;
    }
    return { name, bucketRoot, absPath };
  }

  private async inspectItem(kind: CloudItemKind, id: string, absPath: string, st: { mtimeMs: number; size: number }): Promise<CloudItemMeta | null> {
    const cached = this.itemCache.get(absPath);
    if (cached !== undefined && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
      const { name, folder } = validateCloudItemId(kind, id);
      return {
        id,
        name,
        folder,
        kind,
        hash: cached.hash,
        size: cached.size,
        mtimeMs: cached.mtimeMs,
        widthMm: cached.widthMm,
        heightMm: cached.heightMm,
        colorMode: cached.colorMode,
        hasPreview: cached.hasPreview,
      };
    }

    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await readFile(absPath));
    } catch {
      return null;
    }
    let parsed;
    try {
      parsed = readVct(bytes);
    } catch {
      return null;
    }
    const entry: CachedItem = {
      mtimeMs: st.mtimeMs,
      size: st.size,
      hash: sha256(bytes),
      widthMm: parsed.document.page.width,
      heightMm: parsed.document.page.height,
      colorMode: parsed.document.colorMode,
      hasPreview: true,
    };
    this.itemCache.set(absPath, entry);
    const { name, folder } = validateCloudItemId(kind, id);
    return {
      id,
      name,
      folder,
      kind,
      hash: entry.hash,
      size: entry.size,
      mtimeMs: entry.mtimeMs,
      widthMm: entry.widthMm,
      heightMm: entry.heightMm,
      colorMode: entry.colorMode,
      hasPreview: entry.hasPreview,
    };
  }

  /** Lists all valid projects or templates in the cloud directory, sorted by `mtimeMs` descending. */
  async listItems(kind: CloudItemKind): Promise<CloudItemMeta[]> {
    const bucketRoot = await this.bucketDir(this.bucketOf(kind));
    const expectedExt = kind === "project" ? ".vct" : ".vctt";
    const visitedDirs = new Set<string>();
    const results: CloudItemMeta[] = [];

    const walk = async (dir: string, relPrefix: string): Promise<void> => {
      let real: string;
      try {
        real = await realpath(dir);
      } catch {
        return;
      }
      if (!isInside(bucketRoot, real) || visitedDirs.has(real)) return;
      visitedDirs.add(real);

      let entries;
      try {
        entries = await readdir(real, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        if (e.name.startsWith(".")) continue;
        const full = join(real, e.name);
        const rel = relPrefix === "" ? e.name : posix.join(relPrefix, e.name);
        if (e.isDirectory()) {
          await walk(full, rel);
          continue;
        }
        if (!e.isFile()) continue;
        if (extname(e.name).toLowerCase() !== expectedExt) continue;
        try {
          const st = await stat(full);
          const meta = await this.inspectItem(kind, rel, full, st);
          if (meta !== null) results.push(meta);
        } catch {
          // disappeared during listing
        }
      }
    };

    await walk(bucketRoot, "");
    return results.sort((a, b) => b.mtimeMs - a.mtimeMs || a.id.localeCompare(b.id));
  }

  /** Reads the raw `.vct`/`.vctt` bytes and its current SHA-256 hash. */
  async getItem(kind: CloudItemKind, rawId: string): Promise<{ bytes: Uint8Array; hash: string; mtimeMs: number }> {
    const { absPath } = await this.resolveItemPath(kind, rawId);
    let bytes: Uint8Array;
    let st;
    try {
      [bytes, st] = await Promise.all([readFile(absPath).then((b) => new Uint8Array(b)), stat(absPath)]);
    } catch (e) {
      if (isEnoent(e)) throw new CloudError(404, "FILE_NOT_FOUND", rawId);
      throw e;
    }
    return { bytes, hash: sha256(bytes), mtimeMs: st.mtimeMs };
  }

  /**
   * Returns the embedded `preview.png` of a cloud item (or renders a 256 px preview on demand
   * if the `.vct`/`.vctt` did not embed one), along with the file's SHA-256 hash.
   */
  async getItemPreview(kind: CloudItemKind, rawId: string): Promise<{ png: Uint8Array; hash: string }> {
    const { bytes, hash } = await this.getItem(kind, rawId);
    let parsed;
    try {
      parsed = readVct(bytes);
    } catch (e) {
      throw new CloudError(400, "INVALID_VCT", e instanceof Error ? e.message : String(e));
    }
    if (parsed.preview && parsed.preview.byteLength > 0) {
      return { png: parsed.preview, hash };
    }
    const cached = this.renderedPreviews.get(hash);
    if (cached !== undefined) return { png: cached, hash };
    const png = await renderPreviewPng(parsed);
    if (this.renderedPreviews.size >= MAX_RENDERED_PREVIEWS) {
      const oldest = this.renderedPreviews.keys().next().value;
      if (oldest !== undefined) this.renderedPreviews.delete(oldest);
    }
    this.renderedPreviews.set(hash, png);
    return { png, hash };
  }

  /**
   * Writes a `.vct`/`.vctt` file atomically.
   * Supports optimistic concurrency via `ifMatch` (must match current hash) and `ifNoneMatch: "*"` (must not exist).
   */
  async putItem(
    kind: CloudItemKind,
    rawId: string,
    bytes: Uint8Array,
    opts: { ifMatch?: string; ifNoneMatch?: string } = {},
  ): Promise<CloudItemMeta> {
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_CLOUD_FILE_BYTES) {
      throw new CloudError(413, "INVALID_OPERATION", `tamaño fuera de límite (máx. ${MAX_CLOUD_FILE_BYTES / (1024 * 1024)} MB)`);
    }
    let parsed;
    try {
      parsed = readVct(bytes);
    } catch (e) {
      const detail = e instanceof VctError ? e.message : e instanceof Error ? e.message : String(e);
      throw new CloudError(400, "INVALID_VCT", detail);
    }

    const { id, name, folder, absPath } = await this.resolveItemPath(kind, rawId);
    const ifMatch = normalizeEtag(opts.ifMatch);
    const ifNoneMatch = normalizeEtag(opts.ifNoneMatch);

    let existing: { hash: string; mtimeMs: number } | null = null;
    try {
      const [curBytes, curStat] = await Promise.all([readFile(absPath).then((b) => new Uint8Array(b)), stat(absPath)]);
      existing = { hash: sha256(curBytes), mtimeMs: curStat.mtimeMs };
    } catch (e) {
      if (!isEnoent(e)) throw e;
    }

    if (ifNoneMatch === "*" && existing !== null) {
      throw new CloudError(409, "CLOUD_CONFLICT", "el archivo ya existe en la nube", {
        serverHash: existing.hash,
        serverMtimeMs: existing.mtimeMs,
      });
    }
    if (ifMatch !== undefined && ifMatch !== "*") {
      if (existing === null) {
        throw new CloudError(409, "CLOUD_CONFLICT", "el archivo fue eliminado en la nube", {
          serverHash: null,
        });
      }
      if (existing.hash !== ifMatch) {
        throw new CloudError(409, "CLOUD_CONFLICT", "el archivo cambió en la nube desde tu última sincronización", {
          serverHash: existing.hash,
          serverMtimeMs: existing.mtimeMs,
        });
      }
    }

    await mkdir(dirname(absPath), { recursive: true });
    const stamp = (await writeAtomic(nodeFsFacade, absPath, bytes, uniqueTmp(absPath))) ?? {
      mtimeMs: Date.now(),
      size: bytes.byteLength,
    };
    const hash = sha256(bytes);
    const cached: CachedItem = {
      mtimeMs: stamp.mtimeMs,
      size: stamp.size,
      hash,
      widthMm: parsed.document.page.width,
      heightMm: parsed.document.page.height,
      colorMode: parsed.document.colorMode,
      hasPreview: true,
    };
    this.itemCache.set(absPath, cached);
    return {
      id,
      name,
      folder,
      kind,
      hash,
      size: stamp.size,
      mtimeMs: stamp.mtimeMs,
      widthMm: cached.widthMm,
      heightMm: cached.heightMm,
      colorMode: cached.colorMode,
      hasPreview: cached.hasPreview,
    };
  }

  /** Renames or moves a cloud item within the same bucket (`project` or `template`). */
  async renameItem(kind: CloudItemKind, rawFrom: string, rawTo: string): Promise<CloudItemMeta> {
    const src = await this.resolveItemPath(kind, rawFrom);
    const dst = await this.resolveItemPath(kind, rawTo);
    if (src.id === dst.id) {
      const st = await stat(src.absPath).catch((e) => {
        if (isEnoent(e)) throw new CloudError(404, "FILE_NOT_FOUND", rawFrom);
        throw e;
      });
      const meta = await this.inspectItem(kind, src.id, src.absPath, st);
      if (meta === null) throw new CloudError(400, "INVALID_VCT", src.id);
      return meta;
    }

    try {
      await stat(src.absPath);
    } catch (e) {
      if (isEnoent(e)) throw new CloudError(404, "FILE_NOT_FOUND", rawFrom);
      throw e;
    }

    let dstExists = false;
    try {
      await stat(dst.absPath);
      dstExists = true;
    } catch (e) {
      if (!isEnoent(e)) throw e;
    }
    if (dstExists) throw new CloudError(409, "FILE_EXISTS", dst.id);

    await mkdir(dirname(dst.absPath), { recursive: true });
    await rename(src.absPath, dst.absPath);
    const prev = this.itemCache.get(src.absPath);
    this.itemCache.delete(src.absPath);
    if (prev !== undefined) this.itemCache.set(dst.absPath, prev);
    await this.pruneEmptyParents(dirname(src.absPath), src.bucketRoot);

    const st = await stat(dst.absPath);
    const meta = await this.inspectItem(kind, dst.id, dst.absPath, st);
    if (meta === null) throw new CloudError(400, "INVALID_VCT", dst.id);
    return meta;
  }

  /** Deletes a cloud item (optionally checking `If-Match` hash first). */
  async deleteItem(kind: CloudItemKind, rawId: string, opts: { ifMatch?: string } = {}): Promise<void> {
    const { absPath, bucketRoot } = await this.resolveItemPath(kind, rawId);
    const ifMatch = normalizeEtag(opts.ifMatch);
    let bytes: Uint8Array;
    let st;
    try {
      [bytes, st] = await Promise.all([readFile(absPath).then((b) => new Uint8Array(b)), stat(absPath)]);
    } catch (e) {
      if (isEnoent(e)) throw new CloudError(404, "FILE_NOT_FOUND", rawId);
      throw e;
    }
    if (ifMatch !== undefined && ifMatch !== "*") {
      const currentHash = sha256(bytes);
      if (currentHash !== ifMatch) {
        throw new CloudError(409, "CLOUD_CONFLICT", "el archivo cambió en la nube antes de eliminarlo", {
          serverHash: currentHash,
          serverMtimeMs: st.mtimeMs,
        });
      }
    }
    await unlink(absPath);
    this.itemCache.delete(absPath);
    await this.pruneEmptyParents(dirname(absPath), bucketRoot);
  }

  private async pruneEmptyParents(dir: string, stopAt: string): Promise<void> {
    let cur = dir;
    while (cur !== stopAt && isInside(stopAt, cur)) {
      try {
        await rmdir(cur);
      } catch {
        break;
      }
      cur = dirname(cur);
    }
  }

  // ---------- shared user fonts ----------

  async listFonts(): Promise<CloudFontMeta[]> {
    const bucketRoot = await this.bucketDir("fonts");
    let names: string[];
    try {
      names = await readdir(bucketRoot);
    } catch {
      return [];
    }
    const out: CloudFontMeta[] = [];
    for (const name of names) {
      if (name.startsWith(".")) continue;
      const ext = extname(name).toLowerCase();
      if (ext !== ".ttf" && ext !== ".otf") continue;
      const absPath = join(bucketRoot, name);
      try {
        const st = await stat(absPath);
        if (!st.isFile()) continue;
        const cached = this.fontCache.get(absPath);
        if (cached !== undefined && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
          out.push({ name, ...cached });
          continue;
        }
        const bytes = new Uint8Array(await readFile(absPath));
        const parsed = new FontLibrary().add(basename(name), bytes);
        const entry: CachedFont = {
          mtimeMs: st.mtimeMs,
          size: st.size,
          hash: sha256(bytes),
          family: parsed.family,
          weight: parsed.weight,
          style: parsed.style,
        };
        this.fontCache.set(absPath, entry);
        out.push({ name, ...entry });
      } catch {
        // skip unreadable or corrupt font files
      }
    }
    return out.sort((a, b) => a.family.localeCompare(b.family) || a.weight - b.weight || a.name.localeCompare(b.name));
  }

  async getFont(rawName: string): Promise<{ name: string; bytes: Uint8Array; hash: string; mime: string }> {
    const { name, absPath } = await this.resolveFontPath(rawName);
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await readFile(absPath));
    } catch (e) {
      if (isEnoent(e)) throw new CloudError(404, "FONT_NOT_FOUND", rawName);
      throw e;
    }
    const mime = extname(name).toLowerCase() === ".otf" ? "font/otf" : "font/ttf";
    return { name, bytes, hash: sha256(bytes), mime };
  }

  async putFont(rawName: string, bytes: Uint8Array): Promise<CloudFontMeta> {
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_CLOUD_FONT_BYTES) {
      throw new CloudError(413, "INVALID_OPERATION", `la fuente excede el límite (${MAX_CLOUD_FONT_BYTES / (1024 * 1024)} MB)`);
    }
    const { name, absPath } = await this.resolveFontPath(rawName);
    let parsed: { family: string; weight: number; style: "normal" | "italic" };
    try {
      parsed = new FontLibrary().add(name, bytes);
    } catch (e) {
      throw new CloudError(400, "INVALID_OPERATION", e instanceof Error ? e.message : "fuente inválida");
    }
    const stamp = (await writeAtomic(nodeFsFacade, absPath, bytes, uniqueTmp(absPath))) ?? {
      mtimeMs: Date.now(),
      size: bytes.byteLength,
    };
    const entry: CachedFont = {
      mtimeMs: stamp.mtimeMs,
      size: stamp.size,
      hash: sha256(bytes),
      family: parsed.family,
      weight: parsed.weight,
      style: parsed.style,
    };
    this.fontCache.set(absPath, entry);
    return { name, ...entry };
  }

  async deleteFont(rawName: string): Promise<void> {
    const { absPath } = await this.resolveFontPath(rawName);
    try {
      await unlink(absPath);
    } catch (e) {
      if (isEnoent(e)) throw new CloudError(404, "FONT_NOT_FOUND", rawName);
      throw e;
    }
    this.fontCache.delete(absPath);
  }

  // ---------- shared effect presets library ----------

  private async effectPresetsPath(): Promise<string> {
    const bucketRoot = await this.bucketDir("presets");
    const absPath = resolve(bucketRoot, "effect-presets.json");
    if (!isInside(bucketRoot, absPath)) throw new CloudError(403, "INVALID_PATH", "ruta fuera del directorio de nube");
    return absPath;
  }

  async getEffectPresets(): Promise<{ library: EffectPresetLibrary; hash: string }> {
    const absPath = await this.effectPresetsPath();
    try {
      const rawBytes = new Uint8Array(await readFile(absPath));
      const parsed = EffectPresetLibrarySchema.safeParse(JSON.parse(Buffer.from(rawBytes).toString("utf8")));
      if (parsed.success) {
        return { library: parsed.data, hash: sha256(rawBytes) };
      }
    } catch (e) {
      if (!isEnoent(e)) {
        // corrupt file falls back to empty library
      }
    }
    const empty: EffectPresetLibrary = { version: 1, presets: [] };
    return { library: empty, hash: sha256(Buffer.from(JSON.stringify(empty), "utf8")) };
  }

  async putEffectPresets(incomingRaw: unknown): Promise<{ library: EffectPresetLibrary; hash: string }> {
    const parsed = EffectPresetLibrarySchema.safeParse(incomingRaw);
    if (!parsed.success) {
      throw new CloudError(
        400,
        "INVALID_OPERATION",
        parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
      );
    }
    const { library: current } = await this.getEffectPresets();
    const { merged } = mergeEffectPresetLibraries(current, parsed.data);
    const absPath = await this.effectPresetsPath();
    const bytes = new Uint8Array(Buffer.from(JSON.stringify(merged, null, 2) + "\n", "utf8"));
    await writeAtomic(nodeFsFacade, absPath, bytes, uniqueTmp(absPath));
    return { library: merged, hash: sha256(bytes) };
  }
}
