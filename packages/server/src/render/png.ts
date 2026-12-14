import { createCanvas, loadImage } from "@napi-rs/canvas";
import {
  FontLibrary,
  renderToContext,
  resolveDocument,
  summarizeDocument,
  type Color,
  type Render2DContext,
  type SceneNode,
  type SummaryNode,
  type VctFile,
} from "@vector/core";
import { rasterizePdfPage } from "../pdf/pdf";
import { VectorError } from "../protocol";

// Compile-time check: napi canvas' 2D context satisfies core's DOM-free Render2DContext.
const _ctxCheck = (c: ReturnType<ReturnType<typeof createCanvas>["getContext"]>): Render2DContext => c;
void _ctxCheck;

export type RenderPngOptions = {
  dpi: number;
  nodeId?: string;
  includeReferences?: boolean;
  /** Default opaque white; null = transparent. */
  background?: Color | null;
  /** Max pixels per side (default 4096); dpi is lowered to fit. */
  maxPx?: number;
  references?: Map<string, unknown>;
};

const MM_PER_INCH = 25.4;
const NODE_MARGIN_MM = 2;
const WHITE: Color = { space: "rgb", r: 255, g: 255, b: 255, a: 1 };

function findSummary(nodes: SummaryNode[], id: string): SummaryNode | undefined {
  for (const n of nodes) {
    if (n.id === id) return n;
    const hit = n.children && findSummary(n.children, id);
    if (hit) return hit;
  }
  return undefined;
}

function collectImageAssets(nodes: readonly SceneNode[], out: Set<string>): void {
  for (const n of nodes) {
    if (!n.visible) continue;
    if (n.type === "image") out.add(n.asset);
    // A clip group's first child is a mask: never drawn, so its asset is not needed.
    else if (n.type === "group") collectImageAssets(n.clip ? n.children.slice(1) : n.children, out);
  }
}

/** Visible references as `asset#page` keys -> [asset, page] (clip masks skipped, like images). */
function collectReferences(nodes: readonly SceneNode[], out: Map<string, [string, number]>): void {
  for (const n of nodes) {
    if (!n.visible) continue;
    if (n.type === "reference") out.set(`${n.asset}#${n.page}`, [n.asset, n.page]);
    else if (n.type === "group") collectReferences(n.clip ? n.children.slice(1) : n.children, out);
  }
}

const DEFAULT_BUDGET_BYTES = 256 * 1024 * 1024;
type RasterEntry = { promise: Promise<unknown | undefined>; size: number };
/** LRU cache of rasterized PDF pages (Map order = recency), keyed `bytesId#page#dpi`. */
const rasterCache = new Map<string, RasterEntry>();
const bytesIds = new WeakMap<Uint8Array, number>();
let nextBytesId = 1;
let cacheBytes = 0;
let budgetBytes = DEFAULT_BUDGET_BYTES;
let rasterizer: (bytes: Uint8Array, page: number, dpi: number) => Promise<unknown> = rasterizePdfPage;

/** Empty the cache. Tests may also override the rasterizer and byte budget; no args restores defaults. */
export function clearReferenceCache(
  override: { rasterizer?: typeof rasterizer; budgetBytes?: number } = {},
): void {
  rasterCache.clear();
  cacheBytes = 0;
  rasterizer = override.rasterizer ?? rasterizePdfPage;
  budgetBytes = override.budgetBytes ?? DEFAULT_BUDGET_BYTES;
}

function bytesId(bytes: Uint8Array): number {
  let id = bytesIds.get(bytes);
  if (id === undefined) bytesIds.set(bytes, (id = nextBytesId++));
  return id;
}

function evictToBudget(): void {
  for (const [k, e] of rasterCache) {
    if (cacheBytes <= budgetBytes) break;
    if (e.size === 0) continue; // still in flight: not yet counted
    rasterCache.delete(k);
    cacheBytes -= e.size;
  }
}

