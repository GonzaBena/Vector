import type { EffectPreset, NodeEffects, TraceOptions, TracePreviewResult } from "@vector/core";

/** The server's HTTP API (`/api/…`, same origin). The editor never touches the disk itself. */

/** The kinds of file a folder listing can include (folders always are). */
export type FileKind = "vct" | "vctt" | "image" | "pdf" | "svg";

export type DirEntry = {
  name: string;
  kind: "dir" | FileKind;
  mtimeMs: number;
  size: number;
  openedBy?: "mcp" | "editor";
  mcpActive?: boolean;
  mcpClient?: string;
};

export type DirListing = { dir: string; parent: string | null; entries: DirEntry[] };

export type FileMeta = {
  path: string;
  exists: boolean;
  widthMm?: number;
  heightMm?: number;
  colorMode?: "rgb" | "cmyk";
  hasPreview?: boolean;
  mtimeMs?: number;
  size?: number;
};

/** A failed `/api` request: the server's `{code, detail}`, or `NETWORK`/`HTTP_<status>` without one. */
export class ApiError extends Error {
  constructor(
    readonly code: string,
    readonly detail?: string,
  ) {
    super(detail === undefined ? code : `${code}: ${detail}`);
    this.name = "ApiError";
  }
}

async function parseError(res: Response): Promise<ApiError> {
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    // not JSON
  }
  if (typeof body === "object" && body !== null && typeof (body as { code?: unknown }).code === "string") {
    const { code, detail } = body as { code: string; detail?: unknown };
    return new ApiError(code, typeof detail === "string" ? detail : undefined);
  }
  return new ApiError(`HTTP_${res.status}`);
}

async function get(path: string, params: Record<string, string | number | undefined>): Promise<Response> {
  const query = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined) query.set(k, String(v));
  const qs = query.toString();
  let res: Response;
  try {
    res = await fetch(qs === "" ? path : `${path}?${qs}`);
  } catch (e) {
    throw new ApiError("NETWORK", e instanceof Error ? e.message : String(e));
  }
  if (res.ok) return res;
  throw await parseError(res);
}

async function post(path: string, body: unknown, signal?: AbortSignal): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      ...(signal ? { signal } : {}),
    });
  } catch (e) {
    if (e instanceof Error && e.name === "AbortError") throw e;
    throw new ApiError("NETWORK", e instanceof Error ? e.message : String(e));
  }
  if (res.ok) return res;
  throw await parseError(res);
}

/** Folders and the files of `kinds` (default `.vct`) of `dir` (absolute); without it, the home folder. */
export async function listDir(dir?: string, kinds?: readonly FileKind[]): Promise<DirListing> {
  return (await (await get("/api/fs/list", { dir, kinds: kinds?.join(",") })).json()) as DirListing;
}

/** Batch metadata (dimensions, color mode, mtime, preview availability) for local `.vct`/`.vctt` files. */
export async function fileMeta(paths: readonly string[]): Promise<Record<string, FileMeta>> {
  if (paths.length === 0) return {};
  const body = (await (await post("/api/fs/meta", { paths })).json()) as { items: Record<string, FileMeta> };
  return body.items;
}

/** URL of the thumbnail PNG for a local `.vct`/`.vctt` file (`GET /api/fs/preview`). */
export function filePreviewUrl(path: string, cacheKey?: string | number | null): string {
  const q = new URLSearchParams({ path });
  if (cacheKey !== undefined && cacheKey !== null && cacheKey !== "") q.set("v", String(cacheKey));
  return `/api/fs/preview?${q.toString()}`;
}

/** The pages of a PDF file: their sizes in mm. */
export type PdfInfo = { pageCount: number; pages: { width: number; height: number }[] };

export async function pdfInfo(path: string): Promise<PdfInfo> {
  return (await (await get("/api/pdf/info", { path })).json()) as PdfInfo;
}

