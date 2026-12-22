import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, realpath, stat, unlink } from "node:fs/promises";
import { homedir, hostname } from "node:os";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import {
  EffectPresetLibrarySchema,
  mergeEffectPresetLibraries,
  readVct,
  type ColorMode,
} from "@vector/core";
import type { EffectPresetStore } from "../effect-presets";
import type { SystemFonts } from "../fonts/system";
import { isEnoent, nodeFsFacade, uniqueTmp, writeAtomic } from "../fs";
import { renderPreviewPng } from "../render/png";
import {
  CloudError,
  normalizeEtag,
  validateCloudItemId,
  type CloudFontMeta,
  type CloudItemKind,
  type CloudItemMeta,
} from "./storage";

export type CloudConfig = {
  enabled: boolean;
  url: string;
  token: string;
  autoSync: boolean;
};

export type CloudSyncState = "synced" | "pendingUpload" | "pendingDelete" | "conflict" | "remoteOnly";

export type CloudIndexEntry = {
  kind: CloudItemKind;
  id: string;
  name: string;
  folder: string;
  localPath?: string;
  baseHash: string | null;
  localHash: string | null;
  serverHash: string | null;
  size: number;
  mtimeMs: number;
  widthMm: number;
  heightMm: number;
  colorMode: ColorMode;
  hasPreview: boolean;
  status: CloudSyncState;
  lastError?: string;
};

export type CloudSyncStatus = {
  configured: boolean;
  enabled: boolean;
  url: string;
  autoSync: boolean;
  hasToken: boolean;
  online: boolean;
  syncing: boolean;
  lastSyncAt: number | null;
  lastError: string | null;
  pendingCount: number;
  conflictCount: number;
  conflicts: CloudIndexEntry[];
};

export type ConflictStrategy = "overwriteCloud" | "useCloud" | "saveAsCopy";

export type CloudSyncOptions = {
  configFile?: string;
  cacheDir?: string;
  systemFonts?: SystemFonts;
  effectPresets?: EffectPresetStore;
  /** Periodic background sync interval in ms (0 disables the timer; default 30_000). */
  pollIntervalMs?: number;
  /** Per-request timeout in ms (default 15_000). */
  timeoutMs?: number;
  /** Optional custom fetch implementation (for tests). */
  fetchImpl?: typeof fetch;
};

const DEFAULT_CONFIG: CloudConfig = { enabled: false, url: "", token: "", autoSync: true };

const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

const isInside = (root: string, target: string): boolean =>
  target === root || target.startsWith(root.endsWith(sep) ? root : root + sep);

export function defaultCloudConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  const base = env.XDG_CONFIG_HOME && env.XDG_CONFIG_HOME.trim() !== "" ? env.XDG_CONFIG_HOME : join(homedir(), ".config");
  return join(base, "vector", "cloud.json");
}

export function defaultCloudCacheDir(env: NodeJS.ProcessEnv = process.env): string {
  const base = env.XDG_DATA_HOME && env.XDG_DATA_HOME.trim() !== "" ? env.XDG_DATA_HOME : join(homedir(), ".local", "share");
  return join(base, "vector", "cloud-cache");
}

function normalizeUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, "");
}

function encodeItemPath(kind: CloudItemKind, id: string): string {
  const segs = id.split("/").map((s) => encodeURIComponent(s));
  return `/api/cloud/items/${kind}/${segs.join("/")}`;
}

function entryKey(kind: CloudItemKind, id: string): string {
  return `${kind}:${id}`;
}

function bucketOf(kind: CloudItemKind): "projects" | "templates" {
  return kind === "project" ? "projects" : "templates";
}

function makeCopyId(kind: CloudItemKind, id: string, existingIds: Set<string>): string {
  const ext = kind === "project" ? ".vct" : ".vctt";
  const withoutExt = id.slice(0, -ext.length);
  let candidate = `${withoutExt} (copia)${ext}`;
  let n = 2;
  while (existingIds.has(candidate)) {
    candidate = `${withoutExt} (copia ${n})${ext}`;
    n++;
  }
  return candidate;
}

type PersistedIndex = { version: 1; entries: CloudIndexEntry[] };

/**
 * Local-first Cloud sync manager:
 * - Persists user config (`cloud.json`) and offline cache metadata (`cloud-cache/index.json`).
 * - Mirrors all global templates (`.vctt`) and shared user fonts locally for 100% offline use.
 * - Caches opened/created cloud projects locally, queues offline saves (`pendingUpload`),
 *   and surfaces `409 CLOUD_CONFLICT` cleanly for user resolution (`overwriteCloud` / `useCloud` / `saveAsCopy`).
 */
export class CloudSyncManager {
  readonly configFile: string;
  readonly cacheDir: string;
  private readonly indexFile: string;
  private readonly systemFonts: SystemFonts | undefined;
  private readonly effectPresets: EffectPresetStore | undefined;
  private readonly timeoutMs: number;
  private readonly pollIntervalMs: number;
  private readonly fetchFn: typeof fetch;

