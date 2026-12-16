import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createDocument, createLayer, createReference, createText, type Asset, type VectorDocument } from "@vector/core";
import { AssetCache, referenceDpi } from "../src/doc/assets";

const fixture = (p: string) =>
  new Uint8Array(readFileSync(resolve(import.meta.dirname, "../../core/test/fixtures", p)));
const FONT = fixture("fonts/NotoSans-Regular.ttf");
const PNG = fixture("images/red-4x2.png");

const asset = (id: string, kind: Asset["kind"], mime: string): Asset => ({ id, kind, mime, path: `assets/${id}`, name: id });

function docWith(assets: Asset[], nodes: VectorDocument["layers"][number]["children"] = []): VectorDocument {
  const doc = createDocument({ name: "Caja" });
  doc.assets = Object.fromEntries(assets.map((a) => [a.id, a]));
  const layer = createLayer("Capa 1");
  layer.children = nodes;
  doc.layers = [layer];
  return doc;
}

/** A stand-in for ImageBitmap that records close(). */
class FakeBitmap {
  closed = false;
  constructor(readonly from: string) {}
  close() {
    this.closed = true;
  }
}

function deps() {
  const fetchAsset = vi.fn(async (_path: string, id: string) => (id.startsWith("font") ? FONT : PNG));
  const fetchReference = vi.fn(async (_p: string, asset: string, page: number, dpi: number) => new Blob([`${asset}#${page}@${dpi}`]));
  const decode = vi.fn(async (b: Blob) => new FakeBitmap(await b.text()) as unknown as ImageBitmap);
  return { fetchAsset, fetchReference, decode };
}

describe("AssetCache", () => {
  it("sync fetches each image and font asset once; a second sync with the same document fetches nothing", async () => {
    const d = deps();
    const cache = new AssetCache("/tmp/caja.vct", d);
    const doc = docWith([asset("img1", "image", "image/png"), asset("font1", "font", "font/ttf")]);
    await cache.sync(doc);
    expect(d.fetchAsset).toHaveBeenCalledTimes(2);
    expect(d.fetchAsset).toHaveBeenCalledWith("/tmp/caja.vct", "img1");
    expect(d.fetchAsset).toHaveBeenCalledWith("/tmp/caja.vct", "font1");
    expect(cache.images.has("img1")).toBe(true);
    expect(cache.fonts.families()).toEqual(["Noto Sans"]);
    await cache.sync(doc);
    expect(d.fetchAsset).toHaveBeenCalledTimes(2);
    expect(d.fetchReference).not.toHaveBeenCalled();
  });

  it("does not fetch twice while a fetch is in flight, and tells listeners when something arrives", async () => {
    const d = deps();
    const cache = new AssetCache("/a.vct", d);
    const changed = vi.fn();
    cache.onChange(changed);
    const doc = docWith([asset("img1", "image", "image/png")]);
    const first = cache.sync(doc);
    expect(cache.loading).toBe(true);
    const second = cache.sync(doc);
    await Promise.all([first, second]);
    expect(d.fetchAsset).toHaveBeenCalledTimes(1);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(cache.loading).toBe(false);
  });

  it("a failed fetch is not retried on every sync and does not throw", async () => {
    const d = deps();
    d.fetchAsset.mockRejectedValue(new Error("boom"));
    const cache = new AssetCache("/a.vct", d);
    const doc = docWith([asset("img1", "image", "image/png")]);
    await expect(cache.sync(doc)).resolves.toBeUndefined();
    await cache.sync(doc);
    expect(d.fetchAsset).toHaveBeenCalledTimes(1);
    expect(cache.images.has("img1")).toBe(false);
  });

  it("asks visible references at dpi = clamp(round(150·zoom), 36, 300); again only when the zoom changes more than ×2", async () => {
    expect(referenceDpi(1)).toBe(150);
    expect(referenceDpi(0.1)).toBe(36);
    expect(referenceDpi(1.333)).toBe(200);
    expect(referenceDpi(8)).toBe(300);
    const d = deps();
    const cache = new AssetCache("/a.vct", d);
    const hidden = createReference("pdf1", { page: 3, visible: false });
    const doc = docWith([asset("pdf1", "pdf", "application/pdf")], [createReference("pdf1", { page: 2 }), hidden]);
    await cache.sync(doc, 1);
    expect(d.fetchAsset).not.toHaveBeenCalled(); // the PDF itself is never downloaded
    expect(d.fetchReference).toHaveBeenCalledTimes(1);
    expect(d.fetchReference).toHaveBeenCalledWith("/a.vct", "pdf1", 2, 150);
    expect(cache.references.has("pdf1#2")).toBe(true);
    await cache.sync(doc, 1.9);
    await cache.sync(doc, 0.6);
    expect(d.fetchReference).toHaveBeenCalledTimes(1);
    const old = cache.references.get("pdf1#2") as unknown as FakeBitmap;
    await cache.sync(doc, 2.5);
    expect(d.fetchReference).toHaveBeenCalledTimes(2);
    expect(d.fetchReference).toHaveBeenLastCalledWith("/a.vct", "pdf1", 2, 300);
    expect(old.closed).toBe(true);
    // Both clamp to 300 dpi: nothing new to ask for.
    await cache.sync(doc, 6);
    expect(d.fetchReference).toHaveBeenCalledTimes(2);
  });

  it("fonts go to the FontLibrary so text can be measured and drawn", async () => {
    const d = deps();
    const cache = new AssetCache("/a.vct", d);
    const text = createText({ content: "Hola" });
    await cache.sync(docWith([asset("font1", "font", "font/ttf")], [text]));
    expect(() => cache.fonts.match("Noto Sans", 400, "normal")).not.toThrow();
  });

  it("drops images of assets that left the document; dispose closes everything and ignores late arrivals", async () => {
    const d = deps();
    const cache = new AssetCache("/a.vct", d);
    await cache.sync(docWith([asset("img1", "image", "image/png"), asset("img2", "image", "image/png")]));
    const img1 = cache.images.get("img1") as unknown as FakeBitmap;
    await cache.sync(docWith([asset("img2", "image", "image/png")]));
    expect(cache.images.has("img1")).toBe(false);
    expect(img1.closed).toBe(true);
    const img2 = cache.images.get("img2") as unknown as FakeBitmap;
    const late = cache.sync(docWith([asset("img2", "image", "image/png"), asset("img3", "image", "image/png")]));
    const changed = vi.fn();
    cache.onChange(changed);
    cache.dispose();
    await late;
    expect(img2.closed).toBe(true);
    expect(cache.images.size).toBe(0);
    expect(changed).not.toHaveBeenCalled();
    const arrived = (await d.decode.mock.results.at(-1)!.value) as FakeBitmap;
    expect(arrived.closed).toBe(true);
  });
});

