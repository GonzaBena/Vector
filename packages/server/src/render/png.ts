import { createCanvas, loadImage } from "@napi-rs/canvas";
import {
  findNode,
  FontLibrary,
  maxEffectMarginMm,
  renderToContext,
  resolveDocument,
  summarizeDocument,
  walkVisibleNodes,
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
  /** Render this artboard instead of the page (ignored with `nodeId`). */
  artboardId?: string;
  includeReferences?: boolean;
  /** Default opaque white; null = transparent. */
  background?: Color | null;
  /** Max pixels per side (default 4096); dpi is lowered to fit. */
  maxPx?: number;
  references?: Map<string, unknown>;
};

const MM_PER_INCH = 25.4;
const PREVIEW_MAX_PX = 256;
const NODE_MARGIN_MM = 2;
const WHITE: Color = { space: "rgb", r: 255, g: 255, b: 255, a: 1 };

/** Renders the standard 256 px white-background thumbnail PNG used in `.vct` previews and galleries. */
export async function renderPreviewPng(file: VctFile): Promise<Uint8Array> {
  const { width, height } = file.document.page;
  const dpi = (PREVIEW_MAX_PX * MM_PER_INCH) / Math.max(width, height, 1);
  const { png } = await renderPng(file, { dpi, maxPx: PREVIEW_MAX_PX, includeReferences: false });
  return png;
}

function findSummary(nodes: SummaryNode[], id: string): SummaryNode | undefined {
  for (const n of nodes) {
    if (n.id === id) return n;
    const hit = n.children && findSummary(n.children, id);
    if (hit) return hit;
  }
  return undefined;
}

/** Extra crop margin from half the max stroke width of `node` (and its children if a group). */
function maxHalfStroke(node: SceneNode): number {
  let max = node.style.stroke && node.style.stroke.width > 0 ? node.style.stroke.width / 2 : 0;
  if (node.type === "group") {
    for (const c of node.children) max = Math.max(max, maxHalfStroke(c));
  }
  return max;
}

const DEFAULT_BUDGET_BYTES = 256 * 1024 * 1024;
type RasterEntry = { promise: Promise<unknown | undefined>; size: number; inflight: boolean };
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
    if (e.inflight) continue; // still in flight: keep reserved until it settles
    rasterCache.delete(k);
    cacheBytes -= e.size;
  }
}

async function cachedRaster(
  file: VctFile,
  asset: string,
  page: number,
  dpi: number,
  estimatedBytes = 0,
): Promise<unknown | undefined> {
  const bytes = file.assets.get(asset);
  if (!bytes) return undefined;
  const key = `${bytesId(bytes)}#${page}#${Math.round(dpi * 100) / 100}`;
  const hit = rasterCache.get(key);
  if (hit) {
    rasterCache.delete(key); // refresh LRU position
    rasterCache.set(key, hit);
    return hit.promise;
  }
  const reserved = Math.max(0, Math.min(estimatedBytes, budgetBytes));
  const entry: RasterEntry = { size: reserved, inflight: true, promise: Promise.resolve(undefined) };
  cacheBytes += reserved;
  evictToBudget();
  entry.promise = (async () => {
    try {
      const raster = await rasterizer(bytes, page, dpi);
      const r = raster as { width: number; height: number };
      const size = r.width * r.height * 4;
      if (rasterCache.get(key) === entry) {
        cacheBytes -= entry.size;
        entry.inflight = false;
        if (size > budgetBytes) {
          rasterCache.delete(key); // bigger than the whole budget: don't keep it
        } else {
          entry.size = size;
          cacheBytes += size;
          evictToBudget();
        }
      }
      return raster;
    } catch (e) {
      if (rasterCache.get(key) === entry) {
        cacheBytes -= entry.size;
        rasterCache.delete(key); // no negative caching
      }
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

  // Resolved once: asset bindings and layout are shared for image/reference discovery.
  const { doc: resolved } = resolveDocument(doc, fonts);

  // Region in page-space mm.
  let region = { x: 0, y: 0, width: doc.page.width, height: doc.page.height };
  if (opts.artboardId !== undefined && opts.nodeId === undefined) {
    const a = doc.artboards.find((x) => x.id === opts.artboardId);
    if (!a) throw new VectorError("ARTBOARD_NOT_FOUND", opts.artboardId);
    region = { x: a.x, y: a.y, width: a.width, height: a.height };
  }
  if (opts.nodeId !== undefined) {
    const node = findSummary(summarizeDocument(doc, fonts).layers, opts.nodeId);
    if (!node || !node.bounds) throw new VectorError("NODE_NOT_FOUND", opts.nodeId);
    const found = findNode(resolved, opts.nodeId)?.node;
    const margin = NODE_MARGIN_MM + (found ? maxHalfStroke(found) + maxEffectMarginMm(found) : 0);
    const b = node.bounds;
    region = {
      x: b.x - margin,
      y: b.y - margin,
      width: b.width + 2 * margin,
      height: b.height + 2 * margin,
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
  const refs = new Map<string, [string, number, number]>();
  walkVisibleNodes(
    resolved,
    (n) => {
      if (n.type === "image") used.add(n.asset);
      else if (opts.includeReferences && n.type === "reference") {
        const estW = Math.min(4096, Math.max(1, Math.round((n.width * dpi) / MM_PER_INCH)));
        const estH = Math.min(4096, Math.max(1, Math.round((n.height * dpi) / MM_PER_INCH)));
        refs.set(`${n.asset}#${n.page}`, [n.asset, n.page, estW * estH * 4]);
      }
    },
    { skipClipMasks: true },
  );

  const images = new Map<string, unknown>();
  for (const id of used) {
    const asset = doc.assets[id];
    const bytes = file.assets.get(id);
    if (asset?.kind === "image" && bytes) {
      try {
        images.set(id, await loadImage(Buffer.from(bytes)));
      } catch (e) {
        throw new VectorError("INVALID_IMAGE", `${id}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }

  const references = new Map<string, unknown>(opts.references);
  if (opts.includeReferences) {
    for (const [key, [asset, page, estBytes]] of refs) {
      if (references.has(key)) continue; // caller's entries win
      const raster = await cachedRaster(file, asset, page, dpi, estBytes);
      if (raster !== undefined) references.set(key, raster);
    }
  }

  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  ctx.transform(scale, 0, 0, scale, -region.x * scale, -region.y * scale);
  const makeLayer = (w: number, h: number) => {
    const surface = createCanvas(w, h);
    const g = surface.getContext("2d");
    const clear = () => {
      g.save();
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, w, h);
      g.restore();
    };
    return { ctx: g, image: surface, width: w, height: h, clear };
  };
  renderToContext(ctx, doc, {
    fonts,
    images,
    references,
    ...(opts.includeReferences !== undefined ? { includeReferences: opts.includeReferences } : {}),
    background: opts.background === undefined ? WHITE : opts.background,
    backgroundBox: region,
    maxEffectPx: maxPx,
    layer: () => makeLayer(width, height),
    scratchLayer: (w, h) => makeLayer(w, h),
  });

  return { png: new Uint8Array(await canvas.encode("png")), width, height, dpi };
}
