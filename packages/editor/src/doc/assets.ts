import { FontLibrary, type SceneNode, type VectorDocument } from "@vector/core";
import { fetchAsset, fetchReference } from "../net/api";

/** Raster resolution for reference pages at `zoom`: clamp(round(150 · zoom), 36, 300) dpi. */
export function referenceDpi(zoom: number): number {
  return Math.min(300, Math.max(36, Math.round(150 * zoom)));
}

export type AssetDeps = {
  fetchAsset(path: string, id: string): Promise<Uint8Array>;
  fetchReference(path: string, asset: string, page: number, dpi: number): Promise<Blob>;
  decode(data: Blob): Promise<ImageBitmap>;
};

const DEFAULT_DEPS: AssetDeps = { fetchAsset, fetchReference, decode: (b) => createImageBitmap(b) };

/** The zoom and dpi a reference raster was asked at. */
type RefEntry = { zoom: number; dpi: number };

/** Visible references (skipping clip masks, which are never drawn) as `asset#page` → [asset, page]. */
function visibleReferences(nodes: readonly SceneNode[], out: Map<string, [string, number]>): void {
  for (const n of nodes) {
    if (!n.visible) continue;
    if (n.type === "reference") out.set(`${n.asset}#${n.page}`, [n.asset, n.page]);
    else if (n.type === "group") visibleReferences(n.clip ? n.children.slice(1) : n.children, out);
  }
}

/**
 * What the canvas needs to draw the document of `path` besides the document itself: decoded
 * images, the embedded fonts (in a FontLibrary: text is drawn as outlines, as in the export) and
 * rasters of the visible reference pages. Downloads only what it does not have yet; a failed
 * download is not retried. Images whose asset left the document are dropped.
 */
export class AssetCache {
  readonly images = new Map<string, ImageBitmap>();
  /** Keyed `${assetId}#${page}`, as renderToContext expects. */
  readonly references = new Map<string, ImageBitmap>();
  readonly fonts = new FontLibrary();
  private readonly refInfo = new Map<string, RefEntry>();
  private readonly have = new Set<string>();
  private readonly failed = new Set<string>();
  private readonly pending = new Set<string>();
  private readonly listeners = new Set<() => void>();
  private disposed = false;
  private placeholder: unknown;

  constructor(
    readonly path: string,
    private readonly deps: AssetDeps = DEFAULT_DEPS,
  ) {}

  /** Some download is still in flight. */
  get loading(): boolean {
    return this.pending.size > 0;
  }

  /** What to draw for an image whose bytes have not arrived (or failed): a 1×1 transparent canvas. */
  get missingImage(): unknown {
    this.placeholder ??= Object.assign(document.createElement("canvas"), { width: 1, height: 1 });
    return this.placeholder;
  }

  /** Starts the downloads `doc` needs at `zoom`; resolves when they are done (never rejects). */
  sync(doc: VectorDocument, zoom = 1): Promise<void> {
    if (this.disposed) return Promise.resolve();
    const jobs: Promise<void>[] = [];
    for (const [id, bitmap] of this.images) {
      if (!(id in doc.assets)) {
        bitmap.close();
        this.images.delete(id);
        this.have.delete(id);
      }
    }
    for (const a of Object.values(doc.assets)) {
      const { id, kind, mime } = a;
      if (kind === "pdf") continue; // references are asked rasterized, page by page
      if (this.have.has(id) || this.failed.has(id) || this.pending.has(id)) continue;
      jobs.push(this.track(id, () => this.loadAsset(id, kind, mime)));
    }
    const refs = new Map<string, [string, number]>();
    for (const layer of doc.layers) if (layer.visible) visibleReferences(layer.children, refs);
    const dpi = referenceDpi(zoom);
    for (const [key, [asset, page]] of refs) {
      const job = `ref:${key}`;
      if (this.pending.has(job) || !(asset in doc.assets)) continue;
      const got = this.refInfo.get(key);
      if (got) {
        const ratio = zoom / got.zoom;
        if ((ratio <= 2 && ratio >= 0.5) || got.dpi === dpi) continue;
      } else if (this.failed.has(job)) continue;
      jobs.push(this.track(job, () => this.loadReference(key, asset, page, dpi, zoom)));
    }
    return Promise.all(jobs).then(() => undefined);
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  }

  /** Closes every bitmap; whatever arrives later is closed and dropped. */
  dispose(): void {
    this.disposed = true;
    this.listeners.clear();
    for (const b of this.images.values()) b.close();
    for (const b of this.references.values()) b.close();
    this.images.clear();
    this.references.clear();
    this.refInfo.clear();
  }

  private async track(job: string, run: () => Promise<void>): Promise<void> {
    this.pending.add(job);
    try {
      await run();
      if (this.disposed) return;
      for (const fn of [...this.listeners]) fn();
    } catch {
      this.failed.add(job);
    } finally {
      this.pending.delete(job);
    }
  }

  private async loadAsset(id: string, kind: "image" | "font", mime: string): Promise<void> {
    const bytes = await this.deps.fetchAsset(this.path, id);
    if (this.disposed) return;
    if (kind === "font") {
      this.fonts.add(id, bytes);
    } else {
      const bitmap = await this.deps.decode(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mime }));
      if (this.disposed) return bitmap.close();
      this.images.set(id, bitmap);
    }
    this.have.add(id);
  }

  private async loadReference(key: string, asset: string, page: number, dpi: number, zoom: number): Promise<void> {
    const blob = await this.deps.fetchReference(this.path, asset, page, dpi);
    if (this.disposed) return;
    const bitmap = await this.deps.decode(blob);
    if (this.disposed) return bitmap.close();
    this.references.get(key)?.close();
    this.references.set(key, bitmap);
    this.refInfo.set(key, { zoom, dpi });
  }
}
