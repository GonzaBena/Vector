import { afterEach, describe, expect, it } from "vitest";
import { request as httpRequest } from "node:http";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createDocument, writeVct } from "@vector/core";
import { PDFDocument, rgb } from "pdf-lib";
import { canonicalPath } from "../src/paths";
import { SystemFonts } from "../src/fonts/system";
import { Workspace } from "../src/workspace";
import { startServer } from "../src/hub";
import { defaultEditorDir } from "../src/cli";

const fontFx = (n: string) => fileURLToPath(new URL(`../../core/test/fixtures/fonts/${n}`, import.meta.url));
const imgFx = (n: string) => fileURLToPath(new URL(`../../core/test/fixtures/images/${n}`, import.meta.url));
const fonts = new SystemFonts([
  { family: "Noto Sans", weight: 400, style: "normal", path: fontFx("NotoSans-Regular.ttf") },
]);

const createOp = (path: string) =>
  ({ op: "create", path, name: "Caja", width: 300, height: 200, colorMode: "cmyk" }) as const;

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

async function tmp(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "vector-api-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return canonicalPath(dir);
}

async function serve() {
  const workspace = new Workspace({ systemFonts: fonts, log: () => {} });
  const server = await startServer({ port: 0, workspace });
  cleanups.push(() => server.close());
  return { server, workspace };
}

type Reply = { status: number; type: string | undefined; body: Buffer; json: () => any };

/** A GET with full control over the headers (fetch cannot set Host). */
function get(port: number, path: string, headers: Record<string, string> = {}): Promise<Reply> {
  return new Promise((res, rej) => {
    const req = httpRequest({ host: "127.0.0.1", port, path, method: "GET", headers }, (r) => {
      const chunks: Buffer[] = [];
      r.on("data", (c: Buffer) => chunks.push(c));
      r.on("end", () => {
        const body = Buffer.concat(chunks);
        res({ status: r.statusCode ?? 0, type: r.headers["content-type"], body, json: () => JSON.parse(String(body)) });
      });
    });
    req.on("error", rej);
    req.end();
  });
}

const q = (params: Record<string, string | number>) =>
  new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString();

describe("/api/fs/list", () => {
  it("lists folders first, then .vct files (any case), alphabetically, without hidden files; marks who opened a document", async () => {
    const { server, workspace } = await serve();
    const dir = await tmp();
    await workspace.handle(createOp(join(dir, "a.vct")), { source: "mcp" });
    await writeFile(join(dir, "B.VCT"), "x");
    await writeFile(join(dir, "notas.txt"), "x");
    await writeFile(join(dir, ".oculta.vct"), "x");
    await mkdir(join(dir, "sub"));
    await mkdir(join(dir, ".git"));

    const r = await get(server.port, `/api/fs/list?${q({ dir })}`);
    expect(r.status).toBe(200);
    expect(r.type).toContain("application/json");
    const body = r.json();
    expect(body.dir).toBe(dir);
    expect(body.parent).toBe(join(dir, ".."));
    expect(body.entries.map((e: { name: string }) => e.name)).toEqual(["sub", "a.vct", "B.VCT"]);
    const [sub, a, b] = body.entries;
    expect(sub).toMatchObject({ kind: "dir" });
    expect(sub.openedBy).toBeUndefined();
    expect(a).toMatchObject({ kind: "vct", openedBy: "mcp" });
    expect(a.size).toBeGreaterThan(0);
    expect(typeof a.mtimeMs).toBe("number");
    expect(b).toMatchObject({ kind: "vct", size: 1 });
    expect(b.openedBy).toBeUndefined();
  });

  it("marks a document the editor opened", async () => {
    const { server, workspace } = await serve();
    const dir = await tmp();
    await workspace.handle(createOp(join(dir, "c.vct")), { source: "editor" });
    const body = (await get(server.port, `/api/fs/list?${q({ dir })}`)).json();
    expect(body.entries).toEqual([expect.objectContaining({ name: "c.vct", openedBy: "editor" })]);
  });

  it("without dir lists the home folder; the root has no parent", async () => {
    const { server } = await serve();
    const home = (await get(server.port, "/api/fs/list")).json();
    expect(home.dir).toBe(await canonicalPath(homedir()));
    const root = (await get(server.port, `/api/fs/list?${q({ dir: "/" })}`)).json();
    expect(root.dir).toBe("/");
    expect(root.parent).toBeNull();
  });

  it("answers 400 FILE_NOT_FOUND for a folder it cannot read, 400 INVALID_PATH for a relative one", async () => {
    const { server } = await serve();
    const dir = await tmp();
    const missing = await get(server.port, `/api/fs/list?${q({ dir: join(dir, "nope") })}`);
    expect(missing.status).toBe(400);
    expect(missing.json()).toMatchObject({ code: "FILE_NOT_FOUND" });
    expect(missing.json().detail).toContain("nope");
    const rel = await get(server.port, `/api/fs/list?${q({ dir: "relativa" })}`);
    expect(rel.status).toBe(400);
    expect(rel.json()).toMatchObject({ code: "INVALID_PATH" });
  });
});

