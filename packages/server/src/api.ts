import type { ServerResponse } from "node:http";
import { readdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { canonicalPath } from "./paths";
import { rasterizePdfPage } from "./pdf/pdf";
import { toVectorError } from "./protocol";
import type { OperationSource, Workspace } from "./workspace";

/**
 * The editor's HTTP API (`GET` only; the hub checks `Host` and `Origin` before calling it). Errors
 * are `{code, detail?}` JSON with status 400 (bad request, unreadable folder, bad PDF page/dpi) or
 * 404 (unknown route, document not open, unknown asset).
 *
 * - `/api/fs/list?dir=<abs>` → `{dir, parent, entries}`: folders and `.vct` files (any case), no
 *   hidden entries, folders first, then alphabetical. Without `dir`, the home folder.
 * - `/api/doc/asset?path=<vct>&id=<asset>` → the asset's bytes with its mime.
 * - `/api/doc/reference?path=<vct>&asset=<id>&page=<n>&dpi=<n>` → the PDF page as PNG (dpi 36–300,
 *   default 150; page default 1).
 */

export type DirEntry = { name: string; kind: "dir" | "vct"; mtimeMs: number; size: number; openedBy?: OperationSource };
export type DirListing = { dir: string; parent: string | null; entries: DirEntry[] };

const DEFAULT_DPI = 150;
const MIN_DPI = 36;
const MAX_DPI = 300;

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

function sendBytes(res: ServerResponse, type: string, bytes: Uint8Array): void {
  res.writeHead(200, { "content-type": type, "content-length": bytes.byteLength, "cache-control": "no-store" });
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
  if (!/\.vct$/i.test(path)) throw new ApiError(400, "INVALID_PATH", `no es un .vct: ${path}`);
  return canonicalPath(path);
}

function stringParam(params: URLSearchParams, name: string): string {
  const v = params.get(name);
  if (v === null || v === "") throw new ApiError(400, "INVALID_OPERATION", `falta ${name}`);
  return v;
}

export async function listDir(workspace: Workspace, requested: string): Promise<DirListing> {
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
        const kind = st.isDirectory() ? "dir" : st.isFile() && /\.vct$/i.test(name) ? "vct" : undefined;
        if (kind === undefined) return;
        const entry: DirEntry = { name, kind, mtimeMs: st.mtimeMs, size: st.size };
        if (kind === "vct") {
          const key = await canonicalPath(full);
          const by = workspace.isOpen(key) ? workspace.openedBy(key) : undefined;
          if (by !== undefined) entry.openedBy = by;
        }
        entries.push(entry);
      }),
  );
  entries.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name, "es") : a.kind === "dir" ? -1 : 1));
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

/** Answers a `GET /api/…` request. Never throws. */
export async function handleApi(res: ServerResponse, url: URL, workspace: Workspace): Promise<void> {
  const params = url.searchParams;
  try {
    switch (url.pathname) {
      case "/api/fs/list": {
        const dir = params.has("dir") ? absoluteParam(params, "dir") : homedir();
        return sendJson(res, 200, await listDir(workspace, dir));
      }
      case "/api/doc/asset": {
        const path = await vctParam(params);
        const { bytes, mime } = await openAsset(workspace, path, stringParam(params, "id"));
        return sendBytes(res, mime, bytes);
      }
      case "/api/doc/reference": {
        const path = await vctParam(params);
        const asset = stringParam(params, "asset");
        const page = pageParam(params);
        const dpi = dpiParam(params);
        const { bytes } = await openAsset(workspace, path, asset);
        const canvas = (await rasterizePdfPage(bytes, page, dpi)) as { encode(format: "png"): Promise<Uint8Array> };
        return sendBytes(res, "image/png", await canvas.encode("png"));
      }
      default:
        throw new ApiError(404, "NOT_FOUND", url.pathname);
    }
  } catch (e) {
    if (e instanceof ApiError) {
      return sendJson(res, e.status, e.detail === undefined ? { code: e.code } : { code: e.code, detail: e.detail });
    }
    const v = toVectorError(e);
    sendJson(res, 400, v.detail === undefined ? { code: v.code } : { code: v.code, detail: v.detail });
  }
}
