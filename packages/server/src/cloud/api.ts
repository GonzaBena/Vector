import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { hostname } from "node:os";
import { isTrustedTailscaleUser, type CloudPairingManager } from "./pairing";
import {
  CloudError,
  MAX_CLOUD_FILE_BYTES,
  MAX_CLOUD_FONT_BYTES,
  normalizeEtag,
  type CloudItemKind,
  type CloudStorage,
} from "./storage";

export type CloudApiOptions = {
  version: string;
  serverName?: string;
  /** When set, `/api/cloud/*` requires `Authorization: Bearer <token>` (or trusted Tailscale identity). */
  token?: string;
  /** Manages short-lived 6-digit pairing codes for `/api/cloud/pair/claim`. */
  pairing?: CloudPairingManager;
  /** Tailscale login allowed for 1-click pairing & auth when proxied via loopback `tailscale serve`. */
  tailscaleUser?: string;
  /** Whether the underlying TCP socket is loopback (required before trusting `Tailscale-User-Login`). */
  isLoopbackRemote?: boolean;
  /** Optional authenticated MCP Streamable HTTP handler mounted at `/api/cloud/mcp`. */
  mcpHandler?: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
};

const MAX_JSON_BYTES = 1024 * 1024;

const hashToken = (s: string): Buffer => createHash("sha256").update(s, "utf8").digest();

/** Constant-time verification of `Authorization: Bearer <token>`. */
export function isAuthorizedBearer(req: IncomingMessage, expectedToken: string | undefined): boolean {
  if (expectedToken === undefined || expectedToken === "") return true;
  const header = req.headers.authorization;
  if (typeof header !== "string") return false;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match) return false;
  return timingSafeEqual(hashToken(match[1]!.trim()), hashToken(expectedToken));
}

function sendJson(res: ServerResponse, status: number, body: unknown, extraHeaders: Record<string, string> = {}): void {
  const data = Buffer.from(JSON.stringify(body));
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": String(data.length),
    "cache-control": "no-store",
    ...extraHeaders,
  });
  res.end(data);
}

function sendBytes(res: ServerResponse, type: string, bytes: Uint8Array, etag: string): void {
  res.writeHead(200, {
    "content-type": type,
    "content-length": String(bytes.byteLength),
    "cache-control": "no-store",
    etag: `"${etag}"`,
  });
  res.end(bytes);
}

function sendNotModified(res: ServerResponse, etag: string): void {
  res.writeHead(304, { etag: `"${etag}"`, "cache-control": "no-store" });
  res.end();
}

async function readBodyBytes(req: IncomingMessage, maxBytes: number): Promise<Uint8Array> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new CloudError(413, "INVALID_OPERATION", `cuerpo demasiado grande (máx. ${Math.round(maxBytes / (1024 * 1024))} MB)`);
    }
    chunks.push(buf);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const bytes = await readBodyBytes(req, MAX_JSON_BYTES);
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(bytes).toString("utf8"));
  } catch {
    throw new CloudError(400, "INVALID_OPERATION", "JSON inválido");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new CloudError(400, "INVALID_OPERATION", "se esperaba un objeto JSON");
  }
  return parsed as Record<string, unknown>;
}

function decodeSegments(rawPath: string): string {
  const parts = rawPath.split("/");
  const decoded: string[] = [];
  for (const part of parts) {
    let seg: string;
    try {
      seg = decodeURIComponent(part);
    } catch {
      throw new CloudError(400, "INVALID_PATH", `ruta mal codificada: ${rawPath}`);
    }
    // Encoded slashes (`%2f`) inside a single URL segment are rejected.
    if (seg.includes("/")) throw new CloudError(400, "INVALID_PATH", `segmento inválido: ${rawPath}`);
    decoded.push(seg);
  }
  return decoded.join("/");
}

function parseKind(raw: string | null | undefined): CloudItemKind {
  if (raw === "project" || raw === "template") return raw;
  throw new CloudError(400, "INVALID_OPERATION", `kind inválido: ${String(raw)} (esperado: project o template)`);
}

function headerStr(req: IncomingMessage, name: string): string | undefined {
  const v = req.headers[name];
  return typeof v === "string" ? v : undefined;
}

