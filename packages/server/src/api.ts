import type { IncomingMessage, ServerResponse } from "node:http";
import { mkdir, readdir, readFile, realpath, stat, unlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { readVct, TraceOptionsSchema, type ColorMode } from "@vector/core";
import { canonicalPath, isDocPath, isUntitledPath } from "./paths";
import { discoverCloudServers, type ActivePairing, type CloudPairingManager } from "./cloud/pairing";
import type { CloudServiceConfig, CloudServiceManager } from "./cloud/service";
import { CloudError, normalizeEtag, type CloudItemKind } from "./cloud/storage";
import type { CloudSyncManager, ConflictStrategy } from "./cloud/sync";
import { EffectPresetError, type EffectPresetStore } from "./effect-presets";
import type { SystemFonts } from "./fonts/system";
import { isEnoent } from "./fs";
import { toVectorError } from "./protocol";
import type { TerminalManager } from "./terminal/manager";
import type { OperationSource, Workspace } from "./workspace";

export type ServerInfo = {
  version: string;
  port: number;
  pid: number;
  hubFile: string | null;
  cloudEnabled?: boolean;
  cloudMcpEnabled?: boolean;
  projectDir?: string;
  openDocuments: {
    path: string;
    dirty: boolean;
    name?: string;
    unsaved?: boolean;
    openedBy?: OperationSource;
    mcpActive?: boolean;
    mcpClient?: string;
  }[];
  mcpClients: number;
  mcpClientNames?: string[];
  editorClients: number;
};

/**
 * The editor's HTTP API (`GET` only; the hub checks `Host` and `Origin` before calling it). Errors
 * are `{code, detail?}` JSON with status 400 (bad request, unreadable folder, bad PDF page/dpi) or
 * 404 (unknown route, document not open, unknown asset).
 *
 * - `/api/fs/list?dir=<abs>&kinds=vct,image,pdf,svg` → `{dir, parent, entries}`: folders and the
 *   files of the requested kinds (default `vct`; any case; `image` = png/jpg/jpeg/webp), no hidden
 *   entries, folders first, then alphabetical. Without `dir`, the home folder.
 * - `/api/fonts` → `{families: [{family, faces: [{weight, style}]}]}`: system fonts, families
 *   alphabetical, faces by weight.
 * - `/api/fonts/file?family=&weight=&style=` → the bytes of the best matching face (`font/ttf` or
 *   `font/otf`); 404 `FONT_NOT_FOUND`.
 * - `/api/pdf/info?path=<abs>` → `{pageCount, pages: [{width, height}]}` in mm; 400 `INVALID_PDF` or
 *   `FILE_NOT_FOUND`.
 * - `/api/doc/asset?path=<vct>&id=<asset>` → the asset's bytes with its mime.
 * - `/api/doc/reference?path=<vct>&asset=<id>&page=<n>&dpi=<n>` → the PDF page as PNG (dpi 36–300,
 *   default 150; page default 1).
 */

export type FileKind = "vct" | "vctt" | "image" | "pdf" | "svg";
export type DirEntry = {
  name: string;
  kind: "dir" | FileKind;
  mtimeMs: number;
  size: number;
  openedBy?: OperationSource;
  mcpActive?: boolean;
  mcpClient?: string;
};
export type DirListing = { dir: string; parent: string | null; entries: DirEntry[] };

export type FileMeta = {
  path: string;
  exists: boolean;
  widthMm?: number;
  heightMm?: number;
  colorMode?: ColorMode;
  hasPreview?: boolean;
  mtimeMs?: number;
  size?: number;
};

type CachedFileMeta = {
  mtimeMs: number;
  size: number;
  widthMm: number;
  heightMm: number;
  colorMode: ColorMode;
  hasPreview: boolean;
};

type CachedFilePreview = {
  mtimeMs: number;
  size: number;
  png: Uint8Array;
};

const MAX_META_CACHE = 128;
const MAX_PREVIEW_CACHE = 64;
const MAX_META_PATHS = 50;
const fileMetaCache = new Map<string, CachedFileMeta>();
const filePreviewCache = new Map<string, CachedFilePreview>();

function cacheSet<K, V>(map: Map<K, V>, key: K, value: V, limit: number): void {
  if (map.has(key)) map.delete(key);
  else if (map.size >= limit) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, value);
}