  private config: CloudConfig = { ...DEFAULT_CONFIG };
  private entries = new Map<string, CloudIndexEntry>();
  private loaded = false;
  private online = false;
  private syncing = false;
  private lastSyncAt: number | null = null;
  private lastError: string | null = null;
  private syncChain: Promise<void> = Promise.resolve();
  private timer: NodeJS.Timeout | undefined;
  private resolvedCacheDir: string | undefined;
  private readonly renderedPreviews = new Map<string, Uint8Array>();

  constructor(opts: CloudSyncOptions = {}) {
    this.configFile = resolve(opts.configFile ?? defaultCloudConfigPath());
    this.cacheDir = resolve(opts.cacheDir ?? defaultCloudCacheDir());
    this.indexFile = join(this.cacheDir, "index.json");
    this.systemFonts = opts.systemFonts;
    this.effectPresets = opts.effectPresets;
    this.timeoutMs = opts.timeoutMs ?? 15_000;
    this.pollIntervalMs = opts.pollIntervalMs ?? 30_000;
    this.fetchFn = opts.fetchImpl ?? globalThis.fetch;
    if (this.effectPresets) {
      this.effectPresets.setOnMutated(() => {
        if (this.config.enabled && this.config.url !== "") {
          void this.syncEffectPresetsOnly().catch(() => undefined);
        }
      });
    }
  }

  /** Loads `cloud.json` and `cloud-cache/index.json` from disk. Safe to call repeatedly. */
  async init(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    await this.loadConfig();
    await this.loadIndex();
  }

  /** Starts periodic background sync (and triggers an immediate sync if enabled + autoSync). */
  start(): void {
    void this.init().then(() => {
      if (this.config.enabled && this.config.url !== "" && this.config.autoSync) {
        void this.syncNow().catch(() => undefined);
      }
    });
    if (this.pollIntervalMs > 0 && this.timer === undefined) {
      this.timer = setInterval(() => {
        if (this.config.enabled && this.config.url !== "" && this.config.autoSync && !this.syncing) {
          void this.syncNow().catch(() => undefined);
        }
      }, this.pollIntervalMs);
      this.timer.unref?.();
    }
  }