/** Page sizes in mm of a PDF sent as base64 bytes (`POST /api/pdf/info`). */
export async function pdfInfoBytes(data: string): Promise<PdfInfo> {
  return (await (await post("/api/pdf/info", { data })).json()) as PdfInfo;
}

/** The bytes of asset `id` of the open document `path`. */
export async function fetchAsset(path: string, id: string): Promise<Uint8Array> {
  return new Uint8Array(await (await get("/api/doc/asset", { path, id })).arrayBuffer());
}

/** URL of asset `id` of the open document `path` (`GET /api/doc/asset`). */
export function docAssetUrl(path: string, id: string): string {
  return `/api/doc/asset?${new URLSearchParams({ path, id }).toString()}`;
}

/** Runs a read-only VTracer preview for an ImageNode (`POST /api/doc/trace-preview`). */
export async function tracePreview(
  path: string,
  nodeId: string,
  options?: TraceOptions,
  signal?: AbortSignal,
): Promise<TracePreviewResult> {
  return (await (await post("/api/doc/trace-preview", { path, nodeId, ...(options ? { options } : {}) }, signal)).json()) as TracePreviewResult;
}

/** Page `page` (1-based) of the PDF asset `asset`, rasterized at `dpi` (36–300) as a PNG. */
export async function fetchReference(path: string, asset: string, page: number, dpi: number): Promise<Blob> {
  return (await get("/api/doc/reference", { path, asset, page, dpi })).blob();
}

/** A system font family and the faces the server has of it. */
export type FontFamily = { family: string; faces: { weight: number; style: "normal" | "italic" }[] };

/** The system fonts the server can serve, families alphabetical. */
export async function listFonts(): Promise<FontFamily[]> {
  const body = (await (await get("/api/fonts", {})).json()) as { families: FontFamily[] };
  return body.families;
}

/** A font face uploaded by the user (`POST /api/fonts/upload`). */
export type UploadedFont = { family: string; weight: number; style: "normal" | "italic"; name: string };

/** Uploads a `.ttf`/`.otf` font to the server's user fonts folder and registers it live. */
export async function uploadFont(name: string, data: string): Promise<UploadedFont> {
  return (await (await post("/api/fonts/upload", { name, data })).json()) as UploadedFont;
}

/** The bytes of the system face that best matches `family`, `weight` and `style` (404 `FONT_NOT_FOUND` if none). */
export async function fetchFont(family: string, weight: number, style: "normal" | "italic"): Promise<Uint8Array> {
  return new Uint8Array(await (await get("/api/fonts/file", { family, weight, style })).arrayBuffer());
}

export type OpenDocumentInfo = {
  path: string;
  dirty: boolean;
  name?: string;
  unsaved?: boolean;
  openedBy?: "mcp" | "editor";
  mcpActive?: boolean;
  mcpClient?: string;
};

/** Live status of the local Vector server (`/api/server/info`). */
export type ServerInfo = {
  version: string;
  port: number;
  pid: number;
  hubFile: string | null;
  cloudEnabled?: boolean;
  cloudMcpEnabled?: boolean;
  projectDir?: string;
  openDocuments: OpenDocumentInfo[];
  mcpClients: number;
  mcpClientNames?: string[];
  editorClients: number;
};

/** The server's `/health`: its name and version. */
export async function health(): Promise<{ version: string }> {
  return (await (await get("/health", {})).json()) as { version: string };
}

/** Live server info: port, open documents, connected MCP/editor clients. */
export async function serverInfo(): Promise<ServerInfo> {
  return (await (await get("/api/server/info", {})).json()) as ServerInfo;
}

// ---------- Vector Cloud sync API (`/api/cloud-sync/*`, loopback-only) ----------

export type CloudItemKind = "project" | "template";
export type CloudSyncState = "synced" | "pendingUpload" | "pendingDelete" | "conflict" | "remoteOnly";
export type ConflictStrategy = "overwriteCloud" | "useCloud" | "saveAsCopy";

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
  colorMode: "rgb" | "cmyk";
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