/**
 * Handles `/api/cloud/*`:
 * - `GET  /api/cloud/health`
 * - `GET  /api/cloud/items?kind=project|template`
 * - `GET  /api/cloud/items/:kind/<id>` (+ `If-None-Match` → 304)
 * - `GET  /api/cloud/items/:kind/<id>/preview` (+ `If-None-Match` → 304)
 * - `PUT  /api/cloud/items/:kind/<id>` (+ `If-Match` / `If-None-Match: *` → 409 `CLOUD_CONFLICT`)
 * - `POST /api/cloud/items/:kind/<id>/rename` (`{ to }`)
 * - `DELETE /api/cloud/items/:kind/<id>` (+ `If-Match` → 409 `CLOUD_CONFLICT`)
 * - `GET  /api/cloud/fonts`
 * - `GET  /api/cloud/fonts/:name` (+ `If-None-Match` → 304)
 * - `PUT  /api/cloud/fonts/:name`
 * - `DELETE /api/cloud/fonts/:name`
 */
export async function handleCloudApi(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  storage: CloudStorage,
  opts: CloudApiOptions,
): Promise<void> {
  const method = req.method ?? "GET";
  const pathname = url.pathname;
  const serverName = opts.serverName ?? hostname();
  const trustedTailscale = isTrustedTailscaleUser(req, opts.tailscaleUser, Boolean(opts.isLoopbackRemote));

  // Unauthenticated discovery & pairing endpoints (only reachable on allowed hosts; leak no files or tokens).
  if (pathname === "/api/cloud/info") {
    if (method !== "GET") {
      res.writeHead(405, { allow: "GET" });
      res.end();
      return;
    }
    sendJson(res, 200, {
      ok: true,
      name: serverName,
      version: opts.version,
      tailscaleAuth: Boolean(opts.tailscaleUser),
      pairingActive: opts.pairing?.isActive() ?? false,
    });
    return;
  }

  if (pathname === "/api/cloud/pair/claim") {
    if (method !== "POST") {
      res.writeHead(405, { allow: "POST" });
      res.end();
      return;
    }
    try {
      const body = await readJsonBody(req).catch(() => ({} as Record<string, unknown>));
      const code = typeof body.code === "string" ? body.code : undefined;
      const authorized = trustedTailscale || (opts.pairing?.claim(code) ?? false);
      if (!authorized) {
        sendJson(res, 401, {
          code: "INVALID_PAIR_CODE",
          detail: "código inválido o vencido; generá uno nuevo en tu PC Linux",
        });
        return;
      }
      sendJson(res, 200, {
        ok: true,
        name: serverName,
        version: opts.version,
        token: opts.token ?? "",
      });
    } catch (e) {
      if (e instanceof CloudError) {
        sendJson(res, e.status, { code: e.code, ...(e.detail !== undefined ? { detail: e.detail } : {}) });
        return;
      }
      sendJson(res, 500, { code: "INTERNAL_ERROR", detail: e instanceof Error ? e.message : String(e) });
    }
    return;
  }

  if (!trustedTailscale && !isAuthorizedBearer(req, opts.token)) {
    sendJson(
      res,
      401,
      { code: "UNAUTHORIZED", detail: "token de nube faltante o inválido" },
      { "www-authenticate": 'Bearer realm="vector-cloud"' },
    );
    return;
  }

  try {
    if (pathname === "/api/cloud/pair/start") {
      if (method !== "POST") {
        res.writeHead(405, { allow: "POST" });
        res.end();
        return;
      }
      if (!opts.isLoopbackRemote) {
        sendJson(res, 403, { code: "FORBIDDEN", detail: "solo disponible desde este equipo" });
        return;
      }
      if (!opts.pairing) {
        sendJson(res, 404, { code: "NOT_FOUND", detail: "vinculación no disponible" });
        return;
      }
      sendJson(res, 200, opts.pairing.start());
      return;
    }

    if (pathname === "/api/cloud/mcp") {
      if (!opts.mcpHandler) {
        sendJson(res, 404, { code: "NOT_FOUND", detail: "MCP remoto no habilitado" });
        return;
      }
      await opts.mcpHandler(req, res);
      return;
    }

    if (pathname === "/api/cloud/health") {
      if (method !== "GET") {
        res.writeHead(405, { allow: "GET" });
        res.end();
        return;
      }
      sendJson(res, 200, { ok: true, name: "vector-cloud", version: opts.version });
      return;
    }

    if (pathname === "/api/cloud/items") {
      if (method !== "GET") {
        res.writeHead(405, { allow: "GET" });
        res.end();
        return;
      }
      const kind = parseKind(url.searchParams.get("kind"));
      const items = await storage.listItems(kind);
      sendJson(res, 200, { kind, items });
      return;
    }

    if (pathname.startsWith("/api/cloud/items/")) {
      const rest = pathname.slice("/api/cloud/items/".length);
      const slash = rest.indexOf("/");
      if (slash <= 0) throw new CloudError(404, "NOT_FOUND", pathname);
      const kind = parseKind(rest.slice(0, slash));
      const tail = rest.slice(slash + 1);
      if (tail === "") throw new CloudError(404, "NOT_FOUND", pathname);

      if (tail.endsWith("/preview")) {
        if (method !== "GET") {
          res.writeHead(405, { allow: "GET" });
          res.end();
          return;
        }
        const id = decodeSegments(tail.slice(0, -"/preview".length));
        const { png, hash } = await storage.getItemPreview(kind, id);
        if (normalizeEtag(headerStr(req, "if-none-match")) === hash) return sendNotModified(res, hash);
        return sendBytes(res, "image/png", png, hash);
      }

      if (tail.endsWith("/rename")) {
        if (method !== "POST") {
          res.writeHead(405, { allow: "POST" });
          res.end();
          return;
        }
        const id = decodeSegments(tail.slice(0, -"/rename".length));
        const body = await readJsonBody(req);
        if (typeof body.to !== "string" || body.to.trim() === "") {
          throw new CloudError(400, "INVALID_OPERATION", "falta to");
        }
        const item = await storage.renameItem(kind, id, body.to);
        return sendJson(res, 200, item);
      }

      const id = decodeSegments(tail);
      if (method === "GET") {
        const { bytes, hash } = await storage.getItem(kind, id);
        if (normalizeEtag(headerStr(req, "if-none-match")) === hash) return sendNotModified(res, hash);
        return sendBytes(res, "application/octet-stream", bytes, hash);
      }
      if (method === "PUT") {
        const bytes = await readBodyBytes(req, MAX_CLOUD_FILE_BYTES);
        const ifMatch = headerStr(req, "if-match");
        const ifNoneMatch = headerStr(req, "if-none-match");
        const meta = await storage.putItem(kind, id, bytes, {
          ...(ifMatch !== undefined ? { ifMatch } : {}),
          ...(ifNoneMatch !== undefined ? { ifNoneMatch } : {}),
        });
        return sendJson(res, 200, meta, { etag: `"${meta.hash}"` });
      }
      if (method === "DELETE") {
        const ifMatch = headerStr(req, "if-match");
        await storage.deleteItem(kind, id, { ...(ifMatch !== undefined ? { ifMatch } : {}) });
        return sendJson(res, 200, { ok: true, id });
      }
      res.writeHead(405, { allow: "GET, PUT, DELETE" });
      res.end();
      return;
    }

    if (pathname === "/api/cloud/fonts") {
      if (method !== "GET") {
        res.writeHead(405, { allow: "GET" });
        res.end();
        return;
      }
      const fonts = await storage.listFonts();
      sendJson(res, 200, { fonts });
      return;
    }

    if (pathname.startsWith("/api/cloud/fonts/")) {
      const rawName = pathname.slice("/api/cloud/fonts/".length);
      if (rawName === "" || rawName.includes("/")) throw new CloudError(400, "INVALID_PATH", rawName);
      const name = decodeSegments(rawName);
      if (method === "GET") {
        const { bytes, hash, mime } = await storage.getFont(name);
        if (normalizeEtag(headerStr(req, "if-none-match")) === hash) return sendNotModified(res, hash);
        return sendBytes(res, mime, bytes, hash);
      }
      if (method === "PUT") {
        const bytes = await readBodyBytes(req, MAX_CLOUD_FONT_BYTES);
        const meta = await storage.putFont(name, bytes);
        return sendJson(res, 200, meta, { etag: `"${meta.hash}"` });
      }
      if (method === "DELETE") {
        await storage.deleteFont(name);
        return sendJson(res, 200, { ok: true, name });
      }
      res.writeHead(405, { allow: "GET, PUT, DELETE" });
      res.end();
      return;
    }

    if (pathname === "/api/cloud/presets/effects") {
      if (method === "GET") {
        const { library, hash } = await storage.getEffectPresets();
        if (normalizeEtag(headerStr(req, "if-none-match")) === hash) return sendNotModified(res, hash);
        return sendJson(res, 200, library, { etag: `"${hash}"` });
      }
      if (method === "PUT") {
        const body = await readJsonBody(req);
        const { library, hash } = await storage.putEffectPresets(body);
        return sendJson(res, 200, library, { etag: `"${hash}"` });
      }
      res.writeHead(405, { allow: "GET, PUT" });
      res.end();
      return;
    }

    sendJson(res, 404, { code: "NOT_FOUND", detail: pathname });
  } catch (e) {
    if (e instanceof CloudError) {
      sendJson(res, e.status, {
        code: e.code,
        ...(e.detail !== undefined ? { detail: e.detail } : {}),
        ...(e.extra ?? {}),
      });
      return;
    }
    const detail = e instanceof Error ? e.message : String(e);
    sendJson(res, 500, { code: "INTERNAL_ERROR", detail });
  }
}
