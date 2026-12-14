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

/**
 * A text node is covered exactly when `FontLibrary.match` (built from the file's font assets) returns a
 * font of the requested family: same family is enough; weight/style fall back to the nearest embedded one.
 * Coverage is judged against the file as it is now, so a Bold and a Regular request for one family
 * each get their own file.
 */
export async function ensureFontAssets(
  file: VctFile,
  fonts: SystemFonts,
): Promise<{ commands: Command[]; assets: Map<string, Uint8Array> }> {
  const lib = fontLibraryFor(file);
  const wanted: TextFont[] = [];
  for (const layer of file.document.layers) collectFonts(layer.children, wanted);

  const commands: Command[] = [];
  const assets = new Map<string, Uint8Array>();
  const byPath = new Set<string>();
  const seenReq = new Set<string>();

  for (const f of wanted) {
    const req = JSON.stringify([f.family, f.weight, f.style]);
    if (seenReq.has(req)) continue;
    seenReq.add(req);

    const covered = lib.families().includes(f.family);
    if (covered) continue;

    const notFound = () => new VectorError("FONT_NOT_FOUND", `${f.family} ${f.weight} ${f.style}`);
    const entry = fonts.match(f.family, f.weight, f.style);
    if (!entry || byPath.has(entry.path)) {
      if (!entry) throw notFound();
      continue;
    }

    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await readFile(entry.path));
    } catch {
      throw notFound();
    }
    const id = newId();
    let parsed: { family: string; weight: number; style: "normal" | "italic" };
    try {
      parsed = new FontLibrary().add(id, bytes);
    } catch {
      throw notFound();
    }
    // The file's own family is what FontLibrary.match sees; it must still be the requested one.
    if (parsed.family !== f.family) throw notFound();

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
    byPath.add(entry.path);
    commands.push({ type: "addAsset", asset });
    assets.set(id, bytes);
  }
  return { commands, assets };
}