async function cachedRaster(file: VctFile, asset: string, page: number, dpi: number): Promise<unknown | undefined> {
  const bytes = file.assets.get(asset);
  if (!bytes) return undefined;
  const key = `${bytesId(bytes)}#${page}#${Math.round(dpi * 100) / 100}`;
  const hit = rasterCache.get(key);
  if (hit) {
    rasterCache.delete(key); // refresh LRU position
    rasterCache.set(key, hit);
    return hit.promise;
  }
  const entry: RasterEntry = { size: 0, promise: Promise.resolve(undefined) };
  entry.promise = (async () => {
    try {
      const raster = await rasterizer(bytes, page, dpi);
      const r = raster as { width: number; height: number };
      const size = r.width * r.height * 4;
      if (rasterCache.get(key) === entry) {
        if (size > budgetBytes) rasterCache.delete(key); // bigger than the whole budget: don't keep it
        else {
          entry.size = size;
          cacheBytes += size;
          evictToBudget();
        }
      }
      return raster;
    } catch (e) {
      if (rasterCache.get(key) === entry) rasterCache.delete(key); // no negative caching
      // Unreadable PDF / page gone: core draws the placeholder instead of failing the preview.
      if (e instanceof VectorError && (e.code === "INVALID_PDF" || e.code === "PAGE_OUT_OF_RANGE")) return undefined;
      throw e;
    }
  })();
  rasterCache.set(key, entry);
  return entry.promise;
}

export async function renderPng(
  file: VctFile,
  opts: RenderPngOptions,
): Promise<{ png: Uint8Array; width: number; height: number; dpi: number }> {
  if (!Number.isFinite(opts.dpi) || opts.dpi <= 0) throw new VectorError("INVALID_DPI", String(opts.dpi));
  const doc = file.document;

  const fonts = new FontLibrary();
  for (const asset of Object.values(doc.assets)) {
    const bytes = file.assets.get(asset.id);
    if (asset.kind === "font" && bytes) fonts.add(asset.id, bytes);
  }

  // Region in page-space mm.
  let region = { x: 0, y: 0, width: doc.page.width, height: doc.page.height };
  if (opts.nodeId !== undefined) {
    const node = findSummary(summarizeDocument(doc, fonts).layers, opts.nodeId);
    if (!node || !node.bounds) throw new VectorError("NODE_NOT_FOUND", opts.nodeId);
    const b = node.bounds;
    region = {
      x: b.x - NODE_MARGIN_MM,
      y: b.y - NODE_MARGIN_MM,
      width: b.width + 2 * NODE_MARGIN_MM,
      height: b.height + 2 * NODE_MARGIN_MM,
    };
  }

  const maxPx = opts.maxPx ?? 4096;
  let dpi = opts.dpi;
  const largest = (Math.max(region.width, region.height) * dpi) / MM_PER_INCH;
  if (largest > maxPx) dpi = (dpi * maxPx) / largest;

  const scale = dpi / MM_PER_INCH;
  const width = Math.max(1, Math.round(region.width * scale));
  const height = Math.max(1, Math.round(region.height * scale));

  const used = new Set<string>();
  // Resolved doc: asset bindings have already rewritten node.asset.
  for (const layer of resolveDocument(doc, fonts).doc.layers) if (layer.visible) collectImageAssets(layer.children, used);
  const images = new Map<string, unknown>();
  for (const id of used) {
    const asset = doc.assets[id];
    const bytes = file.assets.get(id);
    if (asset?.kind === "image" && bytes) images.set(id, await loadImage(Buffer.from(bytes)));
  }

  const references = new Map<string, unknown>(opts.references);
  if (opts.includeReferences) {
    const refs = new Map<string, [string, number]>();
    for (const layer of resolveDocument(doc, fonts).doc.layers) if (layer.visible) collectReferences(layer.children, refs);
    for (const [key, [asset, page]] of refs) {
      if (references.has(key)) continue; // caller's entries win
      const raster = await cachedRaster(file, asset, page, dpi);
      if (raster !== undefined) references.set(key, raster);
    }
  }

  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  ctx.transform(scale, 0, 0, scale, -region.x * scale, -region.y * scale);
  renderToContext(ctx, doc, {
    fonts,
    images,
    references,
    ...(opts.includeReferences !== undefined ? { includeReferences: opts.includeReferences } : {}),
    background: opts.background === undefined ? WHITE : opts.background,
    layer: () => {
      const surface = createCanvas(width, height);
      const g = surface.getContext("2d");
      const clear = () => {
        g.save();
        g.setTransform(1, 0, 0, 1, 0, 0);
        g.clearRect(0, 0, width, height);
        g.restore();
      };
      return { ctx: g, image: surface, width, height, clear };
    },
  });

  return { png: new Uint8Array(await canvas.encode("png")), width, height, dpi };
}
