import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { isLoopbackHost } from "../hub";
import { handleCloudApi } from "./api";
import { CloudPairingManager, isTrustedTailscaleUser, startLanBeacon, type LanBeacon } from "./pairing";
import type { CloudStorage } from "./storage";

const VERSION = "1.0.0";
const DEFAULT_CLOUD_HOST = "0.0.0.0";

export type CloudMcpHandler = (req: IncomingMessage, res: ServerResponse) => Promise<void>;

export type StartCloudServerOptions = {
  port: number;
  host?: string;
  allowedHosts?: readonly string[];
  storage: CloudStorage;
  token?: string;
  pairing?: CloudPairingManager;
  tailscaleUser?: string;
  serverName?: string;
  lanDiscovery?: boolean;
  /** Lazily invoked on the first `/api/cloud/mcp` request so idle RAM stays minimal. */
  loadMcpHandler?: () => Promise<{ handler: CloudMcpHandler; close?: () => Promise<void> } | undefined>;
};

export type RunningCloudServer = {
  port: number;
  host: string;
  url: string;
  close(): Promise<void>;
};

/**
 * Lightweight standalone Vector Cloud HTTP server (`/health` and `/api/cloud/*` only).
 * Does not load the editor, system fonts, PTYs, or `hub.json` so it runs cleanly in the background
 * without interfering with opening or closing the Vector desktop app.
 */
export async function startCloudServer(opts: StartCloudServerOptions): Promise<RunningCloudServer> {
  const bindHost = opts.host ?? DEFAULT_CLOUD_HOST;
  const pairing = opts.pairing ?? new CloudPairingManager();
  const extraHosts = new Set((opts.allowedHosts ?? []).map((h) => h.trim().toLowerCase()).filter(Boolean));
  let actualPort = opts.port;

  let mcpLoaded: Promise<{ handler: CloudMcpHandler; close?: () => Promise<void> } | undefined> | null = null;
  let mcpCleanup: (() => Promise<void>) | undefined;
  const resolveMcpHandler = async (): Promise<CloudMcpHandler | undefined> => {
    if (!opts.loadMcpHandler) return undefined;
    if (mcpLoaded === null) {
      mcpLoaded = opts
        .loadMcpHandler()
        .then((res) => {
          mcpCleanup = res?.close;
          return res;
        })
        .catch(() => undefined);
    }
    return (await mcpLoaded)?.handler;
  };

  const localHostAllowed = (req: IncomingMessage) => {
    const host = req.headers.host?.toLowerCase();
    if (host === `127.0.0.1:${actualPort}` || host === `localhost:${actualPort}` || host === `[::1]:${actualPort}`) return true;
    return actualPort === 80 && (host === "127.0.0.1" || host === "localhost" || host === "[::1]");
  };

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
      (isTrustedTailscaleUser(req, opts.tailscaleUser, true) || req.url?.startsWith("/api/cloud/info"))
    ) {
      return true;
    }
    if (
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

  const cloudOriginAllowed = (req: IncomingMessage) => {
    const origin = req.headers.origin;
    if (origin === undefined) return true;
    const low = origin.toLowerCase();
    if (
      low === `http://127.0.0.1:${actualPort}` ||
      low === `http://localhost:${actualPort}` ||
      low === `http://[::1]:${actualPort}`
    ) {
      return true;
    }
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
      const payload = { ok: true, name: "vector-cloud", version: VERSION, cloud: true, mode: "cloud-only" };
      res.writeHead(200, { "content-type": "application/json" });
      res.end(req.method === "HEAD" ? undefined : JSON.stringify(payload));
      return;
    }

    if (pathname === "/api/cloud" || pathname.startsWith("/api/cloud/")) {
      if (!cloudHostAllowed(req) || !cloudOriginAllowed(req)) {
        res.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
        res.end("forbidden");
        return;
      }
      const lazyMcpHandler: CloudMcpHandler | undefined = opts.loadMcpHandler
        ? async (mReq, mRes) => {
            const handler = await resolveMcpHandler();
            if (!handler) {
              const body = Buffer.from(JSON.stringify({ code: "NOT_FOUND", detail: "MCP remoto no disponible" }));
              mRes.writeHead(404, { "content-type": "application/json; charset=utf-8", "content-length": String(body.length) });
              mRes.end(body);
              return;
            }
            await handler(mReq, mRes);
          }
        : undefined;
      void handleCloudApi(req, res, new URL(req.url ?? "/", "http://127.0.0.1"), opts.storage, {
        version: VERSION,
        isLoopbackRemote: isLoopbackHost(req.socket.remoteAddress ?? ""),
        ...(opts.token !== undefined ? { token: opts.token } : {}),
        pairing,
        ...(opts.tailscaleUser !== undefined ? { tailscaleUser: opts.tailscaleUser } : {}),
        ...(opts.serverName !== undefined ? { serverName: opts.serverName } : {}),
        ...(lazyMcpHandler !== undefined ? { mcpHandler: lazyMcpHandler } : {}),
      });
      return;
    }

    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("not found");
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
  const displayHost = bindHost === "0.0.0.0" || bindHost === "::" ? "127.0.0.1" : bindHost;
  const url = `http://${displayHost}:${actualPort}`;

  let beacon: LanBeacon | null = null;
  if (opts.lanDiscovery ?? !isLoopbackHost(bindHost)) {
    beacon = await startLanBeacon({
      httpPort: actualPort,
      version: VERSION,
      ...(opts.serverName !== undefined ? { serverName: opts.serverName } : {}),
    });
  }

  let closing: Promise<void> | undefined;
  const close = () =>
    (closing ??= (async () => {
      if (beacon !== null) await beacon.close();
      await new Promise<void>((r) => {
        server.close(() => r());
        server.closeAllConnections();
      });
      if (mcpCleanup) await mcpCleanup().catch(() => undefined);
    })());

  return { port: actualPort, host: bindHost, url, close };
}