export type CloudConfigPatch = {
  enabled?: boolean;
  url?: string;
  token?: string;
  autoSync?: boolean;
};

export type DiscoveredCloudServer = {
  url: string;
  name: string;
  version: string;
  via: "local" | "tailscale-serve" | "tailscale" | "lan";
  oneClick: boolean;
  pairingActive: boolean;
};

export type ActivePairing = {
  code: string;
  expiresAt: number;
};

export type CloudServiceMode = "system" | "app" | "off";

export type CloudServiceStatus = {
  mode: CloudServiceMode;
  port: number;
  host: string;
  cloudDir: string;
  running: boolean;
  managedBy: "system" | "app" | "external" | "none";
  systemServiceInstalled: boolean;
  systemServiceActive: boolean;
  systemServiceSupported: boolean;
  url: string;
  pid: number | null;
  lastError: string | null;
};

export type CloudServicePatch = {
  mode?: CloudServiceMode;
  port?: number;
  host?: string;
  cloudDir?: string;
};

export type CloudApi = {
  status(): Promise<CloudSyncStatus>;
  updateConfig(patch: CloudConfigPatch): Promise<CloudSyncStatus>;
  testConnection(url: string, token?: string): Promise<{ ok: boolean; version?: string; error?: string }>;
  syncNow(): Promise<CloudSyncStatus>;
  discover?(): Promise<DiscoveredCloudServer[]>;
  startPairing?(): Promise<ActivePairing>;
  pairConnect?(url: string, code?: string): Promise<CloudSyncStatus>;
  serviceStatus?(): Promise<CloudServiceStatus>;
  updateServiceConfig?(patch: CloudServicePatch): Promise<CloudServiceStatus>;
  restartService?(): Promise<CloudServiceStatus>;
  listItems(kind: CloudItemKind): Promise<CloudIndexEntry[]>;
  prepareOpen(kind: CloudItemKind, id: string): Promise<{ path: string; entry: CloudIndexEntry }>;
  prepareTarget(kind: CloudItemKind, id: string): Promise<{ path: string; id: string; exists: boolean }>;
  deleteItem(kind: CloudItemKind, id: string): Promise<void>;
  resolveConflict(
    kind: CloudItemKind,
    id: string,
    strategy: ConflictStrategy,
  ): Promise<{ entry: CloudIndexEntry; copyEntry?: CloudIndexEntry; localPath: string }>;
  previewUrl(kind: CloudItemKind, id: string, cacheKey?: string | null): string;
};

export const cloudApi: CloudApi = {
  status: async () => (await (await get("/api/cloud-sync/status", {})).json()) as CloudSyncStatus,
  updateConfig: async (patch) => (await (await post("/api/cloud-sync/config", patch)).json()) as CloudSyncStatus,
  testConnection: async (url, token) =>
    (await (await post("/api/cloud-sync/test", { url, ...(token !== undefined ? { token } : {}) })).json()) as {
      ok: boolean;
      version?: string;
      error?: string;
    },
  syncNow: async () => (await (await post("/api/cloud-sync/sync", {})).json()) as CloudSyncStatus,
  discover: async () =>
    ((await (await get("/api/cloud-sync/discover", {})).json()) as { servers: DiscoveredCloudServer[] }).servers,
  startPairing: async () => (await (await post("/api/cloud-sync/pair/start", {})).json()) as ActivePairing,
  pairConnect: async (url, code) =>
    (await (await post("/api/cloud-sync/pair/connect", { url, ...(code !== undefined ? { code } : {}) })).json()) as CloudSyncStatus,
  serviceStatus: async () => (await (await get("/api/cloud-service/status", {})).json()) as CloudServiceStatus,
  updateServiceConfig: async (patch) =>
    (await (await post("/api/cloud-service/config", patch)).json()) as CloudServiceStatus,
  restartService: async () => (await (await post("/api/cloud-service/restart", {})).json()) as CloudServiceStatus,
  listItems: async (kind) =>
    ((await (await get("/api/cloud-sync/items", { kind })).json()) as { items: CloudIndexEntry[] }).items,
  prepareOpen: async (kind, id) =>
    (await (await post("/api/cloud-sync/prepare-open", { kind, id })).json()) as { path: string; entry: CloudIndexEntry },
  prepareTarget: async (kind, id) =>
    (await (await post("/api/cloud-sync/prepare-target", { kind, id })).json()) as { path: string; id: string; exists: boolean },
  deleteItem: async (kind, id) => {
    await post("/api/cloud-sync/delete", { kind, id });
  },
  resolveConflict: async (kind, id, strategy) =>
    (await (await post("/api/cloud-sync/resolve", { kind, id, strategy })).json()) as {
      entry: CloudIndexEntry;
      copyEntry?: CloudIndexEntry;
      localPath: string;
    },
  previewUrl: (kind, id, cacheKey) => {
    const q = new URLSearchParams({ kind, id });
    if (cacheKey) q.set("v", cacheKey);
    return `/api/cloud-sync/preview?${q.toString()}`;
  },
};

