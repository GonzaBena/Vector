import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile, realpath, stat } from "node:fs/promises";
import type { Duplex } from "node:stream";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer, WebSocket, type RawData } from "ws";
import { handleApi, type LocalCloudBridge, type ServerInfo } from "./api";
import { handleCloudApi } from "./cloud/api";
import { CloudPairingManager, isTrustedTailscaleUser, startLanBeacon, type LanBeacon } from "./cloud/pairing";
import type { CloudServiceManager } from "./cloud/service";
import type { CloudStorage } from "./cloud/storage";
import type { CloudSyncManager } from "./cloud/sync";
import { EffectPresetStore } from "./effect-presets";
import { canonicalPath, isDocPath, isUntitledPath } from "./paths";
import { resolveProjectDir } from "./runtime-paths";
import { parseOperation, toVectorError, type Operation } from "./protocol";
import { TerminalManager } from "./terminal/manager";
import type { Workspace } from "./workspace";

/**
 * The local hub: serves the editor's static files and accepts WebSocket clients on `/hub` (the MCP
 * server and the browser editor). The Workspace is the authority over open documents: every client
 * is a peer that sends operations to it, and the hub broadcasts what changed to whoever subscribed.
 *
 * Protocol (JSON text messages):
 * - client → hub: `{type:"hello", role:"editor"|"mcp"}`. A client that sends `request` before any
 *   `hello` is treated as `mcp` (so the MCP may skip the handshake). An unknown role gets an
 *   `error` message and the socket is closed with 1008. A second `hello` with another role is
 *   refused with an `error`.
 * - client → hub: `{type:"request", id, operation}`; hub → client: `{type:"response", id, ok:true,
 *   result}` or `{type:"response", id, ok:false, error:{code, detail}}`. Editors and MCP alike: the
 *   operation runs in the Workspace with `source` = the client's role.
 * - client → hub: `{type:"subscribe", path}` → `{type:"subscribed", path}` (the canonical path) or
 *   `{type:"error", path, code:"INVALID_PATH"}`; `{type:"unsubscribe", path}` (no answer). A
 *   subscription is only a path key: the document need not be open. Subscriptions die with the socket
 *   (closing it closes no document).
 * - hub → subscribers of a path: `{type:"event", event}` with a `WorkspaceEvent`. On a `moved`
 *   event the hub moves the subscriptions from `from` to `to` before forwarding it.
 * - Any other message type gets an `error` (`INVALID_OPERATION`), or an error response if it has an id.
 * - HTTP and the upgrade require `Host: 127.0.0.1:<port>` or `localhost:<port>` (DNS rebinding).
 *   The upgrade and `/api/…` also refuse an `Origin` other than ours (another site's page).
 * - `GET /api/…`: files, asset bytes and PDF reference rasters for the editor (see api.ts).
 */

export type StartServerOptions = {
  port: number;
  /** Bind address (default `127.0.0.1`). Non-loopback binds only expose `/health` and `/api/cloud/*`. */
  host?: string;
  /** Extra `Host` headers allowed for `/health` and `/api/cloud/*` (e.g. Tailscale domain or IP). */
  allowedHosts?: readonly string[];
  /** Directory with the built editor. Without it `/` serves a placeholder page. */
  editorDir?: string;
  /** Path to the hub discovery file if written by the caller (reported in `/api/server/info`). */
  hubFile?: string | null;
  /** Enables `/api/cloud/*` backed by `storage`, protected by `token` / pairing / Tailscale identity. */
  cloud?: {
    storage: CloudStorage;
    token?: string;
    pairing?: CloudPairingManager;
    tailscaleUser?: string;
    serverName?: string;
    /** Enables UDP LAN discovery beacon (default true when binding non-loopback). */
    lanDiscovery?: boolean;
    /** Optional authenticated MCP Streamable HTTP handler mounted at `/api/cloud/mcp`. */
    mcpHandler?: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
  };
  /** Local cloud sync client + offline cache (exposed on loopback `/api/cloud-sync/*`). */
  cloudSync?: CloudSyncManager;
  /** Optional local Vector Cloud background service manager (loopback `/api/cloud-service/*`). */
  cloudService?: CloudServiceManager;
  /** Optional local PTY terminal manager (loopback-only `/api/terminal/*` and `/ws/terminal`). */
  terminal?: TerminalManager;
  /** Optional local saved effect presets library (loopback-only `/api/effect-presets*`). */
  effectPresets?: EffectPresetStore;
  workspace: Workspace;
};