async function inspectLocalVct(rawPath: string): Promise<FileMeta> {
  if (!isAbsolute(rawPath) || !/\.vctt?$/i.test(rawPath)) {
    return { path: rawPath, exists: false };
  }
  let canon: string;
  let st;
  try {
    canon = await canonicalPath(resolve(rawPath));
    st = await stat(canon);
    if (!st.isFile()) return { path: rawPath, exists: false };
  } catch {
    return { path: rawPath, exists: false };
  }
  const hit = fileMetaCache.get(canon);
  if (hit !== undefined && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
    return {
      path: rawPath,
      exists: true,
      widthMm: hit.widthMm,
      heightMm: hit.heightMm,
      colorMode: hit.colorMode,
      hasPreview: hit.hasPreview,
      mtimeMs: hit.mtimeMs,
      size: hit.size,
    };
  }
  try {
    const bytes = new Uint8Array(await readFile(canon));
    const parsed = readVct(bytes);
    const entry: CachedFileMeta = {
      mtimeMs: st.mtimeMs,
      size: st.size,
      widthMm: parsed.document.page.width,
      heightMm: parsed.document.page.height,
      colorMode: parsed.document.colorMode,
      hasPreview: true,
    };
    cacheSet(fileMetaCache, canon, entry, MAX_META_CACHE);
    return { path: rawPath, exists: true, ...entry };
  } catch {
    return { path: rawPath, exists: true, hasPreview: false, mtimeMs: st.mtimeMs, size: st.size };
  }
}

async function readLocalVctPreview(path: string): Promise<{ png: Uint8Array; etag: string }> {
  let st;
  try {
    st = await stat(path);
    if (!st.isFile()) throw new ApiError(404, "FILE_NOT_FOUND", path);
  } catch (e) {
    if (e instanceof ApiError) throw e;
    if (isEnoent(e)) throw new ApiError(404, "FILE_NOT_FOUND", path);
    throw new ApiError(400, "FILE_NOT_FOUND", `${path}: ${message(e)}`);
  }
  const etag = `${Math.trunc(st.mtimeMs)}-${st.size}`;
  const hit = filePreviewCache.get(path);
  if (hit !== undefined && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
    return { png: hit.png, etag };
  }
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await readFile(path));
  } catch (e) {
    if (isEnoent(e)) throw new ApiError(404, "FILE_NOT_FOUND", path);
    throw new ApiError(400, "FILE_NOT_FOUND", `${path}: ${message(e)}`);
  }
  const parsed = readVct(bytes);
  const png =
    parsed.preview && parsed.preview.byteLength > 0
      ? parsed.preview
      : await (await import("./render/png")).renderPreviewPng(parsed);
  cacheSet(filePreviewCache, path, { mtimeMs: st.mtimeMs, size: st.size, png }, MAX_PREVIEW_CACHE);
  cacheSet(
    fileMetaCache,
    path,
    {
      mtimeMs: st.mtimeMs,
      size: st.size,
      widthMm: parsed.document.page.width,
      heightMm: parsed.document.page.height,
      colorMode: parsed.document.colorMode,
      hasPreview: true,
    },
    MAX_META_CACHE,
  );
  return { png, etag };
}

const DEFAULT_DPI = 150;
const MIN_DPI = 36;
const MAX_DPI = 300;
const MAX_FONT_BYTES = 15 * 1024 * 1024;
const MAX_PDF_BYTES = 45 * 1024 * 1024;

async function readJsonBody(req: IncomingMessage, maxRawBytes: number): Promise<Record<string, unknown>> {
  // Base64 inflates by ~4/3 plus JSON envelope overhead.
  const limit = Math.ceil((maxRawBytes * 4) / 3) + 64 * 1024;
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > limit) throw new ApiError(400, "INVALID_OPERATION", "cuerpo demasiado grande");
    chunks.push(buf);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new ApiError(400, "INVALID_OPERATION", "JSON inválido");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new ApiError(400, "INVALID_OPERATION", "se esperaba un objeto JSON");
  }
  return parsed as Record<string, unknown>;
}

function decodeBase64Field(body: Record<string, unknown>, field: string, maxBytes: number): Uint8Array {
  const raw = body[field];
  if (typeof raw !== "string" || raw.length === 0) throw new ApiError(400, "INVALID_OPERATION", `falta ${field}`);
  const bytes = new Uint8Array(Buffer.from(raw, "base64"));
  if (bytes.byteLength === 0 || bytes.byteLength > maxBytes) {
    throw new ApiError(400, "INVALID_OPERATION", `${field} excede el límite (${Math.round(maxBytes / (1024 * 1024))} MB)`);
  }
  return bytes;
}

class ApiError extends Error {
  constructor(
    readonly status: 400 | 404,
    readonly code: string,
    readonly detail?: string,
  ) {
    super(code);
  }
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const data = Buffer.from(JSON.stringify(body));
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": data.length,
    "cache-control": "no-store",
  });
  res.end(data);
}

function sendBytes(res: ServerResponse, type: string, bytes: Uint8Array, extraHeaders: Record<string, string> = {}): void {
  res.writeHead(200, {
    "content-type": type,
    "content-length": bytes.byteLength,
    "cache-control": "no-store",
    ...extraHeaders,
  });
  res.end(bytes);
}

