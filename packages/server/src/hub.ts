import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile, stat } from "node:fs/promises";
import type { Duplex } from "node:stream";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { WebSocketServer, WebSocket, type RawData } from "ws";
import { parseOperation, toVectorError, VectorError, type Operation } from "./protocol";
import type { Workspace } from "./workspace";

/**
 * The local hub: serves the editor's static files, accepts WebSocket clients on `/hub` (the MCP
 * server and the browser editor) and routes document operations.
 *
 * Protocol (JSON text messages):
 * - client → hub: `{type:"hello", role:"editor"|"mcp"}`. A client that sends `request` before any
 *   `hello` is treated as `mcp` (so the MCP may skip the handshake). An unknown role gets an
 *   `error` message and the socket is closed with 1008.
 * - mcp → hub: `{type:"request", id, operation}`; hub → mcp: `{type:"response", id, ok:true, result}`
 *   or `{type:"response", id, ok:false, error:{code, detail}}`.
 * - editor → hub: `{type:"opened", path}` (answered with `registered`, `conflict` or `error`) and
 *   `{type:"closed", path}` (no answer).
 * - hub → editor: `{type:"request", id, operation}` (id is hub-side); editor → hub:
 *   `{type:"response", id, ok, result | error}`.
 *
 * Routing: an operation whose `path` an editor has registered goes to that editor (the editor is the
 * authority over what it has open); everything else is executed by the Workspace.
 */

export type StartServerOptions = {
  port: number;
  /** Directory with the built editor. Without it `/` serves a placeholder page. */
  editorDir?: string;
  workspace: Workspace;
  /** How long a forwarded request may wait for the editor. Default 10000. */
  editorTimeoutMs?: number;
};

export type RunningServer = {
  port: number;
  url: string;
  /** Terminates every WebSocket client, closes the HTTP server and the Workspace (keeping autosaves). */
  close(): Promise<void>;
};

const HOST = "127.0.0.1";
const VERSION = "0.1.0";
const MAX_PAYLOAD = 64 * 1024 * 1024;
const DEFAULT_EDITOR_TIMEOUT_MS = 10_000;

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json; charset=utf-8",
  ".woff2": "font/woff2",
};

const PLACEHOLDER = `<!DOCTYPE html>
<html lang="es">
<head><meta charset="utf-8"><title>Vector</title></head>
<body><p>Vector — el editor llega en el plan 3</p></body>
</html>
`;