export type RunningServer = {
  port: number;
  host: string;
  url: string;
  /** Terminates every WebSocket client, closes the HTTP server and the Workspace (keeping autosaves). */
  close(): Promise<void>;
};

const DEFAULT_HOST = "127.0.0.1";
const VERSION = "1.0.0";
const MAX_PAYLOAD = 64 * 1024 * 1024;

export function isLoopbackHost(host: string): boolean {
  const h = host.trim().toLowerCase();
  return h === "127.0.0.1" || h === "::1" || h === "[::1]" || h === "localhost" || h === "::ffff:127.0.0.1";
}

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json; charset=utf-8",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".wasm": "application/wasm",
  ".ico": "image/x-icon",
  ".map": "application/json; charset=utf-8",
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
};

const PLACEHOLDER = `<!DOCTYPE html>
<html lang="es">
<head><meta charset="utf-8"><title>Vector</title></head>
<body><p>Vector — el editor llega en el plan 3</p></body>
</html>
`;

type Role = "mcp" | "editor";
type EditorStateRecord = {
  activePath: string | null;
  selection: { ids: string[]; scope: string | null; layers: string[] };
  updatedAt: number;
};
type ClientState = { role: Role | undefined; clientName?: string; editor?: EditorStateRecord };
type RequestId = string | number;
type ErrorPayload = { code: string; detail?: string };

const KNOWN_MCP_CLIENTS: Record<string, string> = {
  "claude-code": "Claude Code",
  "claude-desktop": "Claude Desktop",
  "claude-ai": "Claude",
  antigravity: "Antigravity",
  "antigravity-cli": "Antigravity",
  cursor: "Cursor",
  codex: "Codex",
  "codex-cli": "Codex",
  windsurf: "Windsurf",
  opencode: "OpenCode",
  cline: "Cline",
  "gemini-cli": "Gemini CLI",
  vscode: "VS Code",
};