function absoluteParam(params: URLSearchParams, name: string): string {
  const v = params.get(name);
  if (v === null || v === "") throw new ApiError(400, "INVALID_PATH", `falta ${name}`);
  if (!isAbsolute(v)) throw new ApiError(400, "INVALID_PATH", `${name} no es una ruta absoluta: ${v}`);
  return resolve(v);
}

async function vctParam(params: URLSearchParams): Promise<string> {
  const path = absoluteParam(params, "path");
  if (!/\.vctt?$/i.test(path)) throw new ApiError(400, "INVALID_PATH", `no es un .vct ni .vctt: ${path}`);
  return canonicalPath(path);
}

async function docSessionParam(params: URLSearchParams): Promise<string> {
  const raw = params.get("path");
  if (raw === null || raw === "") throw new ApiError(400, "INVALID_PATH", "falta path");
  if (isUntitledPath(raw)) return raw;
  return vctParam(params);
}

function stringParam(params: URLSearchParams, name: string): string {
  const v = params.get(name);
  if (v === null || v === "") throw new ApiError(400, "INVALID_OPERATION", `falta ${name}`);
  return v;
}

const FILE_KINDS: readonly FileKind[] = ["vct", "vctt", "image", "pdf", "svg"];
const DEFAULT_LIST_KINDS: ReadonlySet<FileKind> = new Set<FileKind>(["vct", "vctt"]);

function kindOf(name: string): FileKind | undefined {
  if (/\.vctt$/i.test(name)) return "vctt";
  if (/\.vct$/i.test(name)) return "vct";
  if (/\.(png|jpe?g|webp)$/i.test(name)) return "image";
  if (/\.pdf$/i.test(name)) return "pdf";
  if (/\.svg$/i.test(name)) return "svg";
  return undefined;
}

function kindsParam(params: URLSearchParams): Set<FileKind> {
  const raw = params.get("kinds");
  if (raw === null || raw === "") return new Set<FileKind>(DEFAULT_LIST_KINDS);
  const out = new Set<FileKind>();
  for (const k of raw.split(",")) {
    if (!(FILE_KINDS as readonly string[]).includes(k)) throw new ApiError(400, "INVALID_OPERATION", `kinds: ${k}`);
    out.add(k as FileKind);
  }
  return out;
}

export async function listDir(
  workspace: Workspace,
  requested: string,
  kinds: ReadonlySet<FileKind> = DEFAULT_LIST_KINDS,
): Promise<DirListing> {
  let dir: string;
  let names: string[];
  try {
    dir = await realpath(requested);
    names = await readdir(dir);
  } catch (e) {
    throw new ApiError(400, "FILE_NOT_FOUND", `${requested}: ${message(e)}`);
  }
  const entries: DirEntry[] = [];
  await Promise.all(
    names
      .filter((name) => !name.startsWith("."))
      .map(async (name) => {
        const full = join(dir, name);
        let st;
        try {
          st = await stat(full); // follows symlinks: a link to a folder is a folder
        } catch {
          return; // broken link, or gone meanwhile
        }
        const fileKind = st.isFile() ? kindOf(name) : undefined;
        const kind = st.isDirectory() ? "dir" : fileKind !== undefined && kinds.has(fileKind) ? fileKind : undefined;
        if (kind === undefined) return;
        const entry: DirEntry = { name, kind, mtimeMs: st.mtimeMs, size: st.size };
        if (kind === "vct" || kind === "vctt") {
          const key = await canonicalPath(full);
          if (workspace.isOpen(key)) {
            const by = workspace.openedBy(key);
            if (by !== undefined) entry.openedBy = by;
            if (workspace.isMcpActive(key)) entry.mcpActive = true;
            const mcpClient = workspace.mcpClient(key);
            if (mcpClient !== undefined) entry.mcpClient = mcpClient;
          }
        }
        entries.push(entry);
      }),
  );
  entries.sort((a, b) => {
    // Folders first; among files (of any kind) alphabetical, a consistent order whatever readdir returns.
    if ((a.kind === "dir") !== (b.kind === "dir")) return a.kind === "dir" ? -1 : 1;
    return a.name.localeCompare(b.name, "es");
  });
  const parent = dirname(dir);
  return { dir, parent: parent === dir ? null : parent, entries };
}

async function openAsset(workspace: Workspace, path: string, id: string) {
  const found = await workspace.assetBytes(path, id);
  if (found !== undefined) return found;
  if (!workspace.isOpen(path)) throw new ApiError(404, "NOT_OPEN", path);
  throw new ApiError(404, "ASSET_NOT_FOUND", `${id} en ${path}`);
}

function dpiParam(params: URLSearchParams): number {
  const raw = params.get("dpi");
  if (raw === null || raw === "") return DEFAULT_DPI;
  const dpi = Number(raw);
  if (!Number.isFinite(dpi) || dpi < MIN_DPI || dpi > MAX_DPI) {
    throw new ApiError(400, "INVALID_DPI", `${raw} (${MIN_DPI}..${MAX_DPI})`);
  }
  return dpi;
}

