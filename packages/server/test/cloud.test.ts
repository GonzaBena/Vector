import { afterEach, describe, expect, it } from "vitest";
import { request } from "node:http";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createDocument, writeVct } from "@vector/core";
import { CloudStorage } from "../src/cloud/storage";
import { SystemFonts } from "../src/fonts/system";
import { startServer, type RunningServer } from "../src/hub";
import { Workspace } from "../src/workspace";

const fontFx = (n: string) => fileURLToPath(new URL(`../../core/test/fixtures/fonts/${n}`, import.meta.url));
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64",
);

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

async function tmp(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "vector-cloud-test-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

type RawResp = { status: number; headers: Record<string, string | string[] | undefined>; body: Buffer; json(): any };

function rawReq(
  port: number,
  method: string,
  path: string,
  opts: { headers?: Record<string, string>; body?: Buffer | Uint8Array | string } = {},
): Promise<RawResp> {
  return new Promise((resolve, reject) => {
    const req = request({ hostname: "127.0.0.1", port, method, path, headers: opts.headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const body = Buffer.concat(chunks);
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body,
          json: () => JSON.parse(body.toString("utf8")),
        });
      });
    });
    req.on("error", reject);
    if (opts.body !== undefined) req.write(opts.body);
    req.end();
  });
}

function sampleVct(opts: { name?: string; width?: number; height?: number; colorMode?: "rgb" | "cmyk"; preview?: Uint8Array } = {}): Uint8Array {
  const doc = createDocument({
    name: opts.name ?? "Caja",
    width: opts.width ?? 210,
    height: opts.height ?? 297,
    colorMode: opts.colorMode ?? "cmyk",
  });
  return writeVct({
    document: doc,
    assets: new Map(),
    ...(opts.preview !== undefined ? { preview: opts.preview } : {}),
  });
}

async function serveCloud(opts: { token?: string; allowedHosts?: string[]; withCloud?: boolean } = {}): Promise<{
  server: RunningServer;
  cloudDir: string;
}> {
  const cloudDir = await tmp();
  const workspace = new Workspace({ systemFonts: new SystemFonts([]), log: () => {} });
  const storage = new CloudStorage(cloudDir);
  const server = await startServer({
    port: 0,
    workspace,
    ...(opts.allowedHosts ? { allowedHosts: opts.allowedHosts } : {}),
    ...(opts.withCloud === false ? {} : { cloud: { storage, ...(opts.token !== undefined ? { token: opts.token } : {}) } }),
  });
  cleanups.push(() => server.close());
  return { server, cloudDir };
}