  stop(): void {
    if (this.timer !== undefined) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  // ---------- persistence ----------

  private async ensureCacheDir(): Promise<string> {
    if (this.resolvedCacheDir !== undefined) return this.resolvedCacheDir;
    await mkdir(join(this.cacheDir, "projects"), { recursive: true });
    await mkdir(join(this.cacheDir, "templates"), { recursive: true });
    await mkdir(join(this.cacheDir, ".previews"), { recursive: true });
    this.resolvedCacheDir = await realpath(this.cacheDir);
    return this.resolvedCacheDir;
  }

  private async previewCachePath(hash: string): Promise<string | null> {
    if (!/^[a-f0-9]{16,128}$/i.test(hash)) return null;
    const root = await this.ensureCacheDir();
    return join(root, ".previews", `${hash}.png`);
  }

  private async localPathFor(kind: CloudItemKind, id: string): Promise<string> {
    const root = await this.ensureCacheDir();
    validateCloudItemId(kind, id);
    const full = resolve(root, bucketOf(kind), ...id.split("/"));
    if (!isInside(root, full)) throw new CloudError(403, "INVALID_PATH", id);
    return full;
  }

  private async loadConfig(): Promise<void> {
    try {
      const raw = JSON.parse(await readFile(this.configFile, "utf8")) as Partial<CloudConfig>;
      this.config = {
        enabled: Boolean(raw.enabled),
        url: typeof raw.url === "string" ? normalizeUrl(raw.url) : "",
        token: typeof raw.token === "string" ? raw.token.trim() : "",
        autoSync: raw.autoSync === undefined ? true : Boolean(raw.autoSync),
      };
    } catch {
      this.config = { ...DEFAULT_CONFIG };
    }
  }

  private async saveConfig(): Promise<void> {
    await mkdir(dirname(this.configFile), { recursive: true });
    const data = Buffer.from(JSON.stringify(this.config, null, 2) + "\n");
    await writeAtomic(nodeFsFacade, this.configFile, data, uniqueTmp(this.configFile));
  }

  private async loadIndex(): Promise<void> {
    try {
      const raw = JSON.parse(await readFile(this.indexFile, "utf8")) as Partial<PersistedIndex>;
      if (raw?.version !== 1 || !Array.isArray(raw.entries)) return;
      this.entries.clear();
      for (const e of raw.entries) {
        if (e && (e.kind === "project" || e.kind === "template") && typeof e.id === "string") {
          this.entries.set(entryKey(e.kind, e.id), e);
        }
      }
    } catch {
      // fresh cache
    }
  }

  private async saveIndex(): Promise<void> {
    await this.ensureCacheDir();
    const payload: PersistedIndex = { version: 1, entries: [...this.entries.values()] };
    const data = Buffer.from(JSON.stringify(payload, null, 2) + "\n");
    await writeAtomic(nodeFsFacade, this.indexFile, data, uniqueTmp(this.indexFile));
  }

  // ---------- configuration & status ----------

  async getStatus(): Promise<CloudSyncStatus> {
    await this.init();
    const list = [...this.entries.values()];
    const conflicts = list.filter((e) => e.status === "conflict");
    const pendingCount = list.filter((e) => e.status === "pendingUpload" || e.status === "pendingDelete").length;
    return {
      configured: this.config.url !== "",
      enabled: this.config.enabled,
      url: this.config.url,
      autoSync: this.config.autoSync,
      hasToken: this.config.token !== "",
      online: this.online,
      syncing: this.syncing,
      lastSyncAt: this.lastSyncAt,
      lastError: this.lastError,
      pendingCount,
      conflictCount: conflicts.length,
      conflicts,
    };
  }

  async updateConfig(patch: Partial<CloudConfig>): Promise<CloudSyncStatus> {
    await this.init();
    const nextUrl = patch.url !== undefined ? normalizeUrl(patch.url) : this.config.url;
    const nextToken = patch.token !== undefined ? patch.token.trim() : this.config.token;
    const nextEnabled = patch.enabled !== undefined ? Boolean(patch.enabled) : this.config.enabled;
    const nextAutoSync = patch.autoSync !== undefined ? Boolean(patch.autoSync) : this.config.autoSync;
    this.config = { enabled: nextEnabled, url: nextUrl, token: nextToken, autoSync: nextAutoSync };
    await this.saveConfig();
    if (!this.config.enabled || this.config.url === "") {
      this.online = false;
      this.lastError = null;
      return this.getStatus();
    }
    return this.syncNow();
  }

  /** Tests connectivity and auth against a URL+token without saving config. */
  async testConnection(urlRaw: string, tokenRaw?: string): Promise<{ ok: boolean; version?: string; error?: string }> {
    await this.init();
    const url = normalizeUrl(urlRaw);
    const token = tokenRaw !== undefined && tokenRaw !== "" ? tokenRaw.trim() : this.config.token;
    if (url === "") return { ok: false, error: "ingresá la URL del servidor de nube" };
    try {
      const res = await this.cloudFetch(url, token, "/api/cloud/health", { method: "GET" });
      if (res.status === 401) return { ok: false, error: "token inválido o rechazado (401)" };
      if (!res.ok) return { ok: false, error: `respuesta HTTP ${res.status}` };
      const body = (await res.json()) as { ok?: boolean; version?: string };
      if (!body.ok) return { ok: false, error: "el servidor no respondió como Vector Cloud" };
      return { ok: true, ...(typeof body.version === "string" ? { version: body.version } : {}) };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  /**
   * Pairs with a Vector Cloud server (1-click local / Tailscale Serve, or 6-digit code over LAN),
   * saves the returned URL+token into `cloud.json`, and runs an immediate sync.
   */
  async pairWithServer(
    urlRaw: string,
    opts: { code?: string; localCloudUrl?: string; localCloudToken?: string } = {},
  ): Promise<CloudSyncStatus> {
    await this.init();
    const url = normalizeUrl(urlRaw);
    if (url === "") throw new CloudError(400, "INVALID_OPERATION", "falta la URL del servidor de nube");

    // 1-click pairing against this machine's own local cloud server.
    if (opts.localCloudUrl !== undefined && normalizeUrl(opts.localCloudUrl) === url) {
      return this.updateConfig({
        enabled: true,
        url,
        token: opts.localCloudToken ?? "",
        autoSync: true,
      });
    }

    let res: Response;
    try {
      res = await this.cloudFetch(url, "", "/api/cloud/pair/claim", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ...(opts.code !== undefined && opts.code.trim() !== "" ? { code: opts.code.trim() } : {}),
          deviceName: hostname(),
        }),
      });
    } catch (e) {
      throw new CloudError(400, "CLOUD_OFFLINE", e instanceof Error ? e.message : "no se pudo conectar con el servidor");
    }

    const body = (await res.json().catch(() => ({}))) as { ok?: boolean; token?: string; code?: string; detail?: string };
    if (!res.ok || body.ok !== true) {
      throw new CloudError(
        res.status === 401 ? 401 : 400,
        body.code ?? "INVALID_PAIR_CODE",
        body.detail ?? `no se pudo vincular (HTTP ${res.status})`,
      );
    }
    return this.updateConfig({
      enabled: true,
      url,
      token: typeof body.token === "string" ? body.token : "",
      autoSync: true,
    });
  }

  // ---------- HTTP helper ----------