describe("/api/doc/asset", () => {
  it("returns the bytes of an imported image with its mime; 404 NOT_OPEN once the document is closed", async () => {
    const { server, workspace } = await serve();
    const dir = await tmp();
    const path = join(dir, "doc.vct");
    await workspace.handle(createOp(path), { source: "mcp" });
    const imp = await workspace.handle({ op: "importImage", path, imagePath: imgFx("red-4x2.png") });
    const id = imp.summary.assets.find((a) => a.kind === "image")!.id;

    const r = await get(server.port, `/api/doc/asset?${q({ path, id })}`);
    expect(r.status).toBe(200);
    expect(r.type).toBe("image/png");
    expect(r.body.equals(await readFile(imgFx("red-4x2.png")))).toBe(true);

    const unknown = await get(server.port, `/api/doc/asset?${q({ path, id: "nope" })}`);
    expect(unknown.status).toBe(404);

    await workspace.handle({ op: "close", path, discard: true });
    const closed = await get(server.port, `/api/doc/asset?${q({ path, id })}`);
    expect(closed.status).toBe(404);
    expect(closed.json()).toMatchObject({ code: "NOT_OPEN" });
  });

  it("refuses a foreign Host (403) and a foreign Origin (403)", async () => {
    const { server } = await serve();
    const url = `/api/doc/asset?${q({ path: "/x/doc.vct", id: "a" })}`;
    expect((await get(server.port, url, { Host: "evil.com" })).status).toBe(403);
    expect((await get(server.port, `/api/fs/list`, { Host: "evil.com" })).status).toBe(403);
    expect((await get(server.port, `/api/fs/list`, { Origin: "https://evil.com" })).status).toBe(403);
    expect((await get(server.port, `/api/fs/list`, { Origin: `http://localhost:${server.port}` })).status).toBe(200);
  });

  it("answers 404 for an unknown /api route", async () => {
    const { server } = await serve();
    expect((await get(server.port, "/api/nope")).status).toBe(404);
  });
});

describe("/api/doc/reference", () => {
  it("rasterizes a page of an imported PDF to PNG and validates dpi", async () => {
    const { server, workspace } = await serve();
    const dir = await tmp();
    const pdf = await PDFDocument.create();
    pdf.addPage([200, 100]).drawRectangle({ x: 0, y: 0, width: 100, height: 100, color: rgb(0, 0, 0) });
    const pdfPath = join(dir, "plantilla.pdf");
    await writeFile(pdfPath, await pdf.save());
    const path = join(dir, "doc.vct");
    await workspace.handle(createOp(path));
    const imp = await workspace.handle({ op: "importPdf", path, pdfPath });
    const asset = imp.summary.assets.find((a) => a.kind === "pdf")!.id;

    const r = await get(server.port, `/api/doc/reference?${q({ path, asset, page: 1, dpi: 72 })}`);
    expect(r.status).toBe(200);
    expect(r.type).toBe("image/png");
    expect(r.body.subarray(1, 4).toString()).toBe("PNG");
    expect(r.body.readUInt32BE(16)).toBe(200); // IHDR width at 72 dpi = points

    const def = await get(server.port, `/api/doc/reference?${q({ path, asset, page: 1 })}`);
    expect(def.body.readUInt32BE(16)).toBe(Math.round((200 * 150) / 72));

    for (const dpi of [35, 301, "abc"]) {
      const bad = await get(server.port, `/api/doc/reference?${q({ path, asset, page: 1, dpi })}`);
      expect(bad.status).toBe(400);
      expect(bad.json()).toMatchObject({ code: "INVALID_DPI" });
    }
    const page = await get(server.port, `/api/doc/reference?${q({ path, asset, page: 2 })}`);
    expect(page.status).toBe(400);
    expect(page.json()).toMatchObject({ code: "PAGE_OUT_OF_RANGE" });
  });
});