function sanitizeClientName(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim().replace(/[\r\n\t]+/g, " ").slice(0, 48);
  if (trimmed === "") return undefined;
  return KNOWN_MCP_CLIENTS[trimmed.toLowerCase()] ?? trimmed;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isId = (v: unknown): v is RequestId => (typeof v === "string" && v.length > 0) || typeof v === "number";

function send(ws: WebSocket, msg: unknown): void {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
}

function errorPayload(e: unknown): ErrorPayload {
  const v = toVectorError(e);
  return v.detail === undefined ? { code: v.code } : { code: v.code, detail: v.detail };
}

export async function startServer(opts: StartServerOptions): Promise<RunningServer> {
  const { workspace } = opts;
  const terminal = opts.terminal ?? new TerminalManager({ port: opts.port });
  const effectPresets = opts.effectPresets ?? new EffectPresetStore();
  const editorDir = opts.editorDir === undefined ? undefined : resolve(opts.editorDir);

  const clients = new Map<WebSocket, ClientState>();
  /** Canonical path → the sockets subscribed to its events. */
  const subscriptions = new Map<string, Set<WebSocket>>();

  // ---------- responses ----------

  const respondOk = (ws: WebSocket, id: RequestId, result: unknown) =>
    send(ws, { type: "response", id, ok: true, result });
  const respondError = (ws: WebSocket, id: RequestId, error: ErrorPayload) =>
    send(ws, { type: "response", id, ok: false, error });

  // ---------- paths ----------

  /**
   * Canonicalization is async; running it one message at a time keeps messages in arrival order
   * (a subscribe followed by an unsubscribe must not swap). Everything the hub keys by is canonical,
   * like the Workspace.
   */
  let canonGate: Promise<void> = Promise.resolve();
  function canon<T>(fn: () => Promise<T>): Promise<T> {
    const prev = canonGate;
    let pass!: () => void;
    canonGate = new Promise<void>((r) => (pass = r));
    return prev.then(fn).finally(pass);
  }

  async function normalizeVct(path: unknown): Promise<string | undefined> {
    if (typeof path !== "string" || !isDocPath(path)) return undefined;
    if (isUntitledPath(path)) return path;
    return canon(() => canonicalPath(resolve(path)));
  }

  // ---------- subscriptions ----------

  async function onSubscribe(ws: WebSocket, rawPath: unknown): Promise<void> {
    const path = await normalizeVct(rawPath);
    if (path === undefined) {
      send(ws, { type: "error", path: rawPath, code: "INVALID_PATH" });
      return;
    }
    if (!clients.has(ws)) return; // the socket went away while canonicalizing
    let subs = subscriptions.get(path);
    if (subs === undefined) subscriptions.set(path, (subs = new Set()));
    subs.add(ws);
    send(ws, { type: "subscribed", path });
  }

  async function onUnsubscribe(ws: WebSocket, rawPath: unknown): Promise<void> {
    const path = await normalizeVct(rawPath);
    if (path !== undefined) unsubscribe(ws, path);
  }

  function unsubscribe(ws: WebSocket, path: string): void {
    const subs = subscriptions.get(path);
    if (subs === undefined) return;
    subs.delete(ws);
    if (subs.size === 0) subscriptions.delete(path);
  }

  function syncWorkspaceEditorContext(): void {
    let editorCount = 0;
    let best: EditorStateRecord | undefined;
    for (const st of clients.values()) {
      if (st.role !== "editor") continue;
      editorCount++;
      if (st.editor && (!best || st.editor.updatedAt >= best.updatedAt)) {
        best = st.editor;
      }
    }
    workspace.syncEditorContext({
      editorConnected: editorCount > 0,
      activePath: best?.activePath ?? null,
      ...(best ? { selection: best.selection } : {}),
    });
  }

  async function onEditorState(ws: WebSocket, state: ClientState, msg: Record<string, unknown>): Promise<void> {
    const rawPath = msg.activePath;
    let activePath: string | null = null;
    if (typeof rawPath === "string" && rawPath !== "") {
      const normalized = await normalizeVct(rawPath);
      if (normalized !== undefined) activePath = normalized;
    }
    if (!clients.has(ws)) return;
    const rawSel = isObject(msg.selection) ? msg.selection : {};
    const ids = Array.isArray(rawSel.ids)
      ? rawSel.ids.filter((x): x is string => typeof x === "string" && x.length > 0)
      : [];
    const scope = typeof rawSel.scope === "string" && rawSel.scope.length > 0 ? rawSel.scope : null;
    const layers = Array.isArray(rawSel.layers)
      ? rawSel.layers.filter((x): x is string => typeof x === "string" && x.length > 0)
      : [];
    state.role ??= "editor";
    state.editor = { activePath, selection: { ids, scope, layers }, updatedAt: Date.now() };
    syncWorkspaceEditorContext();
  }

  const stopEvents = workspace.onEvent((event) => {
    if (event.type === "moved") {
      for (const st of clients.values()) {
        if (st.editor?.activePath === event.from) st.editor.activePath = event.to;
      }
    } else if (event.type === "closed") {
      for (const st of clients.values()) {
        if (st.editor?.activePath === event.path) {
          st.editor.activePath = null;
          st.editor.selection = { ids: [], scope: null, layers: [] };
        }
      }
      syncWorkspaceEditorContext();
    } else if (event.type === "selection") {
      for (const st of clients.values()) {
        if (st.editor?.activePath === event.path) {
          st.editor.selection = { ids: [...event.ids], scope: event.scope, layers: [...event.layers] };
        }
      }
    }
    const key = event.type === "moved" ? event.from : event.path;
    const subs = subscriptions.get(key);
    if (subs === undefined) return;
    if (event.type === "moved") {
      subscriptions.delete(event.from);
      // Merge: someone may already be subscribed to the new path.
      const target = subscriptions.get(event.to) ?? new Set<WebSocket>();
      for (const ws of subs) target.add(ws);
      subscriptions.set(event.to, target);
    }
    for (const ws of subs) send(ws, { type: "event", event });
  });

  // ---------- requests ----------

  async function onRequest(
    ws: WebSocket,
    role: Role,
    clientName: string | undefined,
    id: RequestId,
    input: unknown,
  ): Promise<void> {
    try {
      const parsed = parseOperation(input);
      const op = await canon(async () => {
        const out = { ...parsed } as Record<string, unknown>;
        if (typeof out.path === "string") out.path = await canonicalPath(out.path);
        if (out.op === "newFromTemplate" && typeof out.templatePath === "string") {
          out.templatePath = await canonicalPath(out.templatePath);
        }
        if (out.op === "save" && typeof out.saveAs === "string") {
          out.saveAs = await canonicalPath(out.saveAs);
        }
        return out as Operation;
      });
      const result = await workspace.handle(op, {
        source: role,
        ...(clientName !== undefined ? { clientName } : {}),
      });
      if (opts.cloudSync !== undefined) {
        if (op.op === "save") {
          const savedPath = (result as { path?: string }).path ?? op.saveAs ?? op.path;
          await opts.cloudSync.notifyLocalSaved(savedPath, { waitPushMs: 2500 }).catch(() => undefined);
        } else if ((op.op === "create" || op.op === "newFromTemplate") && !isUntitledPath(op.path)) {
          await opts.cloudSync.notifyLocalSaved(op.path, { waitPushMs: 2500 }).catch(() => undefined);
        }
      }
      respondOk(ws, id, result);
    } catch (e) {
      respondError(ws, id, errorPayload(e));
    }
  }

  // ---------- WebSocket ----------

  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD });
  const termWss = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 * 1024 });
  const termClients = new Set<WebSocket>();

  termWss.on("connection", (ws: WebSocket, req: IncomingMessage) => {
    const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    const sessionId = reqUrl.searchParams.get("id") ?? "";
    const attached = terminal.attach(sessionId, {
      onData: (chunk) => send(ws, { type: "data", data: chunk }),
      onExit: (code) => send(ws, { type: "exit", code }),
      onClosed: () => {
        send(ws, { type: "closed" });
        ws.close(1000, "session closed");
      },
    });
    if (attached === null) {
      send(ws, { type: "error", code: "SESSION_NOT_FOUND", detail: sessionId });
      ws.close(1008, "session not found");
      return;
    }
    termClients.add(ws);
    send(ws, { type: "ready", session: attached.info, replay: attached.replay });
    ws.on("message", (raw: RawData) => {
      let msg: unknown;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (!isObject(msg) || typeof msg.type !== "string") return;
      if (msg.type === "input" && typeof msg.data === "string") {
        terminal.write(sessionId, msg.data);
      } else if (msg.type === "resize" && typeof msg.cols === "number" && typeof msg.rows === "number") {
        terminal.resize(sessionId, msg.cols, msg.rows);
      }
    });
    ws.on("error", () => {});
    ws.on("close", () => {
      termClients.delete(ws);
      attached.detach();
    });
  });

  function onMessage(ws: WebSocket, state: ClientState, data: RawData): void {
    let msg: unknown;
    try {
      msg = JSON.parse(String(data));
    } catch {
      return; // no id to answer to
    }
    if (!isObject(msg)) return;
    const { type, id } = msg;
    const invalid = (detail: string) => {
      if (isId(id)) respondError(ws, id, { code: "INVALID_OPERATION", detail });
    };
    if (typeof type !== "string") return invalid("message without a type");

    switch (type) {
      case "hello":
        if (state.role !== undefined) {
          // The role is fixed once set (by `hello` or by a first `request`); a repeat with the same role may update clientName.
          if (msg.role !== state.role) {
            send(ws, { type: "error", code: "INVALID_OPERATION", detail: `role is already ${state.role}` });
          } else {
            const name = sanitizeClientName(msg.clientName);
            if (name !== undefined) state.clientName = name;
          }
        } else if (msg.role === "mcp" || msg.role === "editor") {
          state.role = msg.role;
          const name = sanitizeClientName(msg.clientName);
          if (name !== undefined) state.clientName = name;
          if (msg.role === "editor") syncWorkspaceEditorContext();
        } else {
          send(ws, { type: "error", code: "INVALID_OPERATION", detail: `unknown role ${JSON.stringify(msg.role)}` });
          ws.close(1008, "unknown role");
        }
        return;
      case "editorState":
        void onEditorState(ws, state, msg);
        return;
      case "request":
        if (!isId(id)) return;
        state.role ??= "mcp";
        void onRequest(ws, state.role, state.clientName, id, msg.operation);
        return;
      case "subscribe":
        void onSubscribe(ws, msg.path);
        return;
      case "unsubscribe":
        void onUnsubscribe(ws, msg.path);
        return;
      default:
        if (isId(id)) return invalid(`unknown message type ${type}`);
        send(ws, { type: "error", code: "INVALID_OPERATION", detail: `unknown message type ${type}` });
        return;
    }
  }

  wss.on("connection", (ws: WebSocket) => {
    const state: ClientState = { role: undefined };
    clients.set(ws, state);
    ws.on("message", (data) => onMessage(ws, state, data));
    ws.on("error", () => {});
    ws.on("close", () => {
      const wasEditor = state.role === "editor";
      clients.delete(ws);
      for (const [path, subs] of subscriptions) {
        subs.delete(ws);
        if (subs.size === 0) subscriptions.delete(path);
      }
      if (wasEditor) syncWorkspaceEditorContext();
      // Requests of a closed client still run; their replies are dropped by send().
    });
  });

  // ---------- HTTP ----------

  async function serveStatic(req: IncomingMessage, res: ServerResponse, pathname: string): Promise<void> {
    const notFound = () => {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end("not found");
    };
    if (editorDir === undefined) {
      if (pathname !== "/" && pathname !== "/index.html") return notFound();
      res.writeHead(200, { "content-type": CONTENT_TYPES[".html"]! });
      res.end(req.method === "HEAD" ? undefined : PLACEHOLDER);
      return;
    }
    let decoded: string;
    try {
      decoded = decodeURIComponent(pathname);
    } catch {
      return notFound();
    }
    if (decoded.includes("\0")) return notFound();
    const inside = (root: string, p: string) => {
      const rel = relative(root, p);
      return !(rel.startsWith(`..${sep}`) || rel === ".." || isAbsolute(rel));
    };
    let file = resolve(editorDir, `.${decoded}`);
    if (!inside(editorDir, file)) return notFound();
    try {
      // Compare real paths too: a symlink inside editorDir must not lead outside it.
      const root = await realpath(editorDir);
      file = await realpath(file);
      if ((await stat(file)).isDirectory()) file = await realpath(join(file, "index.html"));
      if (!inside(root, file)) return notFound();
      const body = await readFile(file);
      const ext = extname(file).toLowerCase();
      res.writeHead(200, {
        "content-type": CONTENT_TYPES[ext] ?? "application/octet-stream",
        "content-length": body.length,
        ...(ext === ".html" ? { "cache-control": "no-cache" } : {}),
      });
      res.end(req.method === "HEAD" ? undefined : body);
    } catch {
      notFound();
    }
  }

  const bindHost = opts.host ?? DEFAULT_HOST;
  const pairing = opts.cloud !== undefined ? (opts.cloud.pairing ?? new CloudPairingManager()) : undefined;
  const extraHosts = new Set<string>(
    (opts.allowedHosts ?? []).map((h) => h.trim().toLowerCase()).filter((h) => h !== ""),
  );
  if (!isLoopbackHost(bindHost) && bindHost !== "0.0.0.0" && bindHost !== "::") {
    extraHosts.add(bindHost.trim().toLowerCase());
  }

  let actualPort = 0;

  /** Only loopback host names: a page on another domain that DNS-rebinds to 127.0.0.1 is refused. */
  const localHostAllowed = (req: IncomingMessage) => {
    const host = req.headers.host?.toLowerCase();
    if (host === `127.0.0.1:${actualPort}` || host === `localhost:${actualPort}` || host === `[::1]:${actualPort}`) return true;
    // Clients omit the default port from Host.
    return actualPort === 80 && (host === "127.0.0.1" || host === "localhost" || host === "[::1]");
  };

  /** Loopback, explicitly allowed hosts, or trusted `tailscale serve` loopback proxy (`*.ts.net`). */
  const cloudHostAllowed = (req: IncomingMessage) => {
    if (localHostAllowed(req)) return true;
    const host = req.headers.host?.toLowerCase();
    if (!host) return false;
    if (extraHosts.has(host)) return true;
    for (const h of extraHosts) {
      if (host === `${h}:${actualPort}`) return true;
    }
    const isLoopbackRemote = isLoopbackHost(req.socket.remoteAddress ?? "");
    if (
      isLoopbackRemote &&
      /^[a-z0-9.-]+\.ts\.net(?::\d+)?$/.test(host) &&
      (isTrustedTailscaleUser(req, opts.cloud?.tailscaleUser, true) || req.url?.startsWith("/api/cloud/info"))
    ) {
      return true;
    }
    // When binding 0.0.0.0 / :: with cloud enabled, accept private LAN IP Host headers (for LAN discovery + 6-digit pairing).
    if (
      opts.cloud !== undefined &&
      (bindHost === "0.0.0.0" || bindHost === "::") &&
      /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)\d+\.\d+(?::\d+)?$/.test(host)
    ) {
      const bare = host.includes(":") ? host.slice(0, host.lastIndexOf(":")) : host;
      const portPart = host.includes(":") ? host.slice(host.lastIndexOf(":") + 1) : undefined;
      if (portPart === undefined ? actualPort === 80 : Number(portPart) === actualPort) {
        return bare.length > 0;
      }
    }
    return false;
  };

  const isLoopbackRequest = (req: IncomingMessage) =>
    isLoopbackHost(req.socket.remoteAddress ?? "") && localHostAllowed(req);

  /** No Origin (same-origin GET, non-browser clients) or our own loopback origin. */
  const originAllowed = (req: IncomingMessage) => {
    const origin = req.headers.origin?.toLowerCase();
    return (
      origin === undefined ||
      origin === `http://127.0.0.1:${actualPort}` ||
      origin === `http://localhost:${actualPort}` ||
      origin === `http://[::1]:${actualPort}`
    );
  };

  /** Cloud API is called by server-to-server clients (no Origin) or an allowed host's origin. */
  const cloudOriginAllowed = (req: IncomingMessage) => {
    const origin = req.headers.origin;
    if (origin === undefined) return true;
    if (originAllowed(req)) return true;
    try {
      const u = new URL(origin);
      const h = u.host.toLowerCase();
      return extraHosts.has(h) || extraHosts.has(u.hostname.toLowerCase());
    } catch {
      return false;
    }
  };

  const server = createServer((req, res) => {
    const pathname = (req.url ?? "/").split("?")[0]!;

    if (pathname === "/health") {
      if (!cloudHostAllowed(req)) {
        res.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
        res.end("forbidden");
        return;
      }
      if (req.method !== "GET" && req.method !== "HEAD") {
        res.writeHead(405, { allow: "GET, HEAD" });
        res.end();
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      const payload = { ok: true, name: "vector", version: VERSION, ...(opts.cloud !== undefined ? { cloud: true } : {}) };
      res.end(req.method === "HEAD" ? undefined : JSON.stringify(payload));
      return;
    }

    if (pathname === "/api/cloud" || pathname.startsWith("/api/cloud/")) {
      if (!cloudHostAllowed(req) || !cloudOriginAllowed(req)) {
        res.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
        res.end("forbidden");
        return;
      }
      if (opts.cloud === undefined) {
        const body = Buffer.from(JSON.stringify({ code: "NOT_FOUND", detail: "modo nube no habilitado" }));
        res.writeHead(404, { "content-type": "application/json; charset=utf-8", "content-length": String(body.length) });
        res.end(body);
        return;
      }
      void handleCloudApi(req, res, new URL(req.url ?? "/", "http://127.0.0.1"), opts.cloud.storage, {
        version: VERSION,
        isLoopbackRemote: isLoopbackHost(req.socket.remoteAddress ?? ""),
        ...(opts.cloud.token !== undefined ? { token: opts.cloud.token } : {}),
        ...(pairing !== undefined ? { pairing } : {}),
        ...(opts.cloud.tailscaleUser !== undefined ? { tailscaleUser: opts.cloud.tailscaleUser } : {}),
        ...(opts.cloud.serverName !== undefined ? { serverName: opts.cloud.serverName } : {}),
        ...(opts.cloud.mcpHandler !== undefined ? { mcpHandler: opts.cloud.mcpHandler } : {}),
      });
      return;
    }

    // All local editor, filesystem, and workspace endpoints remain strictly loopback-only.
    if (!isLoopbackRequest(req)) {
      res.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
      res.end("forbidden");
      return;
    }
    if (pathname === "/api" || pathname.startsWith("/api/")) {
      if (!originAllowed(req)) {
        res.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
        res.end("forbidden");
        return;
      }
      if (req.method !== "GET" && req.method !== "POST") {
        res.writeHead(405, { allow: "GET, POST" });
        res.end();
        return;
      }
      const serverInfo = (): ServerInfo => {
        let mcpClients = 0;
        let editorClients = 0;
        const mcpClientNames = new Set<string>();
        for (const st of clients.values()) {
          if (st.role === "mcp") {
            mcpClients++;
            if (st.clientName) mcpClientNames.add(st.clientName);
          } else if (st.role === "editor") editorClients++;
        }
        return {
          version: VERSION,
          port: actualPort,
          pid: process.pid,
          hubFile: opts.hubFile ?? null,
          cloudEnabled: opts.cloud !== undefined,
          cloudMcpEnabled: opts.cloud?.mcpHandler !== undefined,
          projectDir: resolveProjectDir(import.meta.url),
          openDocuments: workspace.openPaths().map((path) => {
            const by = workspace.openedBy(path);
            const mcpActive = workspace.isMcpActive(path);
            const mcpClient = workspace.mcpClient(path);
            const persisted = workspace.isPersisted(path);
            const name = workspace.documentName(path);
            return {
              path,
              dirty: workspace.isDirty(path),
              ...(name !== undefined ? { name } : {}),
              ...(!persisted ? { unsaved: true } : {}),
              ...(by !== undefined ? { openedBy: by } : {}),
              ...(mcpActive ? { mcpActive: true } : {}),
              ...(mcpClient !== undefined ? { mcpClient } : {}),
            };
          }),
          mcpClients,
          ...(mcpClientNames.size > 0 ? { mcpClientNames: [...mcpClientNames] } : {}),
          editorClients,
        };
      };
      const localCloud: LocalCloudBridge | undefined =
        opts.cloud !== undefined && pairing !== undefined
          ? {
              url: `http://127.0.0.1:${actualPort}`,
              ...(opts.cloud.token !== undefined ? { token: opts.cloud.token } : {}),
              pairing,
            }
          : undefined;
      void handleApi(res, new URL(req.url ?? "/", "http://127.0.0.1"), workspace, workspace.systemFonts, {
        req,
        serverInfo,
        terminal,
        effectPresets,
        ...(opts.cloudSync !== undefined ? { cloudSync: opts.cloudSync } : {}),
        ...(opts.cloudService !== undefined ? { cloudService: opts.cloudService } : {}),
        ...(localCloud !== undefined ? { localCloud } : {}),
      });
      return;
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { allow: "GET, HEAD" });
      res.end();
      return;
    }
    serveStatic(req, res, pathname).catch(() => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });

  server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const reject = (status: string) => {
      socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
      socket.destroy();
    };
    socket.on("error", () => {});
    const pathname = (req.url ?? "").split("?")[0];
    if (pathname !== "/hub" && pathname !== "/ws/terminal") return reject("404 Not Found");
    if (!isLoopbackRequest(req) || !originAllowed(req)) return reject("403 Forbidden");
    if (pathname === "/ws/terminal") {
      termWss.handleUpgrade(req, socket, head, (ws) => termWss.emit("connection", ws, req));
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
  });

  await new Promise<void>((res, rej) => {
    server.once("error", rej);
    server.listen(opts.port, bindHost, () => {
      server.off("error", rej);
      res();
    });
  });
  const address = server.address();
  actualPort = typeof address === "object" && address !== null ? address.port : opts.port;
  terminal.setPort(actualPort);
  const displayHost = bindHost === "0.0.0.0" || bindHost === "::" ? DEFAULT_HOST : bindHost;
  const url = `http://${displayHost}:${actualPort}`;

  let beacon: LanBeacon | null = null;
  if (opts.cloud !== undefined && (opts.cloud.lanDiscovery ?? !isLoopbackHost(bindHost))) {
    beacon = await startLanBeacon({
      httpPort: actualPort,
      version: VERSION,
      ...(opts.cloud.serverName !== undefined ? { serverName: opts.cloud.serverName } : {}),
    });
  }

  let closing: Promise<void> | undefined;
  const close = () =>
    (closing ??= (async () => {
      stopEvents();
      if (beacon !== null) await beacon.close();
      await terminal.disposeAll();
      for (const ws of clients.keys()) ws.terminate();
      for (const ws of termClients) ws.terminate();
      await new Promise<void>((r) => wss.close(() => r()));
      await new Promise<void>((r) => termWss.close(() => r()));
      await new Promise<void>((r) => {
        server.close(() => r());
        server.closeAllConnections();
      });
      await workspace.closeAll();
    })());

  return { port: actualPort, host: bindHost, url, close };
}
