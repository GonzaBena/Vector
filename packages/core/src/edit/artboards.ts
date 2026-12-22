import type { Command } from "../commands/types";
import { newId } from "../model/id";
import { nodeBounds, type Box } from "../geometry/bounds";
import type { Artboard, TextNode, VectorDocument } from "../model/types";

/** Space left between a new artboard and the rightmost existing one (mm). */
export const ARTBOARD_GAP_MM = 20;

/** "Mesa N" with the smallest N not already used as an artboard name. */
export function nextArtboardName(doc: VectorDocument): string {
  const names = new Set(doc.artboards.map((a) => a.name));
  for (let n = doc.artboards.length + 1; ; n++) if (!names.has(`Mesa ${n}`)) return `Mesa ${n}`;
}

/**
 * Commands to add an artboard. Without a position it goes to the right of the rightmost artboard,
 * top-aligned with the first one; without a size it copies the page's.
 */
export function addArtboardCommands(
  doc: VectorDocument,
  opts: { id?: string; name?: string; x?: number; y?: number; width?: number; height?: number } = {},
): Command[] {
  const width = opts.width ?? doc.page.width;
  const height = opts.height ?? doc.page.height;
  if (!(width > 0) || !(height > 0) || !Number.isFinite(width) || !Number.isFinite(height)) return [];
  const right = Math.max(...doc.artboards.map((a) => a.x + a.width));
  const artboard: Artboard = {
    id: opts.id ?? newId(),
    name: opts.name ?? nextArtboardName(doc),
    x: opts.x ?? right + ARTBOARD_GAP_MM,
    y: opts.y ?? 0,
    width,
    height,
  };
  if (!Number.isFinite(artboard.x) || !Number.isFinite(artboard.y)) return [];
  return [{ type: "addArtboard", artboard }];
}

/**
 * Commands to remove an artboard (the artwork under it stays on the canvas). The last one can't be
 * removed. Removing the first one makes the next artboard the page: the first keeps its id but takes
 * the next one's name and size, and everything is shifted so that artboard sits at (0, 0).
 */
export function removeArtboardCommands(doc: VectorDocument, id: string): Command[] {
  const i = doc.artboards.findIndex((a) => a.id === id);
  if (i < 0 || doc.artboards.length < 2) return [];
  if (i > 0) return [{ type: "removeArtboard", id }];

  const first = doc.artboards[0]!;
  const next = doc.artboards[1]!;
  const dx = -next.x;
  const dy = -next.y;
  const cmds: Command[] = [
    // The first artboard becomes the next one (still at the origin, so every step stays valid)…
    { type: "updateArtboard", id: first.id, patch: { name: next.name, width: next.width, height: next.height } },
  ];
  // …the rest of the canvas moves so the next artboard's place is the origin…
  for (const a of doc.artboards.slice(2)) cmds.push({ type: "updateArtboard", id: a.id, patch: { x: a.x + dx, y: a.y + dy } });
  for (const layer of doc.layers) {
    for (const node of layer.children) {
      const t = node.transform;
      cmds.push({ type: "updateNode", id: node.id, patch: { transform: { x: t.x + dx, y: t.y + dy } } });
    }
  }
  // …and the next artboard, now redundant, goes.
  cmds.push({ type: "removeArtboard", id: next.id });
  return cmds;
}

/** The artboard's rectangle (mm). */
export const artboardBox = (a: Artboard): Box => ({ x: a.x, y: a.y, width: a.width, height: a.height });

/** The smallest rectangle holding every artboard (mm): what "fit the whole document" shows. */
export function artboardsBounds(doc: VectorDocument): Box {
  const x0 = Math.min(...doc.artboards.map((a) => a.x));
  const y0 = Math.min(...doc.artboards.map((a) => a.y));
  const x1 = Math.max(...doc.artboards.map((a) => a.x + a.width));
  const y1 = Math.max(...doc.artboards.map((a) => a.y + a.height));
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/** The topmost artboard under `p` (later ones are drawn over earlier ones), or `null`. */
export function artboardAt(doc: VectorDocument, p: { x: number; y: number }): Artboard | null {
  for (let i = doc.artboards.length - 1; i >= 0; i--) {
    const a = doc.artboards[i]!;
    if (p.x >= a.x && p.x <= a.x + a.width && p.y >= a.y && p.y <= a.y + a.height) return a;
  }
  return null;
}

/**
 * Commands to move artboard `id` to `(x, y)`. With `withContent` (default) the top-level nodes whose
 * bounding box center lies inside the artboard travel with it. The first artboard (the page) is
 * anchored at the origin and doesn't move.
 */
export function moveArtboardCommands(
  doc: VectorDocument,
  id: string,
  x: number,
  y: number,
  opts: { withContent?: boolean; measureText?: (n: TextNode) => Box } = {},
): Command[] {
  const i = doc.artboards.findIndex((a) => a.id === id);
  if (i <= 0 || !Number.isFinite(x) || !Number.isFinite(y)) return [];
  const a = doc.artboards[i]!;
  const dx = x - a.x;
  const dy = y - a.y;
  if (dx === 0 && dy === 0) return [];
  const cmds: Command[] = [{ type: "updateArtboard", id, patch: { x, y } }];
  if (opts.withContent === false) return cmds;
  for (const layer of doc.layers) {
    for (const node of layer.children) {
      const b = nodeBounds(doc, node.id, opts.measureText);
      if (!b) continue;
      const cx = b.x + b.width / 2;
      const cy = b.y + b.height / 2;
      if (cx < a.x || cx > a.x + a.width || cy < a.y || cy > a.y + a.height) continue;
      const t = node.transform;
      cmds.push({ type: "updateNode", id: node.id, patch: { transform: { x: t.x + dx, y: t.y + dy } } });
    }
  }
  return cmds;
}