describe("defaultEditorDir", () => {
  it("is the folder when it has an index.html, else undefined", async () => {
    const dir = await tmp();
    expect(defaultEditorDir(dir)).toBeUndefined();
    await writeFile(join(dir, "index.html"), "<!DOCTYPE html>");
    expect(defaultEditorDir(dir)).toBe(dir);
  });

  it("defaults to packages/editor/dist", () => {
    const expected = fileURLToPath(new URL("../../editor/dist", import.meta.url));
    const found = defaultEditorDir();
    if (found !== undefined) expect(found).toBe(expected);
    expect(defaultEditorDir(expected)).toBe(found);
  });
});

describe("fonts, listings and pdf info", () => {
  it("/api/fonts groups faces by family; /api/fonts/file serves bytes or 404", async () => {
    const two = new SystemFonts([
      { family: "Noto Sans", weight: 700, style: "normal", path: fontFx("NotoSans-Bold.ttf") },
      { family: "Noto Sans", weight: 400, style: "normal", path: fontFx("NotoSans-Regular.ttf") },
    ]);
    const workspace = new Workspace({ systemFonts: two, log: () => {} });
    const server = await startServer({ port: 0, workspace });
    cleanups.push(() => server.close());
    const r = await get(server.port, "/api/fonts");
    expect(r.json()).toEqual({
      families: [
        {
          family: "Noto Sans",
          faces: [
            { weight: 400, style: "normal" },
            { weight: 700, style: "normal" },
          ],
        },
      ],
    });
    const f = await get(server.port, `/api/fonts/file?${q({ family: "Noto Sans", weight: 700, style: "normal" })}`);
    expect(f.status).toBe(200);
    expect(f.type).toBe("font/ttf");
    expect(f.body.equals(await readFile(fontFx("NotoSans-Bold.ttf")))).toBe(true);
    const miss = await get(server.port, `/api/fonts/file?${q({ family: "Nope", weight: 400, style: "normal" })}`);
    expect(miss.status).toBe(404);
    expect(miss.json().code).toBe("FONT_NOT_FOUND");
  });

  it("/api/fs/list?kinds= filters by kind", async () => {
    const { server } = await serve();
    const dir = await tmp();
    for (const n of ["a.PNG", "b.jpg", "c.pdf", "d.vct", "e.txt", "f.svg"]) await writeFile(join(dir, n), "x");
    const r = await get(server.port, `/api/fs/list?${q({ dir, kinds: "image,pdf" })}`);
    expect(r.json().entries.map((e: { name: string; kind: string }) => [e.name, e.kind])).toEqual([
      ["a.PNG", "image"],
      ["b.jpg", "image"],
      ["c.pdf", "pdf"],
    ]);
    const svg = await get(server.port, `/api/fs/list?${q({ dir, kinds: "svg" })}`);
    expect(svg.json().entries.map((e: { name: string }) => e.name)).toEqual(["f.svg"]);
    const def = await get(server.port, `/api/fs/list?${q({ dir })}`);
    expect(def.json().entries.map((e: { name: string }) => e.name)).toEqual(["d.vct"]);
  });

  it("/api/pdf/info gives page sizes in mm; bad files fail", async () => {
    const { server } = await serve();
    const dir = await tmp();
    const pdf = await PDFDocument.create();
    pdf.addPage([595.28, 841.89]);
    pdf.addPage([200, 100]);
    await writeFile(join(dir, "p.pdf"), await pdf.save());
    await writeFile(join(dir, "bad.pdf"), "nope");
    const r = await get(server.port, `/api/pdf/info?${q({ path: join(dir, "p.pdf") })}`);
    expect(r.status).toBe(200);
    const body = r.json();
    expect(body.pageCount).toBe(2);
    expect(body.pages[0].width).toBeCloseTo(210, 1);
    expect(body.pages[0].height).toBeCloseTo(297, 1);
    const bad = await get(server.port, `/api/pdf/info?${q({ path: join(dir, "bad.pdf") })}`);
    expect([bad.status, bad.json().code]).toEqual([400, "INVALID_PDF"]);
    const gone = await get(server.port, `/api/pdf/info?${q({ path: join(dir, "zz.pdf") })}`);
    expect([gone.status, gone.json().code]).toEqual([400, "FILE_NOT_FOUND"]);
  });

  it("GET /api/server/info, POST /api/fonts/upload and POST /api/pdf/info", async () => {
    const dir = await tmp();
    const userFonts = join(dir, "user-fonts");
    const fonts = new SystemFonts([], userFonts);
    const workspace = new Workspace({ systemFonts: fonts, log: () => {} });
    const server = await startServer({ port: 0, workspace });
    cleanups.push(() => server.close());

    const post = async (urlPath: string, body: unknown) => {
      const res = await fetch(`http://127.0.0.1:${server.port}${urlPath}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      return { status: res.status, json: (await res.json()) as any };
    };

    const info = await get(server.port, "/api/server/info");
    expect(info.status).toBe(200);
    expect(info.json()).toMatchObject({
      port: server.port,
      pid: process.pid,
      openDocuments: [],
      mcpClients: 0,
      editorClients: 0,
    });

    const ttf = await readFile(fontFx("NotoSans-Regular.ttf"));
    const up = await post("/api/fonts/upload", { name: "NotoSans-Regular.ttf", data: ttf.toString("base64") });
    expect(up.status).toBe(200);
    expect(up.json).toMatchObject({ family: "Noto Sans", weight: 400, style: "normal" });
    const listed = await get(server.port, "/api/fonts");
    expect(listed.json().families.map((f: { family: string }) => f.family)).toContain("Noto Sans");
    const served = await get(server.port, `/api/fonts/file?${q({ family: "Noto Sans", weight: 400, style: "normal" })}`);
    expect(served.status).toBe(200);
    expect(served.body.equals(ttf)).toBe(true);

    const badFont = await post("/api/fonts/upload", { name: "bad.ttf", data: Buffer.from("nope").toString("base64") });
    expect(badFont.status).toBe(400);

    const pdf = await PDFDocument.create();
    pdf.addPage([283.465, 141.732]);
    const pdfRes = await post("/api/pdf/info", { data: Buffer.from(await pdf.save()).toString("base64") });
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.json.pageCount).toBe(1);
    expect(pdfRes.json.pages[0].width).toBeCloseTo(100, 1);
  });

  it("/api/fs/list returns .vctt templates with kind 'vctt', filters by kinds=vctt, and marks openedBy", async () => {
    const { server, workspace } = await serve();
    const dir = await tmp();
    await workspace.handle(createOp(join(dir, "base.vctt")), { source: "editor" });
    await writeFile(join(dir, "caja.vct"), "x");

    const def = (await get(server.port, `/api/fs/list?${q({ dir })}`)).json();
    expect(def.entries).toEqual([
      expect.objectContaining({ name: "base.vctt", kind: "vctt", openedBy: "editor" }),
      expect.objectContaining({ name: "caja.vct", kind: "vct" }),
    ]);

    const onlyTpl = (await get(server.port, `/api/fs/list?${q({ dir, kinds: "vctt" })}`)).json();
    expect(onlyTpl.entries.map((e: { name: string }) => e.name)).toEqual(["base.vctt"]);
  });

  it("/api/fs/preview and /api/fs/meta serve embedded or rendered PNG thumbnails and document metadata", async () => {
    const { server, workspace } = await serve();
    const dir = await tmp();

    // 1. Document saved by Workspace (has embedded preview.png)
    const withPrev = join(dir, "con-preview.vct");
    await workspace.handle(createOp(withPrev), { source: "editor" });

    // 2. Document written without embedded preview.png -> server renders on demand
    const noPrev = join(dir, "sin-preview.vct");
    const doc = createDocument({ name: "Sin Preview", width: 100, height: 50, colorMode: "rgb" });
    await writeFile(noPrev, writeVct({ document: doc, assets: new Map() }));

    const missing = join(dir, "no-existe.vct");

    // Batch metadata
    const metaRes = await fetch(`${server.url}/api/fs/meta`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ paths: [withPrev, noPrev, missing] }),
    });
    expect(metaRes.status).toBe(200);
    const metaBody = (await metaRes.json()) as {
      items: Record<string, { exists: boolean; widthMm?: number; heightMm?: number; colorMode?: string; hasPreview?: boolean; mtimeMs?: number }>;
    };
    expect(metaBody.items[withPrev]).toMatchObject({
      exists: true,
      widthMm: 300,
      heightMm: 200,
      colorMode: "cmyk",
      hasPreview: true,
    });
    expect(metaBody.items[noPrev]).toMatchObject({
      exists: true,
      widthMm: 100,
      heightMm: 50,
      colorMode: "rgb",
      hasPreview: true,
    });
    expect(metaBody.items[missing]).toEqual({ path: missing, exists: false });

    // Embedded preview + ETag/304
    const p1 = await fetch(`${server.url}/api/fs/preview?${q({ path: withPrev })}`);
    expect(p1.status).toBe(200);
    expect(p1.headers.get("content-type")).toBe("image/png");
    const b1 = Buffer.from(await p1.arrayBuffer());
    expect(b1.subarray(1, 4).toString()).toBe("PNG");
    const etag = p1.headers.get("etag")!;
    expect(etag).toBeTruthy();
    const p1NotMod = await fetch(`${server.url}/api/fs/preview?${q({ path: withPrev })}`, {
      headers: { "If-None-Match": etag },
    });
    expect(p1NotMod.status).toBe(304);

    // On-demand rendered preview for a .vct without embedded preview.png
    const p2 = await fetch(`${server.url}/api/fs/preview?${q({ path: noPrev })}`);
    expect(p2.status).toBe(200);
    expect(p2.headers.get("content-type")).toBe("image/png");
    const b2 = Buffer.from(await p2.arrayBuffer());
    expect(b2.subarray(1, 4).toString()).toBe("PNG");
    expect(b2.readUInt32BE(16)).toBe(256); // 100x50 -> 256x128
    expect(b2.readUInt32BE(20)).toBe(128);

    // Missing file -> 404; invalid extension -> 400
    expect((await get(server.port, `/api/fs/preview?${q({ path: missing })}`)).status).toBe(404);
    expect((await get(server.port, `/api/fs/preview?${q({ path: join(dir, "notas.txt") })}`)).status).toBe(400);
  });

  it("reports mcpActive and mcpClient in /api/server/info and /api/fs/list when an AI uses MCP", async () => {
    const { server, workspace } = await serve();
    const dir = await tmp();
    const docPath = join(dir, "ai-doc.vct");
    await workspace.handle(createOp(docPath), { source: "mcp", clientName: "Antigravity" });

    const info = (await get(server.port, "/api/server/info")).json();
    expect(info.openDocuments).toEqual([
      expect.objectContaining({
        path: docPath,
        openedBy: "mcp",
        mcpActive: true,
        mcpClient: "Antigravity",
      }),
    ]);

    const listing = (await get(server.port, `/api/fs/list?${q({ dir })}`)).json();
    expect(listing.entries).toEqual([
      expect.objectContaining({
        name: "ai-doc.vct",
        openedBy: "mcp",
        mcpActive: true,
        mcpClient: "Antigravity",
      }),
    ]);
  });

  it("supports /api/server/info and /api/doc/asset for in-RAM untitled sessions", async () => {
    const { server, workspace } = await serve();
    const dir = await tmp();
    const imgPath = join(dir, "pixel.png");
    await writeFile(
      imgPath,
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        "base64",
      ),
    );
    const key = "untitled:ram_1";
    await workspace.handle(
      { op: "create", path: key, name: "Sin título 1", width: 200, height: 150, colorMode: "rgb" },
      { source: "editor" },
    );
    const imp = await workspace.handle({ op: "importImage", path: key, imagePath: imgPath });
    expect(imp.assetId).toBeDefined();

    const info = (await get(server.port, "/api/server/info")).json();
    expect(info.openDocuments).toEqual([
      expect.objectContaining({
        path: key,
        name: "Sin título 1",
        dirty: true,
        unsaved: true,
        openedBy: "editor",
      }),
    ]);

    const asset = await get(server.port, `/api/doc/asset?${q({ path: key, id: imp.assetId! })}`);
    expect(asset.status).toBe(200);
    expect(asset.type).toBe("image/png");
  });
});
