import {
  createImage,
  findContainer,
  findNode,
  IDENTITY,
  invert,
  newId,
  nodeInPage,
  nodeWorldMatrix,
  placedOutside,
  type Asset,
  type Matrix,
  type Point,
  type SceneNode,
  type VectorDocument,
} from "@vector/core";
import type { DocStore } from "../doc/doc-store";
import { fetchAsset } from "../net/api";

/** The most raw bytes of assets one operation may carry (before base64). */
export const MAX_ASSET_BYTES = 45 * 1024 * 1024;
/** Each successive paste in the document it was copied from moves this far (mm), right and down. */
export const PASTE_OFFSET = 5;
const IMPORT_DPI = 300;
const MM_PER_INCH = 25.4;

/** Thrown when the assets of one operation pass `MAX_ASSET_BYTES`. */
export class TooLargeError extends Error {
  constructor() {
    super(`more than ${MAX_ASSET_BYTES} bytes of assets`);
  }
}

/** Thrown when none of the ids can be copied (they do not exist or cannot be expressed in page coordinates). */
export class NothingToCopyError extends Error {}

/** Thrown when a copied image's asset is not in the document: the copy would paste a broken node. */
export class MissingAssetError extends Error {
  constructor(id: string) {
    super(`asset ${id} is not in the document`);
  }
}

type PastedAsset = {
  id: string;
  kind: "image" | "pdf";
  mime: string;
  name: string;
  width?: number;
  height?: number;
  /** Strict base64. */
  data: string;
};

export type ClipboardDeps = {
  fetchAsset(path: string, id: string): Promise<Uint8Array>;
  now(): number;
};

const DEFAULT_DEPS: ClipboardDeps = { fetchAsset, now: () => Date.now() };

/** Standard-alphabet base64 without line breaks (what the server's `pasteNodes` accepts). */
export function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function assetIds(n: SceneNode, out: Set<string>): void {
  if (n.type === "image" || n.type === "reference") out.add(n.asset);
  else if (n.type === "group") for (const c of n.children) assetIds(c, out);
}

/** The selected nodes in document order, without those that sit inside another selected one. */
function topmostInOrder(doc: VectorDocument, ids: ReadonlySet<string>): string[] {
  const out: string[] = [];
  const walk = (children: readonly SceneNode[]) => {
    for (const c of children) {
      if (ids.has(c.id)) out.push(c.id);
      else if (c.type === "group") walk(c.children);
    }
  };
  for (const l of doc.layers) walk(l.children);
  return out;
}

export type PasteTarget = { parentId?: string; index?: number };

const isIdentityMatrix = (m: Matrix) => m.every((v, i) => Math.abs(v - IDENTITY[i]!) < 1e-12);

/**
 * Adapts page-space `pageNodes` to sit inside `target.parentId` (a layer or group) without moving
 * them on the page. When a target group has a singular or unexpressible skewed transform for one
 * of the nodes, walks up to insert immediately above that group instead.
 */
function resolvePasteInDoc(
  doc: VectorDocument | null,
  target: PasteTarget,
  pageNodes: readonly SceneNode[],
): { target: PasteTarget; nodes: SceneNode[] } {
  if (doc === null || target.parentId === undefined) return { target, nodes: [...pageNodes] };
  let curParentId = target.parentId;
  let curIndex = target.index;
  for (;;) {
    const container = findContainer(doc, curParentId);
    if (!container || !("transform" in container)) {
      return {
        target: { parentId: curParentId, ...(curIndex === undefined ? {} : { index: curIndex }) },
        nodes: [...pageNodes],
      };
    }
    const world = nodeWorldMatrix(doc, container.id);
    if (isIdentityMatrix(world)) {
      return {
        target: { parentId: curParentId, ...(curIndex === undefined ? {} : { index: curIndex }) },
        nodes: [...pageNodes],
      };
    }
    const det = world[0] * world[3] - world[1] * world[2];
    if (det !== 0) {
      const inv = invert(world);
      const local = pageNodes.map((n) => placedOutside(n, inv, null));
      if (local.every((n): n is SceneNode => n !== null)) {
        return {
          target: { parentId: curParentId, ...(curIndex === undefined ? {} : { index: curIndex }) },
          nodes: local,
        };
      }
    }
    const up = findNode(doc, curParentId);
    if (!up) return { target: {}, nodes: [...pageNodes] };
    curParentId = up.parent.id;
    curIndex = up.index + 1;
  }
}