function pageParam(params: URLSearchParams): number {
  const raw = params.get("page");
  if (raw === null || raw === "") return 1;
  const page = Number(raw);
  if (!Number.isInteger(page) || page < 1) throw new ApiError(400, "PAGE_OUT_OF_RANGE", raw);
  return page;
}

function fontFamilies(fonts: SystemFonts) {
  return fonts.families().map((family) => ({ family, faces: fonts.faces(family) }));
}

export type LocalCloudBridge = {
  url: string;
  token?: string;
  pairing: CloudPairingManager;
};

/** Answers a `GET` or `POST /api/…` request. Never throws. */
export async function handleApi(
  res: ServerResponse,
  url: URL,
  workspace: Workspace,
  systemFonts: SystemFonts,
  opts: {
    req?: IncomingMessage;
    serverInfo?: () => ServerInfo;
    cloudSync?: CloudSyncManager;
    cloudService?: CloudServiceManager;
    localCloud?: LocalCloudBridge;
    terminal?: TerminalManager;
    effectPresets?: EffectPresetStore;
  } = {},
): Promise<void> {
  const params = url.searchParams;
  const method = opts.req?.method ?? "GET";
  const requireTerminal = (): TerminalManager => {
    if (!opts.terminal) throw new ApiError(404, "NOT_FOUND", "terminal local no inicializada");
    return opts.terminal;
  };
  const requireEffectPresets = (): EffectPresetStore => {
    if (!opts.effectPresets) throw new ApiError(404, "NOT_FOUND", "biblioteca de efectos no inicializada");
    return opts.effectPresets;
  };
  const requireCloudSync = (): CloudSyncManager => {
    if (!opts.cloudSync) throw new ApiError(404, "NOT_FOUND", "sincronización en nube no inicializada");
    return opts.cloudSync;
  };
  const requireCloudService = (): CloudServiceManager => {
    if (!opts.cloudService) throw new ApiError(404, "NOT_FOUND", "gestor de servicio Vector Cloud no inicializado");
    return opts.cloudService;
  };
  const resolveLocalCloud = async (): Promise<
    { url: string; token?: string; startPairing(): Promise<ActivePairing> } | undefined
  > => {
    if (opts.localCloud !== undefined) {
      const lc = opts.localCloud;
      return {
        url: lc.url,
        ...(lc.token !== undefined ? { token: lc.token } : {}),
        startPairing: async () => lc.pairing.start(),
      };
    }
    return opts.cloudService?.getLocalBridge();
  };
  const parseCloudKind = (v: unknown): CloudItemKind => {
    if (v === "project" || v === "template") return v;
    throw new ApiError(400, "INVALID_OPERATION", `kind inválido: ${String(v)}`);
  };
  const parseCloudId = (v: unknown): string => {
    if (typeof v !== "string" || v.trim() === "") throw new ApiError(400, "INVALID_PATH", "falta id");
    return v;
  };
  try {
    if (method === "POST") {
      switch (url.pathname) {
        case "/api/doc/trace-preview": {
          const body = await readJsonBody(opts.req!, 64 * 1024);
          const rawPath = body["path"];
          const nodeId = body["nodeId"];
          if (typeof rawPath !== "string" || !isDocPath(rawPath)) {
            throw new ApiError(400, "INVALID_PATH", "path debe ser un archivo .vct/.vctt absoluto o un documento en memoria");
          }
          if (typeof nodeId !== "string" || nodeId.trim() === "") {
            throw new ApiError(400, "INVALID_OPERATION", "falta nodeId");
          }
          const parsedOpts = body["options"] === undefined ? undefined : TraceOptionsSchema.safeParse(body["options"]);
          if (parsedOpts !== undefined && !parsedOpts.success) {
            throw new ApiError(400, "INVALID_OPERATION", parsedOpts.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
          }
          const canon = isUntitledPath(rawPath) ? rawPath : await canonicalPath(resolve(rawPath));
          const preview = await workspace.tracePreview(canon, nodeId, parsedOpts?.data);
          return sendJson(res, 200, preview);
        }
        case "/api/fonts/upload": {
          const body = await readJsonBody(opts.req!, MAX_FONT_BYTES);
          const name = body["name"];
          if (typeof name !== "string" || name.trim() === "") throw new ApiError(400, "INVALID_OPERATION", "falta name");
          const bytes = decodeBase64Field(body, "data", MAX_FONT_BYTES);
          return sendJson(res, 200, await systemFonts.addUserFont(name, bytes));
        }
        case "/api/pdf/info": {
          const body = await readJsonBody(opts.req!, MAX_PDF_BYTES);
          const bytes = decodeBase64Field(body, "data", MAX_PDF_BYTES);
          const { pdfInfo } = await import("./pdf/pdf");
          return sendJson(res, 200, await pdfInfo(bytes));
        }
        case "/api/fs/meta": {
          const body = await readJsonBody(opts.req!, 64 * 1024);
          const rawPaths = body["paths"];
          if (!Array.isArray(rawPaths)) throw new ApiError(400, "INVALID_OPERATION", "falta paths");
          const unique = [...new Set(rawPaths.filter((p): p is string => typeof p === "string"))].slice(0, MAX_META_PATHS);
          const entries = await Promise.all(unique.map((p) => inspectLocalVct(p)));
          const items: Record<string, FileMeta> = {};
          for (const e of entries) items[e.path] = e;
          return sendJson(res, 200, { items });
        }
        case "/api/cloud-sync/config": {
          const cs = requireCloudSync();
          const body = await readJsonBody(opts.req!, 64 * 1024);
          const patch: { enabled?: boolean; url?: string; token?: string; autoSync?: boolean } = {};
          if (typeof body.enabled === "boolean") patch.enabled = body.enabled;
          if (typeof body.url === "string") patch.url = body.url;
          if (typeof body.token === "string") patch.token = body.token;
          if (typeof body.autoSync === "boolean") patch.autoSync = body.autoSync;
          return sendJson(res, 200, await cs.updateConfig(patch));
        }
        case "/api/cloud-sync/test": {
          const cs = requireCloudSync();
          const body = await readJsonBody(opts.req!, 64 * 1024);
          const targetUrl = typeof body.url === "string" ? body.url : "";
          const token = typeof body.token === "string" ? body.token : undefined;
          return sendJson(res, 200, await cs.testConnection(targetUrl, token));
        }
        case "/api/cloud-sync/sync": {
          const cs = requireCloudSync();
          return sendJson(res, 200, await cs.syncNow());
        }
        case "/api/cloud-service/config": {
          const svc = requireCloudService();
          const body = await readJsonBody(opts.req!, 64 * 1024);
          const patch: Partial<CloudServiceConfig> = {};
          if (body.mode === "system" || body.mode === "app" || body.mode === "off") patch.mode = body.mode;
          if (typeof body.port === "number" && Number.isInteger(body.port) && body.port > 0 && body.port <= 65535) {
            patch.port = body.port;
          }
          if (typeof body.host === "string" && body.host.trim() !== "") patch.host = body.host.trim();
          if (typeof body.cloudDir === "string" && body.cloudDir.trim() !== "") patch.cloudDir = body.cloudDir.trim();
          return sendJson(res, 200, await svc.updateConfig(patch));
        }
        case "/api/cloud-service/restart": {
          return sendJson(res, 200, await requireCloudService().restart());
        }
        case "/api/cloud-sync/pair/start": {
          const local = await resolveLocalCloud();
          if (!local) {
            throw new ApiError(404, "NOT_FOUND", "este equipo no tiene el servidor de nube activo");
          }
          try {
            return sendJson(res, 200, await local.startPairing());
          } catch (e) {
            throw new ApiError(400, "CLOUD_UNAVAILABLE", message(e));
          }
        }
        case "/api/cloud-sync/pair/connect": {
          const cs = requireCloudSync();
          const body = await readJsonBody(opts.req!, 64 * 1024);
          const targetUrl = typeof body.url === "string" ? body.url : "";
          const code = typeof body.code === "string" ? body.code : undefined;
          const local = await resolveLocalCloud();
          return sendJson(
            res,
            200,
            await cs.pairWithServer(targetUrl, {
              ...(code !== undefined ? { code } : {}),
              ...(local !== undefined
                ? { localCloudUrl: local.url, ...(local.token !== undefined ? { localCloudToken: local.token } : {}) }
                : {}),
            }),
          );
        }
        case "/api/cloud-sync/prepare-open": {
          const cs = requireCloudSync();
          const body = await readJsonBody(opts.req!, 64 * 1024);
          return sendJson(res, 200, await cs.prepareOpen(parseCloudKind(body.kind), parseCloudId(body.id)));
        }
        case "/api/cloud-sync/prepare-target": {
          const cs = requireCloudSync();
          const body = await readJsonBody(opts.req!, 64 * 1024);
          return sendJson(res, 200, await cs.prepareTarget(parseCloudKind(body.kind), parseCloudId(body.id)));
        }
        case "/api/cloud-sync/delete": {
          const cs = requireCloudSync();
          const body = await readJsonBody(opts.req!, 64 * 1024);
          await cs.deleteItem(parseCloudKind(body.kind), parseCloudId(body.id));
          return sendJson(res, 200, { ok: true });
        }
        case "/api/terminal/sessions/create": {
          const tm = requireTerminal();
          const body = await readJsonBody(opts.req!, 64 * 1024);
          const rawDocPath = typeof body.docPath === "string" && body.docPath.trim() !== "" ? body.docPath.trim() : undefined;
          const activeDocPath = rawDocPath ?? workspace.activePath() ?? undefined;
          try {
            const session = await tm.createSession({
              ...(typeof body.agentId === "string" ? { agentId: body.agentId } : {}),
              ...(typeof body.label === "string" ? { label: body.label } : {}),
              ...(typeof body.command === "string" ? { command: body.command } : {}),
              ...(typeof body.title === "string" ? { title: body.title } : {}),
              ...(typeof body.cwd === "string" ? { cwd: body.cwd } : {}),
              ...(activeDocPath !== undefined ? { docPath: activeDocPath } : {}),
              ...(typeof body.cols === "number" ? { cols: body.cols } : {}),
              ...(typeof body.rows === "number" ? { rows: body.rows } : {}),
            });
            return sendJson(res, 200, { session });
          } catch (e) {
            throw new ApiError(400, "TERMINAL_ERROR", message(e));
          }
        }
        case "/api/terminal/mcp/install": {
          const tm = requireTerminal();
          const body = await readJsonBody(opts.req!, 16 * 1024);
          const agentId = typeof body.agentId === "string" ? body.agentId.trim() : "";
          const configPath = typeof body.configPath === "string" ? body.configPath.trim() : "";
          try {
            if (configPath !== "") {
              const custom = await tm.installCustomMcp(configPath);
              return sendJson(res, 200, { custom });
            }
            if (agentId === "") throw new ApiError(400, "INVALID_OPERATION", "falta agentId o configPath");
            const status = await tm.installMcp(agentId);
            return sendJson(res, 200, { status });
          } catch (e) {
            if (e instanceof ApiError) throw e;
            throw new ApiError(400, "TERMINAL_ERROR", message(e));
          }
        }
        case "/api/terminal/mcp/uninstall": {
          const tm = requireTerminal();
          const body = await readJsonBody(opts.req!, 16 * 1024);
          const agentId = typeof body.agentId === "string" ? body.agentId.trim() : "";
          const configPath = typeof body.configPath === "string" ? body.configPath.trim() : "";
          try {
            if (configPath !== "") {
              const custom = await tm.uninstallCustomMcp(configPath);
              return sendJson(res, 200, { custom });
            }
            if (agentId === "") throw new ApiError(400, "INVALID_OPERATION", "falta agentId o configPath");
            const status = await tm.uninstallMcp(agentId);
            return sendJson(res, 200, { status });
          } catch (e) {
            if (e instanceof ApiError) throw e;
            throw new ApiError(400, "TERMINAL_ERROR", message(e));
          }
        }
        case "/api/terminal/mcp/custom-status": {
          const tm = requireTerminal();
          const body = await readJsonBody(opts.req!, 16 * 1024);
          const configPath = typeof body.configPath === "string" ? body.configPath.trim() : "";
          if (configPath === "") throw new ApiError(400, "INVALID_OPERATION", "falta configPath");
          try {
            const custom = await tm.customMcpStatus(configPath);
            return sendJson(res, 200, { custom });
          } catch (e) {
            throw new ApiError(400, "TERMINAL_ERROR", message(e));
          }
        }
        case "/api/terminal/sessions/rename": {
          const tm = requireTerminal();
          const body = await readJsonBody(opts.req!, 16 * 1024);
          const id = typeof body.id === "string" ? body.id : "";
          const title = typeof body.title === "string" ? body.title : "";
          if (id === "" || title.trim() === "") throw new ApiError(400, "INVALID_OPERATION", "falta id o title");
          const session = tm.renameSession(id, title);
          if (!session) throw new ApiError(404, "SESSION_NOT_FOUND", id);
          return sendJson(res, 200, { session });
        }
        case "/api/terminal/sessions/close": {
          const tm = requireTerminal();
          const body = await readJsonBody(opts.req!, 16 * 1024);
          const id = typeof body.id === "string" ? body.id : "";
          if (id === "") throw new ApiError(400, "INVALID_OPERATION", "falta id");
          if (!tm.closeSession(id)) throw new ApiError(404, "SESSION_NOT_FOUND", id);
          return sendJson(res, 200, { ok: true });
        }
        case "/api/terminal/sessions/input": {
          const tm = requireTerminal();
          const body = await readJsonBody(opts.req!, 256 * 1024);
          const id = typeof body.id === "string" ? body.id : "";
          const data = typeof body.data === "string" ? body.data : "";
          if (id === "" || data === "") throw new ApiError(400, "INVALID_OPERATION", "falta id o data");
          if (!tm.write(id, data)) throw new ApiError(404, "SESSION_NOT_FOUND", id);
          return sendJson(res, 200, { ok: true });
        }
        case "/api/terminal/context/preview": {
          requireTerminal();
          const body = await readJsonBody(opts.req!, 32 * 1024);
          const rawPath = typeof body.path === "string" && body.path.trim() !== "" ? body.path.trim() : workspace.activePath();
          if (typeof rawPath !== "string" || !isDocPath(rawPath)) {
            throw new ApiError(400, "INVALID_PATH", "no hay documento activo o path inválido");
          }
          const nodeId = typeof body.nodeId === "string" && body.nodeId.trim() !== "" ? body.nodeId.trim() : undefined;
          const rawDpi = typeof body.dpi === "number" && Number.isFinite(body.dpi) ? body.dpi : 144;
          const dpi = Math.max(MIN_DPI, Math.min(MAX_DPI, Math.round(rawDpi)));
          const canon = isUntitledPath(rawPath) ? rawPath : await canonicalPath(resolve(rawPath));
          const rendered = await workspace.handle({
            op: "renderPreview",
            path: canon,
            ...(nodeId !== undefined ? { nodeId } : {}),
            dpi,
          });
          const previewDir = join(tmpdir(), "vector-agent-previews");
          await mkdir(previewDir, { recursive: true });
          const rawSlug = isUntitledPath(canon)
            ? (workspace.documentName(canon) ?? "sin-titulo")
            : basename(canon).replace(/\.vctt?$/i, "");
          const slug = rawSlug.replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "lienzo";
          const suffix = nodeId ? `-${nodeId.replace(/[^A-Za-z0-9_-]+/g, "").slice(0, 12)}` : "";
          const fileName = `${slug}${suffix}-${Date.now()}.png`;
          const pngPath = join(previewDir, fileName);
          await writeFile(pngPath, Buffer.from(rendered.png, "base64"));
          // Keep preview temp folder bounded to the 24 most recent snapshots.
          void readdir(previewDir)
            .then(async (files) => {
              const pngs = files.filter((f) => f.endsWith(".png"));
              if (pngs.length <= 24) return;
              const stats = await Promise.all(
                pngs.map(async (f) => {
                  const full = join(previewDir, f);
                  try {
                    return { full, mtimeMs: (await stat(full)).mtimeMs };
                  } catch {
                    return null;
                  }
                }),
              );
              const live = stats.filter((x): x is { full: string; mtimeMs: number } => x !== null).sort((a, b) => b.mtimeMs - a.mtimeMs);
              for (const old of live.slice(24)) await unlink(old.full).catch(() => undefined);
            })
            .catch(() => undefined);
          return sendJson(res, 200, { pngPath, width: rendered.width, height: rendered.height, dpi: rendered.dpi });
        }
        case "/api/effect-presets/create": {
          const store = requireEffectPresets();
          const body = await readJsonBody(opts.req!, 256 * 1024);
          return sendJson(res, 200, await store.create(body.name, body.effects));
        }
        case "/api/effect-presets/update": {
          const store = requireEffectPresets();
          const body = await readJsonBody(opts.req!, 256 * 1024);
          return sendJson(
            res,
            200,
            await store.update(body.id, {
              ...(body.name !== undefined ? { name: body.name } : {}),
              ...(body.effects !== undefined ? { effects: body.effects } : {}),
            }),
          );
        }
        case "/api/effect-presets/delete": {
          const store = requireEffectPresets();
          const body = await readJsonBody(opts.req!, 16 * 1024);
          const { presets } = await store.remove(body.id);
          return sendJson(res, 200, { ok: true, presets });
        }
        case "/api/cloud-sync/resolve": {
          const cs = requireCloudSync();
          const body = await readJsonBody(opts.req!, 64 * 1024);
          const strategy = body.strategy;
          if (strategy !== "overwriteCloud" && strategy !== "useCloud" && strategy !== "saveAsCopy") {
            throw new ApiError(400, "INVALID_OPERATION", `estrategia inválida: ${String(strategy)}`);
          }
          const resolved = await cs.resolveConflict(parseCloudKind(body.kind), parseCloudId(body.id), strategy as ConflictStrategy);
          if ((strategy === "useCloud" || strategy === "saveAsCopy") && workspace.isOpen(resolved.localPath)) {
            await workspace.handle({ op: "close", path: resolved.localPath, discard: true }).catch(() => undefined);
          }
          return sendJson(res, 200, resolved);
        }
        default:
          throw new ApiError(404, "NOT_FOUND", url.pathname);
      }
    }
    switch (url.pathname) {
      case "/api/server/info": {
        if (!opts.serverInfo) throw new ApiError(404, "NOT_FOUND", url.pathname);
        return sendJson(res, 200, opts.serverInfo());
      }
      case "/api/effect-presets": {
        const presets = await requireEffectPresets().list();
        return sendJson(res, 200, { presets });
      }
      case "/api/terminal/agents": {
        const agents = await requireTerminal().listAgents();
        return sendJson(res, 200, { agents });
      }
      case "/api/terminal/mcp/status": {
        const agents = await requireTerminal().listMcpStatuses();
        return sendJson(res, 200, { agents });
      }
      case "/api/terminal/sessions": {
        const sessions = requireTerminal().listSessions();
        return sendJson(res, 200, { sessions });
      }
      case "/api/cloud-service/status": {
        return sendJson(res, 200, await requireCloudService().getStatus());
      }
      case "/api/cloud-sync/status": {
        return sendJson(res, 200, await requireCloudSync().getStatus());
      }
      case "/api/cloud-sync/discover": {
        requireCloudSync();
        const local = await resolveLocalCloud();
        const servers = await discoverCloudServers({
          ...(local !== undefined ? { localCloudUrl: local.url } : {}),
        });
        return sendJson(res, 200, { servers });
      }
      case "/api/cloud-sync/items": {
        const kind = parseCloudKind(params.get("kind"));
        const items = await requireCloudSync().listItems(kind);
        return sendJson(res, 200, { kind, items });
      }
      case "/api/cloud-sync/preview": {
        const kind = parseCloudKind(params.get("kind"));
        const id = stringParam(params, "id");
        const { png } = await requireCloudSync().getPreview(kind, id);
        return sendBytes(res, "image/png", png);
      }
      case "/api/fs/list": {
        const dir = params.has("dir") ? absoluteParam(params, "dir") : homedir();
        return sendJson(res, 200, await listDir(workspace, dir, kindsParam(params)));
      }
      case "/api/fs/preview": {
        const path = await vctParam(params);
        const { png, etag } = await readLocalVctPreview(path);
        const inm = typeof opts.req?.headers["if-none-match"] === "string" ? opts.req.headers["if-none-match"] : undefined;
        if (normalizeEtag(inm) === etag) {
          res.writeHead(304, { etag: `"${etag}"`, "cache-control": "no-store" });
          res.end();
          return;
        }
        return sendBytes(res, "image/png", png, { etag: `"${etag}"` });
      }
      case "/api/doc/asset": {
        const path = await docSessionParam(params);
        const { bytes, mime } = await openAsset(workspace, path, stringParam(params, "id"));
        return sendBytes(res, mime, bytes);
      }
      case "/api/doc/reference": {
        const path = await docSessionParam(params);
        const asset = stringParam(params, "asset");
        const page = pageParam(params);
        const dpi = dpiParam(params);
        const { bytes } = await openAsset(workspace, path, asset);
        const { rasterizePdfPage } = await import("./pdf/pdf");
        const canvas = (await rasterizePdfPage(bytes, page, dpi)) as { encode(format: "png"): Promise<Uint8Array> };
        return sendBytes(res, "image/png", await canvas.encode("png"));
      }
      case "/api/fonts":
        await systemFonts.ready();
        return sendJson(res, 200, { families: fontFamilies(systemFonts) });
      case "/api/fonts/file": {
        await systemFonts.ready();
        const family = stringParam(params, "family");
        const weight = Number(params.get("weight") ?? 400);
        const style = params.get("style") === "italic" ? "italic" : "normal";
        const face = Number.isFinite(weight) ? systemFonts.match(family, weight, style) : null;
        if (!face) throw new ApiError(404, "FONT_NOT_FOUND", `${family} ${params.get("weight") ?? ""} ${style}`.trim());
        let bytes: Uint8Array;
        try {
          bytes = await readFile(face.path);
        } catch {
          throw new ApiError(404, "FONT_NOT_FOUND", family);
        }
        return sendBytes(res, /\.otf$/i.test(face.path) ? "font/otf" : "font/ttf", bytes);
      }
      case "/api/pdf/info": {
        const path = absoluteParam(params, "path");
        let bytes: Uint8Array;
        try {
          bytes = await readFile(path);
        } catch (e) {
          throw new ApiError(400, "FILE_NOT_FOUND", `${path}: ${message(e)}`);
        }
        const { pdfInfo } = await import("./pdf/pdf");
        return sendJson(res, 200, await pdfInfo(bytes));
      }
      default:
        throw new ApiError(404, "NOT_FOUND", url.pathname);
    }
  } catch (e) {
    if (e instanceof ApiError) {
      return sendJson(res, e.status, e.detail === undefined ? { code: e.code } : { code: e.code, detail: e.detail });
    }
    if (e instanceof EffectPresetError) {
      return sendJson(res, e.status, e.detail === undefined ? { code: e.code } : { code: e.code, detail: e.detail });
    }
    if (e instanceof CloudError) {
      return sendJson(res, e.status, {
        code: e.code,
        ...(e.detail !== undefined ? { detail: e.detail } : {}),
        ...(e.extra ?? {}),
      });
    }
    const v = toVectorError(e);
    sendJson(res, 400, v.detail === undefined ? { code: v.code } : { code: v.code, detail: v.detail });
  }
}
