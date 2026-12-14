import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile, realpath, stat } from "node:fs/promises";
import type { Duplex } from "node:stream";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { WebSocketServer, WebSocket, type RawData } from "ws";
import { canonicalPath } from "./paths";
import { parseOperation, toVectorError, VectorError, type Operation } from "./protocol";
import type { Workspace } from "./workspace";

/**
 * The local hub: serves the editor's static files, accepts WebSocket clients on `/hub` (the MCP
 * server and the browser editor) and routes document operations.
 *
 * Notes for the plan-3 editor:
 * - If the editor does not answer a forwarded request within the timeout, the hub disconnects it
 *   and hands its paths back to the workspace. After that the editor must stop writing those
 *   files and register them again (`opened`) once it reconnects; registration may then conflict.
 * - `{type:"conflict", path, reason:"busy"}` is transient (an operation on the path was in
 *   flight): the editor may retry `opened` shortly. A conflict without `reason` is not transient.
 * - After a successful forwarded `save` with `saveAs`, the hub moves the editor's registration
 *   from the old path to the new one. After a successful forwarded `newFromTemplate`, the hub
 *   registers the new path for the editor (the template stays registered too). The editor may
 *   also send `closed` (old) / `opened` (new) itself, before or after its response: both orders
 *   are handled idempotently; if it sent `closed(new)` before answering, the new path is left
 *   unregistered (it goes to the workspace).
 *
 * Protocol (JSON text messages):
 * - client → hub: `{type:"hello", role:"editor"|"mcp"}`. A client that sends `request` before any
 *   `hello` is treated as `mcp` (so the MCP may skip the handshake). An unknown role gets an
 *   `error` message and the socket is closed with 1008. A second `hello` with another role is
 *   refused with an `error`.
 * - mcp → hub: `{type:"request", id, operation}`; hub → mcp: `{type:"response", id, ok:true, result}`
 *   or `{type:"response", id, ok:false, error:{code, detail}}`.
 * - editor → hub: `{type:"opened", path}` (answered with `registered`, `conflict` or `error`) and
 *   `{type:"closed", path}` (no answer; fails requests still pending on that path, except a
 *   saveAs moving away from it).
 * - hub → editor: `{type:"request", id, operation}` (id is hub-side); editor → hub:
 *   `{type:"response", id, ok, result | error}`.
 * - HTTP and the upgrade require `Host: 127.0.0.1:<port>` or `localhost:<port>` (DNS rebinding).
 *
 * Routing: an operation whose source path an editor has registered goes to that editor (the editor
 * is the authority over what it has open); everything else is executed by the Workspace. While a
 * forwarded saveAs/newFromTemplate is pending, its target is reserved: workspace operations on it
 * fail with BUSY and other editors' `opened` gets a busy conflict.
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
type ClientState = { role: Role | undefined; paths: Set<string> };
type RequestId = string | number;
type Pending = {
  editor: WebSocket;
  /** The registered path the request was routed by. */
  path: string;
  /** The second path a forwarded saveAs/newFromTemplate writes; claimed in `inflight` meanwhile. */
  target: string | undefined;
  /** Set when the editor sent `closed(target)` meanwhile: success then must not register it. */
  targetClosed: boolean;
  operation: Operation;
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

  /**
   * Removes a pending forward: clears its timer and releases its target claim. Every removal goes
   * through here, so the claim is released exactly once.
   */
  function settle(hubId: string): Pending | undefined {
    const req = pending.get(hubId);
    if (req === undefined) return undefined;
    pending.delete(hubId);
    clearTimeout(req.timer);
    if (req.target !== undefined) release([req.target]);
    return req;
  }

  /** Drops every path of `editor` and fails its forwarded requests. */
  function dropEditor(editor: WebSocket, detail: string): void {
    // Scan the registry itself: the client's state may already be gone.
    for (const [p, owner] of registry) if (owner === editor) registry.delete(p);
    clients.get(editor)?.paths.clear();
    for (const [hubId, req] of pending) {
      if (req.editor !== editor) continue;
      settle(hubId);
      respondError(req.client, req.clientId, unavailable(detail));
    }
  }

  /** The editor still connected and known: the only state in which it may be registered. */
  const alive = (ws: WebSocket) => ws.readyState === WebSocket.OPEN && clients.has(ws);

  /** Registers `path` for `ws` (if it is alive and nobody else has it). */
  function register(ws: WebSocket, path: string): boolean {
    const owner = registry.get(path);
    if (!alive(ws) || (owner !== undefined && owner !== ws)) return false;
    registry.set(path, ws);
    clients.get(ws)?.paths.add(path);
    return true;
  }

  /**
   * Paths touched by workspace operations the hub is running (source and targets), counted. An
   * editor cannot register a path while it is here: the workspace is (or is about to be) using it.
   */
  const inflight = new Map<string, number>();
  /** Paths whose `opened` is being processed (closing the workspace session) → that editor. */
  const opening = new Map<string, { ws: WebSocket; done: Promise<void> }>();

  const claim = (paths: string[]) => {
    for (const p of paths) inflight.set(p, (inflight.get(p) ?? 0) + 1);
  };
  const release = (paths: string[]) => {
    for (const p of paths) {
      const n = (inflight.get(p) ?? 0) - 1;
      if (n > 0) inflight.set(p, n);
      else inflight.delete(p);
    }
  };

  /**
   * True when something other than `ws`'s own pending forwards holds `path` in flight. An editor
   * may register the target of its own pending saveAs/newFromTemplate (it is the one writing it).
   */
  function busyFor(ws: WebSocket, path: string): boolean {
    let own = 0;
    for (const req of pending.values()) if (req.editor === ws && req.target === path) own++;
    return (inflight.get(path) ?? 0) > own;
  }

  /** The editor writing `path` through a pending forwarded saveAs/newFromTemplate, if any. */
  function writer(path: string): WebSocket | undefined {
    for (const req of pending.values()) if (req.target === path) return req.editor;
    return undefined;
  }

  /**
   * Canonicalization is async; running it one request at a time keeps messages in arrival order
   * (the claims below depend on it). Everything the hub keys by is canonical, like the Workspace.
   */
  let canonGate: Promise<void> = Promise.resolve();
  function canon<T>(fn: () => Promise<T>): Promise<T> {
    const prev = canonGate;
    let pass!: () => void;
    canonGate = new Promise<void>((r) => (pass = r));
    return prev.then(fn).finally(pass);
  }

  async function normalizeVct(path: unknown): Promise<string | undefined> {
    if (typeof path !== "string" || !isAbsolute(path) || !/\.vct$/i.test(path)) return undefined;
    return canon(() => canonicalPath(resolve(path)));
  }

  /**
   * Registers `path` for the editor. Answers `registered`, or `conflict` when another editor has
   * it, the workspace has unsaved changes on it, or (`reason: "busy"`) a workspace operation on
   * it is in flight; after a busy conflict the editor may retry.
   */
  async function onOpened(ws: WebSocket, state: ClientState, rawPath: unknown): Promise<void> {
    const path = await normalizeVct(rawPath);
    if (path === undefined) {
      send(ws, { type: "error", path: rawPath, code: "INVALID_PATH" });
      return;
    }
    const conflict = (busy = false) => send(ws, { type: "conflict", path, ...(busy ? { reason: "busy" } : {}) });
    const owner = registry.get(path);
    if (owner === ws) {
      send(ws, { type: "registered", path });
      return;
    }
    if (owner !== undefined) return conflict();
    const inProgress = opening.get(path);
    if (inProgress !== undefined) {
      if (inProgress.ws !== ws) return conflict(true);
      // A repeated `opened` from the same editor: answer once the first one settled.
      await inProgress.done;
      return onOpened(ws, state, path);
    }
    if (busyFor(ws, path)) return conflict(true);
    if (workspace.isOpen(path)) {
      // The editor does not take over a file with unsaved MCP changes; plan 3 decides the UI.
      if (workspace.isDirty(path)) return conflict();
      let finish!: () => void;
      opening.set(path, { ws, done: new Promise<void>((r) => (finish = r)) });
      try {
        await workspace.handle({ op: "close", path });
      } catch (e) {
        const err = toVectorError(e);
        if (err.code !== "NOT_OPEN") {
          send(ws, { type: "error", path, ...errorPayload(err) });
          return;
        }
      } finally {
        opening.delete(path);
        finish();
      }
      if (ws.readyState !== WebSocket.OPEN) return;
      // Something may have happened during the close (an MCP operation queued behind it, another
      // editor...). Everything below is synchronous: nothing can interleave.
      if (busyFor(ws, path)) return conflict(true);
      if (registry.has(path) || workspace.isOpen(path)) return conflict();
    }
    if (!alive(ws)) return; // e.g. a repeated `opened` that waited while the socket went away
    if (!register(ws, path)) return conflict();
    for (const req of pending.values()) if (req.editor === ws && req.target === path) req.targetClosed = false;
    send(ws, { type: "registered", path });
  }

  async function onClosed(ws: WebSocket, state: ClientState, rawPath: unknown): Promise<void> {
    const path = await normalizeVct(rawPath);
    if (path === undefined) {
      send(ws, { type: "error", path: rawPath, code: "INVALID_PATH" });
      return;
    }
    if (registry.get(path) === ws) registry.delete(path);
    state.paths.delete(path);
    for (const [hubId, req] of pending) {
      if (req.editor !== ws) continue;
      if (req.target === path) req.targetClosed = true;
      if (req.path !== path) continue;
      // A saveAs moves the document away from `path`: the editor may close the old path first.
      if (req.operation.op === "save" && req.target !== undefined) continue;
      settle(hubId);
      respondError(req.client, req.clientId, unavailable("the editor closed the document"));
    }
  }

  function onEditorResponse(ws: WebSocket, msg: Record<string, unknown>): void {
    const hubId = msg.id;
    if (typeof hubId !== "string") return;
    if (pending.get(hubId)?.editor !== ws) return; // unknown or late: dropped
    const req = settle(hubId)!;
    if (msg.ok === true) {
      // A successful saveAs: the editor's authority follows the document to its new path. A
      // successful newFromTemplate: the new document is the editor's too (the template stays
      // registered). The editor may also send `closed`/`opened` itself, before or after; both are
      // idempotent, and a `closed(target)` it sent meanwhile wins.
      if (req.target !== undefined) {
        if (req.operation.op === "save") {
          if (registry.get(req.path) === ws) registry.delete(req.path);
          clients.get(ws)?.paths.delete(req.path);
        }
        if (!req.targetClosed) register(ws, req.target);
      }
      respondOk(req.client, req.clientId, msg.result);
    } else if (isObject(msg.error) && typeof msg.error.code === "string") {
      respondError(req.client, req.clientId, msg.error as ErrorPayload);
    } else {
      respondError(req.client, req.clientId, unavailable("the editor sent a malformed response"));
    }
  }

  // ---------- routing ----------

  function forward(
    editor: WebSocket,
    path: string,
    target: string | undefined,
    client: WebSocket,
    clientId: RequestId,
    operation: Operation,
  ): void {
    const hubId = `h${++nextHubId}`;
    const timer = setTimeout(() => {
      if (settle(hubId) === undefined) return;
      respondError(client, clientId, unavailable(`the editor did not answer within ${editorTimeoutMs} ms`));
      // Presumed hung: its paths go back to the workspace, its other requests fail now, and its
      // socket is closed so it knows it lost them (it must register again after reconnecting).
      dropEditor(editor, "the editor stopped answering");
      editor.terminate();
    }, editorTimeoutMs);
    // The target is claimed until the forward settles: nobody else may register or write it.
    if (target !== undefined) claim([target]);
    pending.set(hubId, { editor, path, target, targetClosed: false, operation, client, clientId, timer });
    send(editor, { type: "request", id: hubId, operation });
  }

  const fileExists = (target: string, why: string) =>
    errorPayload(new VectorError("FILE_EXISTS", `${target} ${why}`));
  const busy = (path: string) => errorPayload(new VectorError("BUSY", `${path} is being written by the editor`));

  async function onRequest(ws: WebSocket, id: RequestId, input: unknown): Promise<void> {
    let op: Operation;
    try {
      const parsed = parseOperation(input);
      op = await canon(async () => {
        const out = { ...parsed, path: await canonicalPath(parsed.path) } as Operation;
        if (out.op === "newFromTemplate") out.templatePath = await canonicalPath(out.templatePath);
        if (out.op === "save" && out.saveAs !== undefined) out.saveAs = await canonicalPath(out.saveAs);
        return out;
      });
    } catch (e) {
      respondError(ws, id, errorPayload(e));
      return;
    }
    // `save` with `saveAs` and `newFromTemplate` write a second path (the target). When the
    // source is the editor's, the editor handles it; when only the target is, it is the editor's
    // open file and cannot be overwritten from here.
    const source = op.op === "newFromTemplate" ? op.templatePath : op.path;
    const target = op.op === "save" ? op.saveAs : op.op === "newFromTemplate" ? op.path : undefined;
    const touched = [...new Set([op.path, source, ...(target === undefined ? [] : [target])])];
    const writtenByEditor = touched.find((p) => writer(p) !== undefined);
    const editor = registry.get(source);
    if (editor !== undefined) {
      const writeTarget = target !== undefined && target !== source ? target : undefined;
      if (writeTarget !== undefined) {
        const targetOwner = registry.get(writeTarget);
        if (targetOwner !== undefined && targetOwner !== editor) {
          return respondError(ws, id, fileExists(writeTarget, "is open in another editor"));
        }
        if (writer(writeTarget) !== undefined) return respondError(ws, id, busy(writeTarget));
        if (workspace.isOpen(writeTarget) || inflight.has(writeTarget)) {
          return respondError(ws, id, fileExists(writeTarget, "is open in the workspace"));
        }
      }
      forward(editor, source, writeTarget, ws, id, op);
      return;
    }
    if (writtenByEditor !== undefined) return respondError(ws, id, busy(writtenByEditor));
    if (target !== undefined && registry.has(target)) {
      return respondError(ws, id, fileExists(target, "is open in the editor"));
    }
    // Claimed synchronously, before any await, so an `opened` arriving now sees them busy.
    claim(touched);
    try {
      respondOk(ws, id, await workspace.handle(op));
    } catch (e) {
      respondError(ws, id, errorPayload(e));
    } finally {
      release(touched);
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
        if (state.role !== undefined) {
          // The role is fixed once set (by `hello` or by a first `request`); a repeat is ignored.
          if (msg.role !== state.role) {
            send(ws, { type: "error", code: "INVALID_OPERATION", detail: `role is already ${state.role}` });
          }
        } else if (msg.role === "mcp" || msg.role === "editor") {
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
        if (editorOnly()) void onClosed(ws, state, msg.path);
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
      dropEditor(ws, "the editor disconnected");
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
      res.writeHead(200, {
        "content-type": CONTENT_TYPES[extname(file).toLowerCase()] ?? "application/octet-stream",
        "content-length": body.length,
      });
      res.end(req.method === "HEAD" ? undefined : body);
    } catch {
      notFound();
    }
  }

  let actualPort = 0;

  /** Only our own host names: a page on another domain that DNS-rebinds to 127.0.0.1 is refused. */
  const hostAllowed = (req: IncomingMessage) => {
    const host = req.headers.host;
    if (host === `127.0.0.1:${actualPort}` || host === `localhost:${actualPort}`) return true;
    // Clients omit the default port from Host.
    return actualPort === 80 && (host === "127.0.0.1" || host === "localhost");
  };

  const server = createServer((req, res) => {
    if (!hostAllowed(req)) {
      res.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
      res.end("forbidden");
      return;
    }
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

  server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const reject = (status: string) => {
      socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
      socket.destroy();
    };
    socket.on("error", () => {});
    if ((req.url ?? "").split("?")[0] !== "/hub") return reject("404 Not Found");
    const origin = req.headers.origin;
    if (!hostAllowed(req)) return reject("403 Forbidden");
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
      for (const hubId of [...pending.keys()]) settle(hubId);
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
