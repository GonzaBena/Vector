import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from "fflate";
import { isValidAssetPath } from "../model/asset-path";
import { newId } from "../model/id";
import { DocumentSchema } from "../model/schema";
import type { VectorDocument } from "../model/types";
import { CURRENT_FORMAT_VERSION, migrate } from "./migrations";

export type VctErrorCode =
  | "NOT_A_ZIP"
  | "MISSING_DOCUMENT"
  | "INVALID_JSON"
  | "INVALID_DOCUMENT"
  | "MISSING_ASSET"
  | "UNSUPPORTED_VERSION";

export class VctError extends Error {
  readonly code: VctErrorCode;
  readonly detail?: string;
  constructor(code: VctErrorCode, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "VctError";
    this.code = code;
    if (detail !== undefined) this.detail = detail;
  }
}

export type VctFile = {
  document: VectorDocument;
  /** Bytes by asset id. */
  assets: Map<string, Uint8Array>;
  preview?: Uint8Array;
};

const STORED = new Set(["image/png", "image/jpeg", "application/pdf"]);

function parseDocument(raw: unknown): VectorDocument {
  const r = DocumentSchema.safeParse(raw);
  if (!r.success) throw new VctError("INVALID_DOCUMENT", r.error.message);
  return r.data;
}

function checkAssetPaths(doc: VectorDocument): void {
  const seen = new Set<string>();
  for (const asset of Object.values(doc.assets)) {
    if (!isValidAssetPath(asset.path) || seen.has(asset.path)) {
      throw new VctError("INVALID_DOCUMENT", `invalid or duplicate asset path: ${asset.path}`);
    }
    seen.add(asset.path);
  }
}

export function writeVct(file: VctFile): Uint8Array {
  const doc = parseDocument(file.document);
  checkAssetPaths(doc);
  const entries = Object.values(doc.assets).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const zip: Zippable = { "document.json": strToU8(JSON.stringify(doc, null, 2)) };
  for (const asset of entries) {
    const bytes = file.assets.get(asset.id);
    if (!bytes) throw new VctError("MISSING_ASSET", asset.id);
    zip[asset.path] = STORED.has(asset.mime) ? [bytes, { level: 0 }] : bytes;
  }
  if (file.preview) zip["preview.png"] = [file.preview, { level: 0 }];
  return zipSync(zip);
}

export function readVct(bytes: Uint8Array): VctFile {
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(bytes);
  } catch (e) {
    throw new VctError("NOT_A_ZIP", e instanceof Error ? e.message : String(e));
  }
  if (Object.keys(entries).length === 0) throw new VctError("NOT_A_ZIP", "empty archive");
  const docBytes = entries["document.json"];
  if (!docBytes) throw new VctError("MISSING_DOCUMENT");
  let json: unknown;
  try {
    json = JSON.parse(strFromU8(docBytes));
  } catch (e) {
    throw new VctError("INVALID_JSON", e instanceof Error ? e.message : String(e));
  }
  if (typeof json !== "object" || json === null || Array.isArray(json)) {
    throw new VctError("INVALID_DOCUMENT", "document.json is not an object");
  }
  const raw = json as Record<string, unknown>;
  const v = raw.formatVersion;
  if (typeof v !== "number" || !Number.isFinite(v)) {
    throw new VctError("UNSUPPORTED_VERSION", `formatVersion is ${JSON.stringify(v) ?? "missing"}`);
  }
  if (v > CURRENT_FORMAT_VERSION) {
    throw new VctError("UNSUPPORTED_VERSION", `file version ${v} is newer than ${CURRENT_FORMAT_VERSION}`);
  }
  const document = parseDocument(migrate(raw));
  checkAssetPaths(document);
  const assets = new Map<string, Uint8Array>();
  for (const asset of Object.values(document.assets)) {
    const data = entries[asset.path];
    if (!data) throw new VctError("MISSING_ASSET", asset.id);
    assets.set(asset.id, data);
  }
  const preview = entries["preview.png"];
  return preview ? { document, assets, preview } : { document, assets };
}

export function newFromTemplate(file: VctFile, name?: string): VctFile {
  const document = JSON.parse(JSON.stringify(file.document)) as VectorDocument;
  document.id = newId();
  document.isTemplate = false;
  document.name = name ?? "Sin título";
  return { document, assets: new Map(file.assets) };
}