  private async cloudFetch(
    baseUrl: string,
    token: string,
    path: string,
    init: RequestInit = {},
  ): Promise<Response> {
    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const headers = new Headers(init.headers);
      if (token !== "") headers.set("Authorization", `Bearer ${token}`);
      return await this.fetchFn(`${baseUrl}${path}`, { ...init, headers, signal: controller.signal });
    } finally {
      clearTimeout(t);
    }
  }

  private async remoteFetch(path: string, init: RequestInit = {}): Promise<Response> {
    if (!this.config.enabled || this.config.url === "") {
      throw new CloudError(400, "CLOUD_NOT_CONFIGURED", "la nube no está configurada");
    }
    return this.cloudFetch(this.config.url, this.config.token, path, init);
  }

  // ---------- path recognition ----------

  /** Maps a local file path inside `cloud-cache/{projects,templates}/` back to `{ kind, id }`, or `null`. */
  async identifyCachedPath(filePath: string): Promise<{ kind: CloudItemKind; id: string } | null> {
    await this.init();
    let root: string;
    try {
      root = await this.ensureCacheDir();
    } catch {
      return null;
    }
    const normalized = resolve(filePath);
    if (!isInside(root, normalized)) return null;
    const rel = relative(root, normalized).split(sep).join("/");
    if (rel.startsWith("projects/")) {
      const id = rel.slice("projects/".length);
      try {
        validateCloudItemId("project", id);
        return { kind: "project", id };
      } catch {
        return null;
      }
    }
    if (rel.startsWith("templates/")) {
      const id = rel.slice("templates/".length);
      try {
        validateCloudItemId("template", id);
        return { kind: "template", id };
      } catch {
        return null;
      }
    }
    return null;
  }

  // ---------- item listing, opening, creating, saving ----------

  async listItems(kind: CloudItemKind): Promise<CloudIndexEntry[]> {
    await this.init();
    return [...this.entries.values()]
      .filter((e) => e.kind === kind && e.status !== "pendingDelete")
      .sort((a, b) => b.mtimeMs - a.mtimeMs || a.id.localeCompare(b.id));
  }

  /**
   * Prepares a cloud project or template to be opened by `Workspace`:
   * - If online and remote has a newer hash (while local has no unsynced edits), downloads it.
   * - If offline and already cached locally, returns the cached path immediately.
   */
  async prepareOpen(kind: CloudItemKind, rawId: string): Promise<{ path: string; entry: CloudIndexEntry }> {
    await this.init();
    const { id } = validateCloudItemId(kind, rawId);
    const key = entryKey(kind, id);
    let entry = this.entries.get(key);
    const localPath = await this.localPathFor(kind, id);
    const hasLocalFile = await stat(localPath)
      .then((s) => s.isFile())
      .catch(() => false);

    const needsDownload =
      !hasLocalFile ||
      entry === undefined ||
      entry.status === "remoteOnly" ||
      (entry.status === "synced" && entry.serverHash !== null && entry.serverHash !== entry.localHash);

    if (needsDownload && this.config.enabled && this.config.url !== "") {
      try {
        entry = await this.downloadToCache(kind, id);
        this.online = true;
        this.lastError = null;
        return { path: localPath, entry };
      } catch (e) {
        if (!hasLocalFile || entry === undefined) {
          if (e instanceof CloudError) throw e;
          this.online = false;
          this.lastError = e instanceof Error ? e.message : String(e);
          throw new CloudError(404, "CLOUD_OFFLINE", "sin conexión con la nube y el archivo no está en caché local");
        }
        // Offline fallback: open the local cached copy cleanly.
        this.online = false;
      }
    }

    if (!hasLocalFile || entry === undefined) {
      throw new CloudError(404, "FILE_NOT_FOUND", `el archivo ${id} no está en caché local`);
    }
    return { path: localPath, entry };
  }

  /**
   * Reserves the local cache path for creating/saving a new cloud project or template.
   * Works even when offline; the subsequent save triggers `notifyLocalSaved`.
   */
  async prepareTarget(kind: CloudItemKind, rawId: string): Promise<{ path: string; id: string; exists: boolean }> {
    await this.init();
    const { id } = validateCloudItemId(kind, rawId);
    const localPath = await this.localPathFor(kind, id);
    await mkdir(dirname(localPath), { recursive: true });
    const existingEntry = this.entries.get(entryKey(kind, id));
    const existsOnDisk = await stat(localPath)
      .then((s) => s.isFile())
      .catch(() => false);
    const exists = existsOnDisk || (existingEntry !== undefined && existingEntry.status !== "pendingDelete");
    return { path: localPath, id, exists };
  }

  /**
   * Called whenever `Workspace` writes (create / newFromTemplate / save / save copy) to `filePath`.
   * If `filePath` is inside `cloud-cache/`, updates local metadata, marks `pendingUpload`,
   * and tries to push immediately when the cloud is enabled.
   * With `waitPushMs`, returns promptly if the network stalls while the push finishes in the background.
   */
  async notifyLocalSaved(filePath: string, opts: { waitPushMs?: number } = {}): Promise<CloudIndexEntry | null> {
    const match = await this.identifyCachedPath(filePath);
    if (match === null) return null;
    const { kind, id } = match;
    const key = entryKey(kind, id);
    const localPath = await this.localPathFor(kind, id);

    let bytes: Uint8Array;
    let st;
    try {
      [bytes, st] = await Promise.all([readFile(localPath).then((b) => new Uint8Array(b)), stat(localPath)]);
    } catch {
      return null;
    }
    const parsed = readVct(bytes);
    const localHash = sha256(bytes);
    const { name, folder } = validateCloudItemId(kind, id);
    const prev = this.entries.get(key);

    const next: CloudIndexEntry = {
      kind,
      id,
      name,
      folder,
      localPath,
      baseHash: prev?.baseHash ?? null,
      localHash,
      serverHash: prev?.serverHash ?? null,
      size: st.size,
      mtimeMs: st.mtimeMs,
      widthMm: parsed.document.page.width,
      heightMm: parsed.document.page.height,
      colorMode: parsed.document.colorMode,
      hasPreview: true,
      status: prev?.baseHash === localHash ? "synced" : "pendingUpload",
    };
    this.entries.set(key, next);
    await this.saveIndex();

    if (next.status === "pendingUpload" && this.config.enabled && this.config.url !== "") {
      const pushPromise = this.pushItem(kind, id).catch(() => next);
      if (opts.waitPushMs !== undefined && opts.waitPushMs > 0) {
        let timer: NodeJS.Timeout | undefined;
        const raced = await Promise.race([
          pushPromise,
          new Promise<CloudIndexEntry>((res) => {
            timer = setTimeout(() => res(next), opts.waitPushMs);
            timer.unref?.();
          }),
        ]);
        if (timer !== undefined) clearTimeout(timer);
        return raced;
      }
      return pushPromise;
    }
    return next;
  }

  /** Deletes a cloud item (immediately if online, or queues `pendingDelete` when offline). */
  async deleteItem(kind: CloudItemKind, rawId: string): Promise<void> {
    await this.init();
    const { id } = validateCloudItemId(kind, rawId);
    const key = entryKey(kind, id);
    const entry = this.entries.get(key);
    const localPath = await this.localPathFor(kind, id);
    await unlink(localPath).catch(() => undefined);

    if (entry === undefined) return;
    if (entry.baseHash === null && entry.serverHash === null) {
      // Never reached the server: remove immediately.
      this.entries.delete(key);
      await this.saveIndex();
      return;
    }

    if (this.config.enabled && this.config.url !== "") {
      try {
        const headers: Record<string, string> = {};
        if (entry.baseHash !== null) headers["If-Match"] = `"${entry.baseHash}"`;
        const res = await this.remoteFetch(encodeItemPath(kind, id), { method: "DELETE", headers });
        if (res.ok || res.status === 404) {
          this.entries.delete(key);
          this.online = true;
          this.lastError = null;
          await this.saveIndex();
          return;
        }
        if (res.status === 409) {
          const body = (await res.json().catch(() => ({}))) as { serverHash?: string | null };
          entry.status = "conflict";
          entry.serverHash = body.serverHash ?? entry.serverHash;
          entry.lastError = "el archivo cambió en la nube antes de eliminarlo";
          await this.saveIndex();
          return;
        }
      } catch (e) {
        this.online = false;
        this.lastError = e instanceof Error ? e.message : String(e);
      }
    }

    entry.status = "pendingDelete";
    entry.localHash = null;
    delete entry.localPath;
    await this.saveIndex();
  }

  /**
   * Returns `preview.png` from the local cached ZIP (rendering on demand if not embedded),
   * else from the local `.previews/` disk cache, else proxies from the cloud server and caches it.
   */
  async getPreview(kind: CloudItemKind, rawId: string): Promise<{ png: Uint8Array; hash: string }> {
    await this.init();
    const { id } = validateCloudItemId(kind, rawId);
    const localPath = await this.localPathFor(kind, id);
    try {
      const bytes = new Uint8Array(await readFile(localPath));
      const parsed = readVct(bytes);
      const hash = sha256(bytes);
      if (parsed.preview && parsed.preview.byteLength > 0) {
        return { png: parsed.preview, hash };
      }
      const cached = this.renderedPreviews.get(hash);
      if (cached !== undefined) return { png: cached, hash };
      const png = await renderPreviewPng(parsed);
      if (this.renderedPreviews.size >= 64) {
        const oldest = this.renderedPreviews.keys().next().value;
        if (oldest !== undefined) this.renderedPreviews.delete(oldest);
      }
      this.renderedPreviews.set(hash, png);
      return { png, hash };
    } catch {
      // fall through to cached remote preview or remote fetch
    }

    const entry = this.entries.get(entryKey(kind, id));
    if (entry?.serverHash) {
      const cachedPath = await this.previewCachePath(entry.serverHash);
      if (cachedPath !== null) {
        try {
          const png = new Uint8Array(await readFile(cachedPath));
          if (png.byteLength > 0) return { png, hash: entry.serverHash };
        } catch {
          // cache miss
        }
      }
    }

    const res = await this.remoteFetch(`${encodeItemPath(kind, id)}/preview`, { method: "GET" });
    if (res.status === 404) throw new CloudError(404, "PREVIEW_NOT_FOUND", id);
    if (!res.ok) throw new CloudError(400, `HTTP_${res.status}`, "no se pudo leer la miniatura");
    const png = new Uint8Array(await res.arrayBuffer());
    const hash = normalizeEtag(res.headers.get("etag") ?? undefined) ?? entry?.serverHash ?? sha256(png);
    const cachePath = await this.previewCachePath(hash);
    if (cachePath !== null && png.byteLength > 0) {
      await writeAtomic(nodeFsFacade, cachePath, png, uniqueTmp(cachePath)).catch(() => undefined);
    }
    return { png, hash };
  }

  // ---------- push / pull / conflict resolution ----------

  private async downloadToCache(kind: CloudItemKind, id: string): Promise<CloudIndexEntry> {
    const res = await this.remoteFetch(encodeItemPath(kind, id), { method: "GET" });
    if (res.status === 404) throw new CloudError(404, "FILE_NOT_FOUND", id);
    if (res.status === 401) throw new CloudError(401, "UNAUTHORIZED", "token de nube inválido");
    if (!res.ok) throw new CloudError(400, `HTTP_${res.status}`, `error al descargar ${id}`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    const parsed = readVct(bytes);
    const hash = normalizeEtag(res.headers.get("etag") ?? undefined) ?? sha256(bytes);
    const localPath = await this.localPathFor(kind, id);
    await mkdir(dirname(localPath), { recursive: true });
    const stamp = (await writeAtomic(nodeFsFacade, localPath, bytes, uniqueTmp(localPath))) ?? {
      mtimeMs: Date.now(),
      size: bytes.byteLength,
    };
    const { name, folder } = validateCloudItemId(kind, id);
    const entry: CloudIndexEntry = {
      kind,
      id,
      name,
      folder,
      localPath,
      baseHash: hash,
      localHash: hash,
      serverHash: hash,
      size: stamp.size,
      mtimeMs: stamp.mtimeMs,
      widthMm: parsed.document.page.width,
      heightMm: parsed.document.page.height,
      colorMode: parsed.document.colorMode,
      hasPreview: true,
      status: "synced",
    };
    this.entries.set(entryKey(kind, id), entry);
    await this.saveIndex();
    return entry;
  }

  private async pushItem(kind: CloudItemKind, id: string, force = false): Promise<CloudIndexEntry> {
    const key = entryKey(kind, id);
    const entry = this.entries.get(key);
    if (entry === undefined) throw new CloudError(404, "FILE_NOT_FOUND", id);
    const localPath = entry.localPath ?? (await this.localPathFor(kind, id));
    const bytes = new Uint8Array(await readFile(localPath));
    const localHash = sha256(bytes);
    const headers: Record<string, string> = { "content-type": "application/octet-stream" };
    if (!force) {
      if (entry.baseHash !== null) headers["If-Match"] = `"${entry.baseHash}"`;
      else headers["If-None-Match"] = "*";
    }

    try {
      const res = await this.remoteFetch(encodeItemPath(kind, id), { method: "PUT", headers, body: Buffer.from(bytes) });
      if (res.status === 401) {
        this.online = false;
        this.lastError = "token de nube inválido (401)";
        entry.lastError = this.lastError;
        await this.saveIndex();
        return entry;
      }
      if (res.status === 409) {
        const body = (await res.json().catch(() => ({}))) as { serverHash?: string | null; detail?: string };
        this.online = true;
        entry.status = "conflict";
        entry.localHash = localHash;
        entry.serverHash = body.serverHash ?? entry.serverHash;
        entry.lastError = body.detail ?? "conflicto con la versión de la nube";
        await this.saveIndex();
        return entry;
      }
      if (!res.ok) {
        entry.lastError = `HTTP ${res.status}`;
        await this.saveIndex();
        return entry;
      }
      const meta = (await res.json()) as CloudItemMeta;
      this.online = true;
      this.lastError = null;
      entry.baseHash = meta.hash;
      entry.localHash = meta.hash;
      entry.serverHash = meta.hash;
      entry.size = meta.size;
      entry.mtimeMs = meta.mtimeMs;
      entry.widthMm = meta.widthMm;
      entry.heightMm = meta.heightMm;
      entry.colorMode = meta.colorMode;
      entry.hasPreview = meta.hasPreview;
      entry.status = "synced";
      delete entry.lastError;
      await this.saveIndex();
      return entry;
    } catch (e) {
      this.online = false;
      this.lastError = e instanceof Error ? e.message : String(e);
      entry.status = "pendingUpload";
      entry.localHash = localHash;
      await this.saveIndex();
      return entry;
    }
  }

  /**
   * Resolves a conflicted cloud item using one of three strategies:
   * - `overwriteCloud`: pushes local bytes unconditionally to the server.
   * - `useCloud`: downloads the server version, replacing the local cached copy.
   * - `saveAsCopy`: saves local bytes under a new unique cloud id and pulls the server version to the original id.
   */
  async resolveConflict(
    kind: CloudItemKind,
    rawId: string,
    strategy: ConflictStrategy,
  ): Promise<{ entry: CloudIndexEntry; copyEntry?: CloudIndexEntry; localPath: string }> {
    await this.init();
    const { id } = validateCloudItemId(kind, rawId);
    const key = entryKey(kind, id);
    const entry = this.entries.get(key);
    if (entry === undefined) throw new CloudError(404, "FILE_NOT_FOUND", id);

    if (strategy === "overwriteCloud") {
      const updated = await this.pushItem(kind, id, true);
      if (updated.status !== "synced") {
        throw new CloudError(400, "CLOUD_OFFLINE", updated.lastError ?? "no se pudo subir la versión local");
      }
      return { entry: updated, localPath: updated.localPath ?? (await this.localPathFor(kind, id)) };
    }

    if (strategy === "useCloud") {
      const pulled = await this.downloadToCache(kind, id);
      return { entry: pulled, localPath: pulled.localPath! };
    }

    // saveAsCopy: preserve local edits under a new cloud id, then pull the remote version to the original id.
    const localPath = entry.localPath ?? (await this.localPathFor(kind, id));
    const localBytes = new Uint8Array(await readFile(localPath));
    const existingIds = new Set([...this.entries.values()].filter((e) => e.kind === kind).map((e) => e.id));
    const copyId = makeCopyId(kind, id, existingIds);
    const copyPath = await this.localPathFor(kind, copyId);
    await mkdir(dirname(copyPath), { recursive: true });
    await writeAtomic(nodeFsFacade, copyPath, localBytes, uniqueTmp(copyPath));
    const copyEntry = (await this.notifyLocalSaved(copyPath))!;
    const pulled = await this.downloadToCache(kind, id);
    return { entry: pulled, copyEntry, localPath: pulled.localPath! };
  }

  // ---------- full sync cycle ----------

  /** Runs one serialized sync cycle: health → projects → full mirror of global templates → shared fonts. */
  async syncNow(): Promise<CloudSyncStatus> {
    await this.init();
    const run = async () => {
      if (!this.config.enabled || this.config.url === "") {
        this.online = false;
        return;
      }
      this.syncing = true;
      try {
        const health = await this.remoteFetch("/api/cloud/health", { method: "GET" });
        if (health.status === 401) {
          this.online = false;
          this.lastError = "token de nube inválido (401)";
          return;
        }
        if (!health.ok) {
          this.online = false;
          this.lastError = `error de nube HTTP ${health.status}`;
          return;
        }
        this.online = true;
        this.lastError = null;

        await this.syncKind("project", false);
        await this.syncKind("template", true);
        await this.syncFonts();
        await this.syncEffectPresets();

        this.lastSyncAt = Date.now();
        await this.saveIndex();
      } catch (e) {
        this.online = false;
        this.lastError = e instanceof Error ? e.message : String(e);
      } finally {
        this.syncing = false;
      }
    };

    const next = this.syncChain.then(run, run);
    this.syncChain = next.catch(() => undefined);
    await next;
    return this.getStatus();
  }

  private async syncKind(kind: CloudItemKind, mirrorAll: boolean): Promise<void> {
    // 1. Push any local pending uploads and pending deletes first.
    for (const entry of [...this.entries.values()]) {
      if (entry.kind !== kind) continue;
      if (entry.status === "pendingUpload") {
        await this.pushItem(kind, entry.id);
      } else if (entry.status === "pendingDelete") {
        const headers: Record<string, string> = {};
        if (entry.baseHash !== null) headers["If-Match"] = `"${entry.baseHash}"`;
        const res = await this.remoteFetch(encodeItemPath(kind, entry.id), { method: "DELETE", headers });
        if (res.ok || res.status === 404) {
          this.entries.delete(entryKey(kind, entry.id));
        } else if (res.status === 409) {
          const body = (await res.json().catch(() => ({}))) as { serverHash?: string | null };
          entry.status = "conflict";
          entry.serverHash = body.serverHash ?? entry.serverHash;
          entry.lastError = "el archivo cambió en la nube antes de eliminarlo";
        }
      }
    }

    // 2. Fetch remote catalog and reconcile.
    const res = await this.remoteFetch(`/api/cloud/items?kind=${kind}`, { method: "GET" });
    if (!res.ok) return;
    const { items } = (await res.json()) as { items: CloudItemMeta[] };
    const remoteById = new Map<string, CloudItemMeta>(items.map((it) => [it.id, it]));

    // Remove entries that were deleted remotely (only if local had no unsynced edits).
    for (const [key, entry] of [...this.entries.entries()]) {
      if (entry.kind !== kind) continue;
      if (remoteById.has(entry.id)) continue;
      if (entry.status === "synced" || entry.status === "remoteOnly") {
        if (entry.localPath) await unlink(entry.localPath).catch(() => undefined);
        this.entries.delete(key);
      }
    }

    // Merge remote items into index.
    for (const remote of items) {
      const key = entryKey(kind, remote.id);
      const local = this.entries.get(key);

      if (local === undefined) {
        if (mirrorAll) {
          await this.downloadToCache(kind, remote.id);
        } else {
          this.entries.set(key, {
            kind,
            id: remote.id,
            name: remote.name,
            folder: remote.folder,
            baseHash: null,
            localHash: null,
            serverHash: remote.hash,
            size: remote.size,
            mtimeMs: remote.mtimeMs,
            widthMm: remote.widthMm,
            heightMm: remote.heightMm,
            colorMode: remote.colorMode,
            hasPreview: remote.hasPreview,
            status: "remoteOnly",
          });
        }
        continue;
      }

      local.serverHash = remote.hash;
      if (local.status === "pendingUpload" || local.status === "conflict" || local.status === "pendingDelete") {
        continue;
      }
      if (mirrorAll) {
        const localPath = local.localPath ?? (await this.localPathFor(kind, remote.id));
        const exists = await stat(localPath)
          .then((s) => s.isFile())
          .catch(() => false);
        if (!exists || local.localHash !== remote.hash) {
          await this.downloadToCache(kind, remote.id);
        }
      } else {
        local.size = remote.size;
        local.mtimeMs = remote.mtimeMs;
        local.widthMm = remote.widthMm;
        local.heightMm = remote.heightMm;
        local.colorMode = remote.colorMode;
        local.hasPreview = remote.hasPreview;
      }
    }
  }

  private async syncFonts(): Promise<void> {
    if (this.systemFonts === undefined) return;
    const res = await this.remoteFetch("/api/cloud/fonts", { method: "GET" });
    if (!res.ok) return;
    const { fonts } = (await res.json()) as { fonts: CloudFontMeta[] };
    const userDir = this.systemFonts.userFontsDir;

    // 1. Download remote fonts missing or changed locally.
    const remoteByName = new Map(fonts.map((f) => [f.name, f]));
    for (const font of fonts) {
      const dest = join(userDir, font.name);
      let same = false;
      try {
        const cur = new Uint8Array(await readFile(dest));
        same = sha256(cur) === font.hash;
      } catch {
        // not present locally yet
      }
      if (same) continue;
      const dl = await this.remoteFetch(`/api/cloud/fonts/${encodeURIComponent(font.name)}`, { method: "GET" });
      if (!dl.ok) continue;
      const bytes = new Uint8Array(await dl.arrayBuffer());
      await this.systemFonts.addUserFont(font.name, bytes).catch(() => undefined);
    }

    // 2. Upload local user fonts missing on the cloud server.
    let localNames: string[] = [];
    try {
      localNames = await readdir(userDir);
    } catch {
      return;
    }
    for (const name of localNames) {
      const ext = extname(name).toLowerCase();
      if (ext !== ".ttf" && ext !== ".otf") continue;
      if (remoteByName.has(name)) continue;
      try {
        const bytes = new Uint8Array(await readFile(join(userDir, name)));
        await this.remoteFetch(`/api/cloud/fonts/${encodeURIComponent(basename(name))}`, {
          method: "PUT",
          headers: { "content-type": "application/octet-stream" },
          body: Buffer.from(bytes),
        });
      } catch {
        // best-effort font upload
      }
    }
  }

  private async syncEffectPresetsOnly(): Promise<void> {
    await this.init();
    if (!this.config.enabled || this.config.url === "" || this.effectPresets === undefined) return;
    const next = this.syncChain.then(
      () => this.syncEffectPresets(),
      () => this.syncEffectPresets(),
    );
    this.syncChain = next.catch(() => undefined);
    await next;
  }

  private async syncEffectPresets(): Promise<void> {
    if (this.effectPresets === undefined) return;
    let res: Response;
    try {
      res = await this.remoteFetch("/api/cloud/presets/effects", { method: "GET" });
    } catch {
      return;
    }
    if (!res.ok) return;
    let parsedRemote;
    try {
      parsedRemote = EffectPresetLibrarySchema.safeParse(await res.json());
    } catch {
      return;
    }
    if (!parsedRemote.success) return;

    const local = await this.effectPresets.readLibrary();
    const { merged, changedLocal, changedRemote } = mergeEffectPresetLibraries(local, parsedRemote.data);
    if (changedLocal) {
      await this.effectPresets.saveLibrary(merged);
    }
    if (changedRemote) {
      try {
        const putRes = await this.remoteFetch("/api/cloud/presets/effects", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(merged),
        });
        if (putRes.ok) {
          const serverMerged = EffectPresetLibrarySchema.safeParse(await putRes.json());
          if (serverMerged.success) {
            const after = mergeEffectPresetLibraries(merged, serverMerged.data);
            if (after.changedLocal) await this.effectPresets.saveLibrary(after.merged);
          }
        }
      } catch {
        // best-effort preset upload; will reconcile on next sync
      }
    }
  }
}
