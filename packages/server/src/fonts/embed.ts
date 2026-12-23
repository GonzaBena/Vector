import { readFile } from "node:fs/promises";
import { basename, extname } from "node:path";
import { FontLibrary, newId, type Asset, type Command, type SceneNode, type VctFile } from "@vector/core";
import { VectorError } from "../protocol";
import type { SystemFonts } from "./system";

type TextFont = { family: string; weight: number; style: "normal" | "italic" };

export function fontLibraryFor(file: VctFile): FontLibrary {
  const lib = new FontLibrary();
  for (const asset of Object.values(file.document.assets)) {
    const bytes = file.assets.get(asset.id);
    if (asset.kind === "font" && bytes) lib.add(asset.id, bytes);
  }
  return lib;
}

function collectFonts(nodes: SceneNode[], out: TextFont[]): void {
  for (const n of nodes) {
    if (n.type === "text") out.push({ family: n.font.family, weight: n.font.weight, style: n.font.style });
    else if (n.type === "group") collectFonts(n.children, out);
  }
}

type Face = TextFont;

/**
 * A text node is covered only when an embedded font has exactly the same family, weight and style
 * (as parsed from the font bytes, the way renderPng/FontLibrary sees them; family compared with
 * strict ===, as FontLibrary.match does). Otherwise the system index is asked:
 * - a system file whose parsed face is not embedded yet and not added in this run is embedded;
 * - no system match but the family is embedded: covered (the renderer falls back to the nearest face);
 * - family neither embedded nor on the system: FONT_NOT_FOUND.
 */
export async function ensureFontAssets(
  file: VctFile,
  fonts: SystemFonts,
): Promise<{ commands: Command[]; assets: Map<string, Uint8Array> }> {
  const faces: Face[] = [];
  const probe = new FontLibrary();
  for (const asset of Object.values(file.document.assets)) {
    const bytes = file.assets.get(asset.id);
    if (asset.kind !== "font" || !bytes) continue;
    const { family, weight, style } = probe.add(asset.id, bytes);
    faces.push({ family, weight, style });
  }
  const has = (f: Face) => faces.some((x) => x.family === f.family && x.weight === f.weight && x.style === f.style);

  const wanted: TextFont[] = [];
  for (const layer of file.document.layers) collectFonts(layer.children, wanted);
  if (wanted.length > 0) await fonts.ready();

  const commands: Command[] = [];
  const assets = new Map<string, Uint8Array>();
  const byPath = new Set<string>();
  const seenReq = new Set<string>();

  for (const f of wanted) {
    const req = JSON.stringify([f.family, f.weight, f.style]);
    if (seenReq.has(req)) continue;
    seenReq.add(req);
    if (has(f)) continue;

    const notFound = () => new VectorError("FONT_NOT_FOUND", `${f.family} ${f.weight} ${f.style}`);
    const entry = fonts.match(f.family, f.weight, f.style);
    if (!entry) {
      if (faces.some((x) => x.family === f.family)) continue;
      throw notFound();
    }
    if (byPath.has(entry.path)) continue;

    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await readFile(entry.path));
    } catch {
      throw notFound();
    }
    const id = newId();
    let parsed: Face;
    try {
      parsed = new FontLibrary().add(id, bytes);
    } catch {
      throw notFound();
    }
    // The file's own family is what FontLibrary.match sees; it must still be the requested one.
    if (parsed.family !== f.family) throw notFound();
    byPath.add(entry.path);
    if (has(parsed)) continue;

    const ext = extname(entry.path).toLowerCase() === ".otf" ? "otf" : "ttf";
    const asset: Asset = {
      id,
      kind: "font",
      mime: `font/${ext}`,
      path: `assets/${id}.${ext}`,
      name: basename(entry.path),
      family: parsed.family,
      weight: parsed.weight,
      style: parsed.style,
    };
    faces.push(parsed);
    commands.push({ type: "addAsset", asset });
    assets.set(id, bytes);
  }
  return { commands, assets };
}