type Role = "mcp" | "editor";
type ClientState = { role: Role | undefined; paths: Set<string> };
type RequestId = string | number;
type Pending = {
  editor: WebSocket;
  client: WebSocket;
  clientId: RequestId;
  timer: NodeJS.Timeout;
};
type ErrorPayload = { code: string; detail?: string };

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
  const editorTimeoutMs = opts.editorTimeoutMs ?? DEFAULT_EDITOR_TIMEOUT_MS;
  const editorDir = opts.editorDir === undefined ? undefined : resolve(opts.editorDir);

  const clients = new Map<WebSocket, ClientState>();
  /** Path → the editor socket that has it open. */
  const registry = new Map<string, WebSocket>();
  /** Hub-side request id → the forwarded request. */
  const pending = new Map<string, Pending>();
  let nextHubId = 0;

  // ---------- responses ----------

  const respondOk = (ws: WebSocket, id: RequestId, result: unknown) =>
    send(ws, { type: "response", id, ok: true, result });
  const respondError = (ws: WebSocket, id: RequestId, error: ErrorPayload) =>
    send(ws, { type: "response", id, ok: false, error });
  const unavailable = (detail: string): ErrorPayload => ({ code: "EDITOR_UNAVAILABLE", detail });

  // ---------- editor registry ----------

  /** Drops every path of `editor` and fails its forwarded requests. */
  function dropEditor(editor: WebSocket, detail: string): void {
    const state = clients.get(editor);
    if (state) {
      for (const p of state.paths) if (registry.get(p) === editor) registry.delete(p);
      state.paths.clear();
    }
    for (const [hubId, req] of pending) {
      if (req.editor !== editor) continue;
      clearTimeout(req.timer);
      pending.delete(hubId);
      respondError(req.client, req.clientId, unavailable(detail));
    }
  }

  function normalizeVct(path: unknown): string | undefined {
    if (typeof path !== "string" || !isAbsolute(path) || !/\.vct$/i.test(path)) return undefined;
    return resolve(path);
  }

  async function onOpened(ws: WebSocket, state: ClientState, rawPath: unknown): Promise<void> {
    const path = normalizeVct(rawPath);
    if (path === undefined) {
      send(ws, { type: "error", path: rawPath, code: "INVALID_PATH" });
      return;
    }
    const owner = registry.get(path);
    if (owner === ws) {
      send(ws, { type: "registered", path });
      return;
    }
    if (owner !== undefined) {
      send(ws, { type: "conflict", path });
      return;
    }
    if (workspace.isOpen(path)) {
      // The editor does not take over a file with unsaved MCP changes; plan 3 decides the UI.
      if (workspace.isDirty(path)) {
        send(ws, { type: "conflict", path });
        return;
      }
      try {
        await workspace.handle({ op: "close", path });
      } catch (e) {
        send(ws, { type: "error", path, ...errorPayload(e) });
        return;
      }
      if (ws.readyState !== WebSocket.OPEN) return;
      // Something may have happened during the close.
      if ((registry.has(path) && registry.get(path) !== ws) || workspace.isOpen(path)) {
        send(ws, { type: "conflict", path });
        return;
      }
    }
    registry.set(path, ws);
    state.paths.add(path);
    send(ws, { type: "registered", path });
  }

  function onClosed(ws: WebSocket, state: ClientState, rawPath: unknown): void {
    const path = normalizeVct(rawPath);
    if (path === undefined) {
      send(ws, { type: "error", path: rawPath, code: "INVALID_PATH" });
      return;
    }
    if (registry.get(path) === ws) registry.delete(path);
    state.paths.delete(path);
  }

  function onEditorResponse(ws: WebSocket, msg: Record<string, unknown>): void {
    const hubId = msg.id;
    if (typeof hubId !== "string") return;
    const req = pending.get(hubId);
    if (req === undefined || req.editor !== ws) return; // unknown or late: dropped
    clearTimeout(req.timer);
    pending.delete(hubId);
    if (msg.ok === true) {
      respondOk(req.client, req.clientId, msg.result);
    } else if (isObject(msg.error) && typeof msg.error.code === "string") {
      respondError(req.client, req.clientId, msg.error as ErrorPayload);
    } else {
      respondError(req.client, req.clientId, unavailable("the editor sent a malformed response"));
    }
  }

  // ---------- routing ----------

  function forward(editor: WebSocket, client: WebSocket, clientId: RequestId, operation: Operation): void {
    const hubId = `h${++nextHubId}`;
    const timer = setTimeout(() => {
      const req = pending.get(hubId);
      if (req === undefined) return;
      pending.delete(hubId);
      respondError(client, clientId, unavailable(`the editor did not answer within ${editorTimeoutMs} ms`));
      // Presumed hung: its paths go back to the workspace and its other requests fail now.
      dropEditor(editor, "the editor stopped answering");
    }, editorTimeoutMs);
    pending.set(hubId, { editor, client, clientId, timer });
    send(editor, { type: "request", id: hubId, operation });
  }

  async function onRequest(ws: WebSocket, id: RequestId, input: unknown): Promise<void> {
    let op: Operation;
    try {
      op = parseOperation(input);
    } catch (e) {
      respondError(ws, id, errorPayload(e));
      return;
    }
    // `save` with `saveAs` and `newFromTemplate` write a second path (the target). When the
    // source is the editor's, the editor handles it; when only the target is, it is the editor's
    // open file and cannot be overwritten from here.
    const source = op.op === "newFromTemplate" ? op.templatePath : op.path;
    const target = op.op === "save" ? op.saveAs : op.op === "newFromTemplate" ? op.path : undefined;
    const editor = registry.get(source);
    if (editor !== undefined) {
      forward(editor, ws, id, op);
      return;
    }
    if (target !== undefined && registry.has(target)) {
      respondError(ws, id, errorPayload(new VectorError("FILE_EXISTS", `${target} is open in the editor`)));
      return;
    }
    try {
      respondOk(ws, id, await workspace.handle(op));
    } catch (e) {
      respondError(ws, id, errorPayload(e));
    }
  }

  // ---------- WebSocket ----------

  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD });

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

    const editorOnly = () => {
      if (state.role === "editor") return true;
      send(ws, { type: "error", code: "INVALID_OPERATION", detail: `${type} is only for editors` });
      return false;
    };

    switch (type) {
      case "hello":
        if (msg.role === "mcp" || msg.role === "editor") {
          state.role = msg.role;
        } else {
          send(ws, { type: "error", code: "INVALID_OPERATION", detail: `unknown role ${JSON.stringify(msg.role)}` });
          ws.close(1008, "unknown role");
        }
        return;
      case "request":
        if (!isId(id)) return;
        state.role ??= "mcp";
        if (state.role !== "mcp") return invalid("editors do not send requests");
        void onRequest(ws, id, msg.operation);
        return;
      case "opened":
        if (editorOnly()) void onOpened(ws, state, msg.path);
        return;
      case "closed":
        if (editorOnly()) onClosed(ws, state, msg.path);
        return;
      case "response":
        if (editorOnly()) onEditorResponse(ws, msg);
        return;
      default:
        return invalid(`unknown message type ${type}`);
    }
  }

  wss.on("connection", (ws: WebSocket) => {
    const state: ClientState = { role: undefined, paths: new Set() };
    clients.set(ws, state);
    ws.on("message", (data) => onMessage(ws, state, data));
    ws.on("error", () => {});
    ws.on("close", () => {
      if (state.role === "editor") dropEditor(ws, "the editor disconnected");
      clients.delete(ws);
      // Pending requests of a closed MCP client stay until answered; their replies are dropped by send().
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
    let file = resolve(editorDir, `.${decoded}`);
    const rel = relative(editorDir, file);
    if (rel.startsWith(`..${sep}`) || rel === ".." || isAbsolute(rel)) return notFound();
    try {
      if ((await stat(file)).isDirectory()) file = join(file, "index.html");
      const body = await readFile(file);
      res.writeHead(200, {
        "content-type": CONTENT_TYPES[extname(file).toLowerCase()] ?? "application/octet-stream",
        "content-length": body.length,
      });
      res.end(req.method === "HEAD" ? undefined : body);
    } catch {
      notFound();
    }
  }

  const server = createServer((req, res) => {
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { allow: "GET, HEAD" });
      res.end();
      return;
    }
    const pathname = (req.url ?? "/").split("?")[0]!;
    if (pathname === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, name: "vector", version: VERSION }));
      return;
    }
    serveStatic(req, res, pathname).catch(() => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });

  let actualPort = 0;

  server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const reject = (status: string) => {
      socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
      socket.destroy();
    };
    socket.on("error", () => {});
    if ((req.url ?? "").split("?")[0] !== "/hub") return reject("404 Not Found");
    const origin = req.headers.origin;
    if (
      origin !== undefined &&
      origin !== `http://127.0.0.1:${actualPort}` &&
      origin !== `http://localhost:${actualPort}`
    ) {
      return reject("403 Forbidden");
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
  });

  await new Promise<void>((res, rej) => {
    server.once("error", rej);
    server.listen(opts.port, HOST, () => {
      server.off("error", rej);
      res();
    });
  });
  const address = server.address();
  actualPort = typeof address === "object" && address !== null ? address.port : opts.port;
  const url = `http://${HOST}:${actualPort}`;

  let closing: Promise<void> | undefined;
  const close = () =>
    (closing ??= (async () => {
      for (const req of pending.values()) clearTimeout(req.timer);
      pending.clear();
      for (const ws of clients.keys()) ws.terminate();
      await new Promise<void>((r) => wss.close(() => r()));
      await new Promise<void>((r) => {
        server.close(() => r());
        server.closeAllConnections();
      });
      await workspace.closeAll();
    })());

  return { port: actualPort, url, close };
}