type Held = { path: string; nodes: SceneNode[]; assets: PastedAsset[] };

/**
 * The editor's own clipboard: lives in memory while the tab is open (objects never go through the
 * system clipboard). Copied nodes are stored in page coordinates (`nodeInPage`) with the bytes of
 * the assets they use, so they can be pasted into any document.
 */
export class Clipboard {
  private held: Held | null = null;
  private pastes = 0;
  private at = 0;

  constructor(private readonly deps: ClipboardDeps = DEFAULT_DEPS) {}

  get empty(): boolean {
    return this.held === null;
  }

  /** When the last copy happened (ms since the epoch); 0 if none did. */
  get copiedAt(): number {
    return this.at;
  }

  /** Copies `ids` of `doc` (the document open at `path`). Throws `TooLargeError`; then the clipboard keeps what it had. */
  async copy(doc: VectorDocument, path: string, ids: readonly string[]): Promise<void> {
    const nodes: SceneNode[] = [];
    for (const id of topmostInOrder(doc, new Set(ids))) {
      const n = nodeInPage(doc, id);
      if (n !== null) nodes.push(n);
    }
    if (nodes.length === 0) throw new NothingToCopyError();
    const used = new Set<string>();
    for (const n of nodes) assetIds(n, used);
    const assets: PastedAsset[] = [];
    let total = 0;
    for (const id of used) {
      const meta: Asset | undefined = Object.prototype.hasOwnProperty.call(doc.assets, id) ? doc.assets[id] : undefined;
      if (meta === undefined) throw new MissingAssetError(id);
      if (meta.kind === "font") continue;
      const bytes = await this.deps.fetchAsset(path, id);
      total += bytes.byteLength;
      if (total > MAX_ASSET_BYTES) throw new TooLargeError();
      assets.push({
        id,
        kind: meta.kind,
        mime: meta.mime,
        name: meta.name,
        ...(meta.width === undefined ? {} : { width: meta.width }),
        ...(meta.height === undefined ? {} : { height: meta.height }),
        data: toBase64(bytes),
      });
    }
    this.held = { path, nodes, assets };
    this.pastes = 0;
    this.at = this.deps.now();
  }

  /**
   * Pastes into `target.parentId` (the server's free layer without one) at `target.index` as one
   * `Pegar` operation. In the document it was copied from, each paste is 5 mm further right and
   * down than the last (unless `inPlace`); elsewhere it lands in the same place. Resolves with the
   * new ids; empty when there is nothing to paste or the open document changed while the paste ran
   * (nothing is then selected).
   */
  async paste(store: DocStore, target: PasteTarget, opts: { inPlace: boolean }): Promise<string[]> {
    const held = this.held;
    const { path, document: doc } = store.getSnapshot();
    if (held === null || path === null) return [];
    const total = held.assets.reduce((n, a) => n + Math.floor((a.data.length * 3) / 4), 0);
    if (total > MAX_ASSET_BYTES) throw new TooLargeError();
    const shifted = !opts.inPlace && held.path === path;
    const shift = shifted ? PASTE_OFFSET * (this.pastes + 1) : 0;
    const pageNodes = held.nodes.map((n) => ({ ...n, transform: { ...n.transform, x: n.transform.x + shift, y: n.transform.y + shift } }));
    const { target: resolved, nodes } = resolvePasteInDoc(doc, target, pageNodes);
    const r = await store.op<{ ids?: string[] }>({
      op: "pasteNodes",
      nodes,
      assets: held.assets,
      ...(resolved.parentId === undefined ? {} : { parentId: resolved.parentId }),
      ...(resolved.index === undefined ? {} : { index: resolved.index }),
      label: "Pegar",
    });
    if (shifted && this.held === held) this.pastes++;
    if (store.getSnapshot().path !== path) return [];
    return r.ids ?? [];
  }
}