describe("Vector Cloud API (/api/cloud/*)", () => {
  it("returns 404 when cloud mode is not enabled", async () => {
    const { server } = await serveCloud({ withCloud: false });
    const r = await rawReq(server.port, "GET", "/api/cloud/health");
    expect(r.status).toBe(404);
    expect(r.json().code).toBe("NOT_FOUND");
  });

  it("enforces Bearer token auth and isolates non-loopback Host headers to /health and /api/cloud/*", async () => {
    const token = "super-secret-cloud-token";
    const { server } = await serveCloud({ token, allowedHosts: ["pc-linux.ts.net"] });

    // Missing or wrong token -> 401
    expect((await rawReq(server.port, "GET", "/api/cloud/health", { headers: { Host: "pc-linux.ts.net" } })).status).toBe(401);
    expect(
      (
        await rawReq(server.port, "GET", "/api/cloud/health", {
          headers: { Host: "pc-linux.ts.net", Authorization: "Bearer wrong" },
        })
      ).status,
    ).toBe(401);

    // Valid token on allowed Tailscale Host -> 200 on cloud & health
    const ok = await rawReq(server.port, "GET", "/api/cloud/health", {
      headers: { Host: "pc-linux.ts.net", Authorization: `Bearer ${token}` },
    });
    expect(ok.status).toBe(200);
    expect(ok.json()).toMatchObject({ ok: true, name: "vector-cloud" });

    const health = await rawReq(server.port, "GET", "/health", { headers: { Host: "pc-linux.ts.net" } });
    expect(health.status).toBe(200);
    expect(health.json()).toMatchObject({ ok: true, cloud: true });

    // Allowed cloud Host MUST NOT access local filesystem, server info, or static editor -> 403
    expect(
      (
        await rawReq(server.port, "GET", "/api/fs/list", {
          headers: { Host: "pc-linux.ts.net", Authorization: `Bearer ${token}` },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await rawReq(server.port, "GET", "/api/server/info", {
          headers: { Host: "pc-linux.ts.net", Authorization: `Bearer ${token}` },
        })
      ).status,
    ).toBe(403);
    expect((await rawReq(server.port, "GET", "/", { headers: { Host: "pc-linux.ts.net" } })).status).toBe(403);

    // Unknown foreign Host -> 403 everywhere
    expect(
      (
        await rawReq(server.port, "GET", "/api/cloud/health", {
          headers: { Host: "evil.com", Authorization: `Bearer ${token}` },
        })
      ).status,
    ).toBe(403);

    // Loopback Host still accesses local /api/server/info and reports cloudEnabled: true
    const info = await rawReq(server.port, "GET", "/api/server/info");
    expect(info.status).toBe(200);
    expect(info.json()).toMatchObject({ cloudEnabled: true });
  });

  it("supports project (.vct) and template (.vctt) CRUD, subfolders, previews, ETag/304, and If-Match conflict detection", async () => {
    const token = "tok-123";
    const { server } = await serveCloud({ token });
    const auth = { Authorization: `Bearer ${token}` };

    const v1 = sampleVct({ name: "Tete 07", width: 160, height: 115, colorMode: "cmyk", preview: PNG_1X1 });
    const v2 = sampleVct({ name: "Tete 07 v2", width: 160, height: 115, colorMode: "cmyk", preview: PNG_1X1 });
    const tpl = sampleVct({ name: "Funko Base", width: 297, height: 210, colorMode: "rgb", preview: PNG_1X1 });

    // Create project in nested folder with space using If-None-Match: *
    const put1 = await rawReq(server.port, "PUT", "/api/cloud/items/project/Funko%202026/tete%2007.vct", {
      headers: { ...auth, "If-None-Match": "*" },
      body: v1,
    });
    expect(put1.status).toBe(200);
    const meta1 = put1.json();
    expect(meta1).toMatchObject({
      id: "Funko 2026/tete 07.vct",
      name: "tete 07.vct",
      folder: "Funko 2026",
      kind: "project",
      widthMm: 160,
      heightMm: 115,
      colorMode: "cmyk",
      hasPreview: true,
    });
    expect(put1.headers.etag).toBe(`"${meta1.hash}"`);

    // Second create with If-None-Match: * fails with 409 CLOUD_CONFLICT
    const dup = await rawReq(server.port, "PUT", "/api/cloud/items/project/Funko%202026/tete%2007.vct", {
      headers: { ...auth, "If-None-Match": "*" },
      body: v2,
    });
    expect(dup.status).toBe(409);
    expect(dup.json()).toMatchObject({ code: "CLOUD_CONFLICT", serverHash: meta1.hash });

    // Stale If-Match fails with 409 CLOUD_CONFLICT
    const stale = await rawReq(server.port, "PUT", "/api/cloud/items/project/Funko%202026/tete%2007.vct", {
      headers: { ...auth, "If-Match": '"deadbeef"' },
      body: v2,
    });
    expect(stale.status).toBe(409);
    expect(stale.json()).toMatchObject({ code: "CLOUD_CONFLICT", serverHash: meta1.hash });

    // Matching If-Match updates cleanly
    const put2 = await rawReq(server.port, "PUT", "/api/cloud/items/project/Funko%202026/tete%2007.vct", {
      headers: { ...auth, "If-Match": `"${meta1.hash}"` },
      body: v2,
    });
    expect(put2.status).toBe(200);
    const meta2 = put2.json();
    expect(meta2.hash).not.toBe(meta1.hash);

    // Download + 304 Not Modified
    const got = await rawReq(server.port, "GET", "/api/cloud/items/project/Funko%202026/tete%2007.vct", { headers: auth });
    expect(got.status).toBe(200);
    expect(Buffer.compare(got.body, Buffer.from(v2))).toBe(0);
    const notMod = await rawReq(server.port, "GET", "/api/cloud/items/project/Funko%202026/tete%2007.vct", {
      headers: { ...auth, "If-None-Match": `"${meta2.hash}"` },
    });
    expect(notMod.status).toBe(304);

    // Preview PNG + 304
    const prev = await rawReq(server.port, "GET", "/api/cloud/items/project/Funko%202026/tete%2007.vct/preview", {
      headers: auth,
    });
    expect(prev.status).toBe(200);
    expect(prev.headers["content-type"]).toBe("image/png");
    expect(prev.body.equals(PNG_1X1)).toBe(true);
    const prev304 = await rawReq(server.port, "GET", "/api/cloud/items/project/Funko%202026/tete%2007.vct/preview", {
      headers: { ...auth, "If-None-Match": `"${meta2.hash}"` },
    });
    expect(prev304.status).toBe(304);

    // Upload template (.vctt) and list projects vs templates separately
    const putTpl = await rawReq(server.port, "PUT", "/api/cloud/items/template/funko-estandar.vctt", {
      headers: auth,
      body: tpl,
    });
    expect(putTpl.status).toBe(200);
    expect(putTpl.json()).toMatchObject({ id: "funko-estandar.vctt", kind: "template", colorMode: "rgb", hasPreview: true });

    const projList = (await rawReq(server.port, "GET", "/api/cloud/items?kind=project", { headers: auth })).json();
    expect(projList.items.map((i: { id: string }) => i.id)).toEqual(["Funko 2026/tete 07.vct"]);
    const tplList = (await rawReq(server.port, "GET", "/api/cloud/items?kind=template", { headers: auth })).json();
    expect(tplList.items.map((i: { id: string }) => i.id)).toEqual(["funko-estandar.vctt"]);

    // Rename project and verify old path is gone
    const renamed = await rawReq(server.port, "POST", "/api/cloud/items/project/Funko%202026/tete%2007.vct/rename", {
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify({ to: "tete-final.vct" }),
    });
    expect(renamed.status).toBe(200);
    expect(renamed.json()).toMatchObject({ id: "tete-final.vct", folder: "" });
    expect((await rawReq(server.port, "GET", "/api/cloud/items/project/Funko%202026/tete%2007.vct", { headers: auth })).status).toBe(404);

    // Delete with stale If-Match -> 409, then with valid If-Match -> 200
    expect(
      (
        await rawReq(server.port, "DELETE", "/api/cloud/items/project/tete-final.vct", {
          headers: { ...auth, "If-Match": '"wrong"' },
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await rawReq(server.port, "DELETE", "/api/cloud/items/project/tete-final.vct", {
          headers: { ...auth, "If-Match": `"${meta2.hash}"` },
        })
      ).status,
    ).toBe(200);
  });

  it("blocks path traversal, symlinks outside cloudDir, wrong extensions, and corrupt .vct uploads", async () => {
    const token = "tok-sec";
    const { server, cloudDir } = await serveCloud({ token });
    const auth = { Authorization: `Bearer ${token}` };
    const valid = sampleVct();

    // Path traversal & hidden files
    expect((await rawReq(server.port, "PUT", "/api/cloud/items/project/..%2Fescape.vct", { headers: auth, body: valid })).status).toBe(400);
    expect((await rawReq(server.port, "PUT", "/api/cloud/items/project/.hidden.vct", { headers: auth, body: valid })).status).toBe(400);
    // Wrong extension per bucket
    expect((await rawReq(server.port, "PUT", "/api/cloud/items/project/base.vctt", { headers: auth, body: valid })).status).toBe(400);
    expect((await rawReq(server.port, "PUT", "/api/cloud/items/template/caja.vct", { headers: auth, body: valid })).status).toBe(400);
    // Corrupt ZIP
    expect((await rawReq(server.port, "PUT", "/api/cloud/items/project/bad.vct", { headers: auth, body: Buffer.from("not-a-zip") })).status).toBe(400);

    // Symlink pointing outside cloudDir must be rejected
    const outsideDir = await tmp();
    const secretFile = join(outsideDir, "secret.vct");
    await writeFile(secretFile, valid);
    // Trigger bucket creation first
    await rawReq(server.port, "GET", "/api/cloud/items?kind=project", { headers: auth });
    await symlink(secretFile, join(cloudDir, "projects", "link.vct"));
    expect((await rawReq(server.port, "GET", "/api/cloud/items/project/link.vct", { headers: auth })).status).toBe(403);
  });

  it("manages shared user fonts (.ttf/.otf) in /api/cloud/fonts", async () => {
    const token = "tok-fonts";
    const { server } = await serveCloud({ token });
    const auth = { Authorization: `Bearer ${token}` };
    const ttf = await readFile(fontFx("NotoSans-Regular.ttf"));

    // Corrupt font rejected
    expect((await rawReq(server.port, "PUT", "/api/cloud/fonts/bad.ttf", { headers: auth, body: Buffer.from("nope") })).status).toBe(400);
    expect((await rawReq(server.port, "PUT", "/api/cloud/fonts/bad.exe", { headers: auth, body: ttf })).status).toBe(400);

    // Valid font upload, list, download + 304, delete
    const up = await rawReq(server.port, "PUT", "/api/cloud/fonts/NotoSans-Regular.ttf", { headers: auth, body: ttf });
    expect(up.status).toBe(200);
    const meta = up.json();
    expect(meta).toMatchObject({ name: "NotoSans-Regular.ttf", family: "Noto Sans", weight: 400, style: "normal" });

    const list = (await rawReq(server.port, "GET", "/api/cloud/fonts", { headers: auth })).json();
    expect(list.fonts).toHaveLength(1);
    expect(list.fonts[0]).toMatchObject({ name: "NotoSans-Regular.ttf", hash: meta.hash });

    const dl = await rawReq(server.port, "GET", "/api/cloud/fonts/NotoSans-Regular.ttf", { headers: auth });
    expect(dl.status).toBe(200);
    expect(dl.headers["content-type"]).toBe("font/ttf");
    expect(dl.body.equals(ttf)).toBe(true);

    const dl304 = await rawReq(server.port, "GET", "/api/cloud/fonts/NotoSans-Regular.ttf", {
      headers: { ...auth, "If-None-Match": `"${meta.hash}"` },
    });
    expect(dl304.status).toBe(304);

    expect((await rawReq(server.port, "DELETE", "/api/cloud/fonts/NotoSans-Regular.ttf", { headers: auth })).status).toBe(200);
    expect((await rawReq(server.port, "GET", "/api/cloud/fonts/NotoSans-Regular.ttf", { headers: auth })).status).toBe(404);
  });

  it("renders a PNG preview on demand when a cloud project has no embedded preview.png", async () => {
    const token = "tok-render";
    const { server } = await serveCloud({ token });
    const auth = { Authorization: `Bearer ${token}` };

    const noPrev = sampleVct({ name: "Sin Preview", width: 200, height: 100, colorMode: "rgb" });
    const put = await rawReq(server.port, "PUT", "/api/cloud/items/project/sin-preview.vct", {
      headers: auth,
      body: noPrev,
    });
    expect(put.status).toBe(200);
    expect(put.json()).toMatchObject({ id: "sin-preview.vct", hasPreview: true });

    const prev = await rawReq(server.port, "GET", "/api/cloud/items/project/sin-preview.vct/preview", { headers: auth });
    expect(prev.status).toBe(200);
    expect(prev.headers["content-type"]).toBe("image/png");
    expect(prev.body.subarray(1, 4).toString()).toBe("PNG");
    expect(prev.body.readUInt32BE(16)).toBe(256);
    expect(prev.body.readUInt32BE(20)).toBe(128);
  });
});
