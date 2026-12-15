import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, fetchAsset, listDir, pdfInfo } from "../src/net/api";

afterEach(() => {
  vi.unstubAllGlobals();
});

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("api", () => {
  it("listDir asks /api/fs/list, with dir only when given", async () => {
    const fetch = vi.fn(async () => json(200, { dir: "/h", parent: "/", entries: [] }));
    vi.stubGlobal("fetch", fetch);
    expect(await listDir()).toEqual({ dir: "/h", parent: "/", entries: [] });
    await listDir("/a b");
    expect(fetch.mock.calls.map((c) => (c as unknown[])[0])).toEqual(["/api/fs/list", "/api/fs/list?dir=%2Fa+b"]);
  });

  it("throws the server's {code, detail} as ApiError", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json(404, { code: "NOT_OPEN", detail: "/x.vct" })));
    const e = await fetchAsset("/x.vct", "a").catch((err: unknown) => err);
    expect(e).toBeInstanceOf(ApiError);
    expect(e).toMatchObject({ code: "NOT_OPEN", detail: "/x.vct" });
  });

  it("returns asset bytes; a network failure is NETWORK", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(new Uint8Array([1, 2, 3]))));
    expect(Array.from(await fetchAsset("/x.vct", "a"))).toEqual([1, 2, 3]);
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("Failed to fetch"))));
    await expect(fetchAsset("/x.vct", "a")).rejects.toMatchObject({ code: "NETWORK" });
  });
});

describe("api import/export helpers", () => {
  it("listDir sends kinds when given; pdfInfo asks /api/pdf/info", async () => {
    const fetch = vi.fn(async (url: string) =>
      json(200, url.startsWith("/api/pdf/info") ? { pageCount: 1, pages: [{ width: 210, height: 297 }] } : { dir: "/h", parent: "/", entries: [] }),
    );
    vi.stubGlobal("fetch", fetch);
    await listDir("/h", ["image", "pdf"]);
    expect(await pdfInfo("/a b.pdf")).toEqual({ pageCount: 1, pages: [{ width: 210, height: 297 }] });
    expect(fetch.mock.calls.map((c) => (c as unknown[])[0])).toEqual([
      "/api/fs/list?dir=%2Fh&kinds=image%2Cpdf",
      "/api/pdf/info?path=%2Fa+b.pdf",
    ]);
  });
});