/** The pixel size of an image file; the browser's `createImageBitmap` by default. */
export type ImageSize = (blob: Blob) => Promise<{ width: number; height: number }>;

export const bitmapSize: ImageSize = async (blob) => {
  const bmp = await createImageBitmap(blob);
  const size = { width: bmp.width, height: bmp.height };
  bmp.close?.();
  return size;
};

const MIME_BY_EXT: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp" };

/** `image/png`, `image/jpeg`, or `image/webp` for a PNG/JPG/WebP file (by its type, else its extension); null for anything else. */
export function imageMime(file: File): "image/png" | "image/jpeg" | "image/webp" | null {
  const m = file.type || MIME_BY_EXT[file.name.split(".").pop()?.toLowerCase() ?? ""] || "";
  return m === "image/png" || m === "image/jpeg" || m === "image/webp" ? m : null;
}

async function readBytes(file: File): Promise<Uint8Array> {
  if (typeof file.arrayBuffer === "function") return new Uint8Array(await file.arrayBuffer());
  return new Uint8Array(await new Response(file).arrayBuffer());
}

export type PlaceOptions = {
  /** Page point the images are centered on. */
  center: Point;
  /** The layer or group; none lets the server pick (a free one, or a new one). */
  parentId?: string;
  /** Insertion index inside `parentId` (default: end of children). */
  index?: number;
  /** The page's width (mm): images are not wider. */
  pageWidth: number;
  /** The history entry's label: `Pegar` or `Importar`. */
  label: string;
  imageSize?: ImageSize;
};

/**
 * Adds one image per PNG/JPG/WebP file, centered on `center` (each further one 5 mm right and down, on purpose, so
 * they do not all hide each other), as one operation. Size: pixels at 300 dpi, at most the page's
 * width, ratio kept. Throws `TooLargeError` (nothing sent) when the files pass `MAX_ASSET_BYTES`.
 * Resolves with the new ids; empty when the open document changed meanwhile.
 */
export async function placeImageFiles(store: DocStore, files: readonly File[], opts: PlaceOptions): Promise<string[]> {
  const { path, document: doc } = store.getSnapshot();
  if (path === null || files.length === 0) return [];
  if (files.reduce((n, f) => n + f.size, 0) > MAX_ASSET_BYTES) throw new TooLargeError();
  const size = opts.imageSize ?? bitmapSize;
  const pageNodes: SceneNode[] = [];
  const assets: PastedAsset[] = [];
  for (const [i, file] of files.entries()) {
    const mime = imageMime(file);
    if (mime === null) continue;
    const bytes = await readBytes(file);
    const px = await size(file);
    const width = Math.min((px.width / IMPORT_DPI) * MM_PER_INCH, opts.pageWidth);
    const height = (width * px.height) / px.width;
    const id = newId();
    assets.push({ id, kind: "image", mime, name: file.name, width: px.width, height: px.height, data: toBase64(bytes) });
    pageNodes.push(
      createImage(id, {
        name: file.name,
        width,
        height,
        transform: { x: opts.center.x - width / 2 + i * PASTE_OFFSET, y: opts.center.y - height / 2 + i * PASTE_OFFSET, rotation: 0, scaleX: 1, scaleY: 1 },
      }),
    );
  }
  if (pageNodes.length === 0) return [];
  const target: PasteTarget = {
    ...(opts.parentId === undefined ? {} : { parentId: opts.parentId }),
    ...(opts.index === undefined ? {} : { index: opts.index }),
  };
  const { target: resolved, nodes } = resolvePasteInDoc(doc, target, pageNodes);
  const r = await store.op<{ ids?: string[] }>({
    op: "pasteNodes",
    nodes,
    assets,
    ...(resolved.parentId === undefined ? {} : { parentId: resolved.parentId }),
    ...(resolved.index === undefined ? {} : { index: resolved.index }),
    label: opts.label,
  });
  if (store.getSnapshot().path !== path) return [];
  return r.ids ?? [];
}