describe("AssetCache.ensureSystemFont", () => {
  it("downloads each face once and adds it to the library as system:<family>:<weight>:<style>", async () => {
    const fetchFont = vi.fn(async () => FONT);
    const cache = new AssetCache("/tmp/caja.vct", { ...deps(), fetchFont });
    const [a, b] = await Promise.all([
      cache.ensureSystemFont("Noto Sans", 400, "normal"),
      cache.ensureSystemFont("Noto Sans", 400, "normal"),
    ]);
    expect([a, b]).toEqual([true, true]);
    expect(await cache.ensureSystemFont("Noto Sans", 400, "normal")).toBe(true);
    expect(fetchFont).toHaveBeenCalledTimes(1);
    expect(fetchFont).toHaveBeenCalledWith("Noto Sans", 400, "normal");
    expect(cache.fonts.match("Noto Sans", 400, "normal").assetId).toBe("system:Noto Sans:400:normal");
  });

  it("is loading while a system font arrives", async () => {
    let release!: (b: Uint8Array) => void;
    const fetchFont = vi.fn(() => new Promise<Uint8Array>((r) => (release = r)));
    const cache = new AssetCache("/tmp/caja.vct", { ...deps(), fetchFont });
    const job = cache.ensureSystemFont("Noto Sans", 400, "normal");
    expect(cache.loading).toBe(true);
    release(FONT);
    await job;
    expect(cache.loading).toBe(false);
  });

  it("returns false when the server fails, without asking again", async () => {
    const fetchFont = vi.fn(async () => {
      throw new Error("FONT_NOT_FOUND");
    });
    const cache = new AssetCache("/tmp/caja.vct", { ...deps(), fetchFont });
    expect(await cache.ensureSystemFont("Fantasma", 400, "normal")).toBe(false);
    expect(await cache.ensureSystemFont("Fantasma", 400, "normal")).toBe(false);
    expect(fetchFont).toHaveBeenCalledTimes(1);
  });

  it("does not download a face the document already embeds", async () => {
    const fetchFont = vi.fn(async () => FONT);
    const cache = new AssetCache("/tmp/caja.vct", { ...deps(), fetchFont });
    await cache.sync(docWith([asset("font1", "font", "font/ttf")]));
    expect(await cache.ensureSystemFont("Noto Sans", 400, "normal")).toBe(true);
    expect(fetchFont).not.toHaveBeenCalled();
  });

  it("sync brings the system faces the document's texts use", async () => {
    const fetchFont = vi.fn(async () => FONT);
    const cache = new AssetCache("/tmp/caja.vct", { ...deps(), fetchFont });
    await cache.sync(docWith([], [createText({ content: "Hola" })]));
    expect(fetchFont).toHaveBeenCalledTimes(1);
    expect(cache.fonts.families()).toEqual(["Noto Sans"]);
  });

  it("loads a fallback system font and reports missingFamilies when a text font is unavailable", async () => {
    const fetchFont = vi.fn(async (family: string) => {
      if (family === "Noto Sans") return FONT;
      throw new Error("FONT_NOT_FOUND");
    });
    const listFonts = vi.fn(async () => [{ family: "Noto Sans", faces: [{ weight: 400, style: "normal" as const }] }]);
    const cache = new AssetCache("/tmp/caja.vct", { ...deps(), fetchFont, listFonts });
    const doc = docWith([], [createText({ content: "Hola", font: { family: "Inexistente", weight: 400, style: "normal", size: 12 } })]);
    await cache.sync(doc);
    expect(cache.missingFamilies(doc)).toEqual(["Inexistente"]);
    expect(cache.fallbackFonts.first()).not.toBeNull();
  });
});