// ---------- Local Agent / Terminal API (`/api/terminal/*`, loopback-only) ----------

export type DetectedAgent = {
  id: string;
  label: string;
  command: string;
  args: readonly string[];
  description: string;
  kind: "agent" | "shell";
  installed: boolean;
  resolvedPath?: string;
  mcpSupported?: boolean;
  mcpConfigured?: boolean;
  mcpConfigPath?: string;
  skillInstalled?: boolean;
  skillPath?: string;
};

export type AgentMcpStatus = {
  agentId: "claude" | "antigravity" | "opencode" | "codex" | "pi";
  label: string;
  installed: boolean;
  mcpConfigured: boolean;
  configPath: string;
  skillInstalled?: boolean;
  skillPath?: string;
  detail?: string;
};

export type CustomMcpConfigStatus = {
  configPath: string;
  mcpConfigured: boolean;
  skillInstalled?: boolean;
  skillPath?: string;
  detail?: string;
};

export type TerminalSessionInfo = {
  id: string;
  title: string;
  agentId: string;
  agentLabel: string;
  command: string;
  cwd: string;
  createdAt: number;
  status: "running" | "exited";
  exitCode?: number;
  cols: number;
  rows: number;
};

export type CreateTerminalSessionInput = {
  agentId?: string;
  label?: string;
  command?: string;
  title?: string;
  cwd?: string;
  docPath?: string;
  cols?: number;
  rows?: number;
};

export type TerminalPreviewResult = {
  pngPath: string;
  width: number;
  height: number;
  dpi: number;
};

export type TerminalApi = {
  listAgents(): Promise<DetectedAgent[]>;
  listMcpStatus?(): Promise<AgentMcpStatus[]>;
  installMcp?(agentId: string): Promise<AgentMcpStatus>;
  uninstallMcp?(agentId: string): Promise<AgentMcpStatus>;
  customMcpStatus?(configPath: string): Promise<CustomMcpConfigStatus>;
  installCustomMcp?(configPath: string): Promise<CustomMcpConfigStatus>;
  uninstallCustomMcp?(configPath: string): Promise<CustomMcpConfigStatus>;
  listSessions(): Promise<TerminalSessionInfo[]>;
  createSession(input?: CreateTerminalSessionInput): Promise<TerminalSessionInfo>;
  renameSession(id: string, title: string): Promise<TerminalSessionInfo>;
  closeSession(id: string): Promise<void>;
  sendInput?(id: string, data: string): Promise<void>;
  capturePreview?(input: { path?: string; nodeId?: string; dpi?: number }): Promise<TerminalPreviewResult>;
  wsUrl(sessionId: string): string;
};

