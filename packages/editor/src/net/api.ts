/** The server's HTTP API (`/api/…`, same origin). The editor never touches the disk itself. */

/** The kinds of file a folder listing can include (folders always are). */
export type FileKind = "vct" | "image" | "pdf" | "svg";

export type DirEntry = {
  name: string;
  kind: "dir" | FileKind;
  mtimeMs: number;
  size: number;
  openedBy?: "mcp" | "editor";
};

export type DirListing = { dir: string; parent: string | null; entries: DirEntry[] };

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

async function post(path: string, body: unknown): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch (e) {
    throw new ApiError("NETWORK", e instanceof Error ? e.message : String(e));
  }
  if (res.ok) return res;
  throw await parseError(res);
}

/** Folders and the files of `kinds` (default `.vct`) of `dir` (absolute); without it, the home folder. */
export async function listDir(dir?: string, kinds?: readonly FileKind[]): Promise<DirListing> {
  return (await (await get("/api/fs/list", { dir, kinds: kinds?.join(",") })).json()) as DirListing;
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

/** Live status of the local Vector server (`/api/server/info`). */
export type ServerInfo = {
  version: string;
  port: number;
  pid: number;
  hubFile: string | null;
  openDocuments: { path: string; dirty: boolean; openedBy?: "mcp" | "editor" }[];
  mcpClients: number;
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

/** What the file dialogs ask the server (tests pass a fake). */
export type FileApi = {
  listDir: typeof listDir;
  health: typeof health;
  pdfInfo: typeof pdfInfo;
  pdfInfoBytes?: typeof pdfInfoBytes;
  serverInfo?: typeof serverInfo;
};
export const serverApi: FileApi = { listDir, health, pdfInfo, pdfInfoBytes, serverInfo };
