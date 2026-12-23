import { cloneWithNewIds, CommandError, newId, SceneNodeSchema, type Asset, type Command, type SceneNode, type VectorDocument } from "@vector/core";
import { VectorError } from "./protocol";
import { imageSize, sniffImage } from "./render/images";

export type PastedAsset = {
  id: string;
  kind: "image" | "pdf";
  mime: string;
  name: string;
  width?: number | undefined;
  height?: number | undefined;
  /** base64 */
  data: string;
};

export type PastePlan = {
  nodes: SceneNode[];
  /** `addAsset` commands for the assets that are new to the document. */
  commands: Command[];
  bytes: Map<string, Uint8Array>;
  /** Pasted asset id → id it has in the document. */
  assetMap: Record<string, string>;
};

const EXTENSIONS: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "application/pdf": "pdf",
};

function hasOwn(o: object, k: string): boolean {
  return Object.prototype.hasOwnProperty.call(o, k);
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.byteLength === b.byteLength && Buffer.compare(a, b) === 0;
}

function collectIds(n: SceneNode, out: string[]): void {
  out.push(n.id);
  if (n.type === "group") for (const c of n.children) collectIds(c, out);
}

function documentIds(doc: VectorDocument): Set<string> {
  const ids = new Set<string>();
  for (const layer of doc.layers) {
    ids.add(layer.id);
    const list: string[] = [];
    for (const c of layer.children) collectIds(c, list);
    for (const id of list) ids.add(id);
  }
  return ids;
}

function remapAssets(n: SceneNode, map: Map<string, string>): SceneNode {
  if (n.type === "image" || n.type === "reference") return { ...n, asset: map.get(n.asset) ?? n.asset };
  if (n.type === "group") return { ...n, children: n.children.map((c) => remapAssets(c, map)) };
  return n;
}

function referencedAssets(n: SceneNode, out: Set<string>): void {
  if (n.type === "image" || n.type === "reference") out.add(n.asset);
  else if (n.type === "group") for (const c of n.children) referencedAssets(c, out);
}

/**
 * Decides what pasting `rawNodes` (plus the bytes of the assets they use) into `doc` means: which
 * nodes need fresh ids, which assets are reused (same id and same bytes), added, or renamed.
 * Changes nothing; fails (ASSET_NOT_FOUND for an asset nobody has) before anything is applied.
 */
export async function planPaste(
  doc: VectorDocument,
  held: ReadonlyMap<string, Uint8Array>,
  rawNodes: unknown[],
  pasted: PastedAsset[],
): Promise<PastePlan> {
  const decoded = new Map<string, Uint8Array>();
  for (const a of pasted) {
    if (a.data.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(a.data)) {
      throw new VectorError("INVALID_OPERATION", `asset ${a.id}: data is not valid base64`);
    }
    decoded.set(a.id, new Uint8Array(Buffer.from(a.data, "base64")));
  }
  const taken = documentIds(doc);
  const nodes: SceneNode[] = [];
  for (const raw of rawNodes) {
    let node = SceneNodeSchema.parse(raw);
    const ids: string[] = [];
    collectIds(node, ids);
    if (ids.some((i) => taken.has(i)) || new Set(ids).size !== ids.length) node = cloneWithNewIds(node);
    const fresh: string[] = [];
    collectIds(node, fresh);
    for (const i of fresh) taken.add(i);
    nodes.push(node);
  }

  const used = new Set<string>();
  for (const n of nodes) referencedAssets(n, used);
  const byId = new Map(pasted.map((a) => [a.id, a]));
  const assetPaths = new Set(Object.values(doc.assets).map((a) => a.path));
  const commands: Command[] = [];
  const bytes = new Map<string, Uint8Array>();
  const assetMap = new Map<string, string>();

  for (const id of used) {
    const source = byId.get(id);
    if (!source) {
      if (hasOwn(doc.assets, id)) continue;
      throw new CommandError("ASSET_NOT_FOUND", id);
    }
    const data = decoded.get(id)!;
    const existing = hasOwn(doc.assets, id) ? held.get(id) : undefined;
    if (existing && sameBytes(existing, data)) {
      assetMap.set(id, id);
      continue;
    }
    const ext = EXTENSIONS[source.mime];
    if (!ext) throw new VectorError("INVALID_OPERATION", `unsupported asset mime: ${source.mime}`);
    if (source.kind === "pdf") {
      const { pdfInfo } = await import("./pdf/pdf");
      await pdfInfo(data);
    } else {
      if (sniffImage(data).mime !== source.mime) throw new VectorError("INVALID_IMAGE", `bytes are not ${source.mime}`);
      await imageSize(data);
    }
    let finalId = id;
    if (hasOwn(doc.assets, finalId) || bytes.has(finalId)) {
      do finalId = newId();
      while (hasOwn(doc.assets, finalId) || bytes.has(finalId));
    }
    let path = `assets/${finalId}.${ext}`;
    while (assetPaths.has(path)) path = `assets/${newId()}.${ext}`;
    assetPaths.add(path);
    const asset: Asset = { id: finalId, kind: source.kind, mime: source.mime, path, name: source.name };
    if (source.width !== undefined) asset.width = source.width;
    if (source.height !== undefined) asset.height = source.height;
    commands.push({ type: "addAsset", asset });
    bytes.set(finalId, data);
    assetMap.set(id, finalId);
  }

  return { nodes: nodes.map((n) => remapAssets(n, assetMap)), commands, bytes, assetMap: Object.fromEntries(assetMap) };
}