export const terminalApi: TerminalApi = {
  listAgents: async () => ((await (await get("/api/terminal/agents", {})).json()) as { agents: DetectedAgent[] }).agents,
  listMcpStatus: async () => ((await (await get("/api/terminal/mcp/status", {})).json()) as { agents: AgentMcpStatus[] }).agents,
  installMcp: async (agentId) =>
    ((await (await post("/api/terminal/mcp/install", { agentId })).json()) as { status: AgentMcpStatus }).status,
  uninstallMcp: async (agentId) =>
    ((await (await post("/api/terminal/mcp/uninstall", { agentId })).json()) as { status: AgentMcpStatus }).status,
  customMcpStatus: async (configPath) =>
    ((await (await post("/api/terminal/mcp/custom-status", { configPath })).json()) as { custom: CustomMcpConfigStatus }).custom,
  installCustomMcp: async (configPath) =>
    ((await (await post("/api/terminal/mcp/install", { configPath })).json()) as { custom: CustomMcpConfigStatus }).custom,
  uninstallCustomMcp: async (configPath) =>
    ((await (await post("/api/terminal/mcp/uninstall", { configPath })).json()) as { custom: CustomMcpConfigStatus }).custom,
  listSessions: async () => ((await (await get("/api/terminal/sessions", {})).json()) as { sessions: TerminalSessionInfo[] }).sessions,
  createSession: async (input = {}) =>
    ((await (await post("/api/terminal/sessions/create", input)).json()) as { session: TerminalSessionInfo }).session,
  renameSession: async (id, title) =>
    ((await (await post("/api/terminal/sessions/rename", { id, title })).json()) as { session: TerminalSessionInfo }).session,
  closeSession: async (id) => {
    await post("/api/terminal/sessions/close", { id });
  },
  sendInput: async (id, data) => {
    await post("/api/terminal/sessions/input", { id, data });
  },
  capturePreview: async (input) =>
    (await (await post("/api/terminal/context/preview", input)).json()) as TerminalPreviewResult,
  wsUrl: (sessionId) => {
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    return `${proto}//${location.host}/ws/terminal?id=${encodeURIComponent(sessionId)}`;
  },
};

export type EffectPresetsApi = {
  list(): Promise<EffectPreset[]>;
  create(name: string, effects: NodeEffects): Promise<{ preset: EffectPreset; presets: EffectPreset[] }>;
  update(id: string, patch: { name?: string; effects?: NodeEffects }): Promise<{ preset: EffectPreset; presets: EffectPreset[] }>;
  delete(id: string): Promise<EffectPreset[]>;
};

export const effectPresetsApi: EffectPresetsApi = {
  list: async () => {
    const body = (await (await get("/api/effect-presets", {})).json()) as { presets?: EffectPreset[] };
    return Array.isArray(body?.presets) ? body.presets : [];
  },
  create: async (name, effects) =>
    (await (await post("/api/effect-presets/create", { name, effects })).json()) as {
      preset: EffectPreset;
      presets: EffectPreset[];
    },
  update: async (id, patch) =>
    (await (await post("/api/effect-presets/update", { id, ...patch })).json()) as {
      preset: EffectPreset;
      presets: EffectPreset[];
    },
  delete: async (id) => {
    const body = (await (await post("/api/effect-presets/delete", { id })).json()) as { presets?: EffectPreset[] };
    return Array.isArray(body?.presets) ? body.presets : [];
  },
};

/** What the file dialogs ask the server (tests pass a fake). */
export type FileApi = {
  listDir: typeof listDir;
  health: typeof health;
  pdfInfo: typeof pdfInfo;
  pdfInfoBytes?: typeof pdfInfoBytes;
  serverInfo?: typeof serverInfo;
  fileMeta?: typeof fileMeta;
  filePreviewUrl?: typeof filePreviewUrl;
  cloud?: CloudApi;
  terminal?: TerminalApi;
  effectPresets?: EffectPresetsApi;
};
export const serverApi: FileApi = {
  listDir,
  health,
  pdfInfo,
  pdfInfoBytes,
  serverInfo,
  fileMeta,
  filePreviewUrl,
  cloud: cloudApi,
  terminal: terminalApi,
  effectPresets: effectPresetsApi,
};
