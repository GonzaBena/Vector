import type { Command } from "../commands/types";
import { nodeBounds, type Box } from "../geometry/bounds";
import type { TextNode, VectorDocument } from "../model/types";

export const PAGE_ANCHORS = ["nw", "n", "ne", "w", "center", "e", "sw", "s", "se"] as const;
export type PageAnchor = (typeof PAGE_ANCHORS)[number];

const EPS = 1e-9;

/** Minimum page side in mm for interactive resizes and fit-to-content. */
export const MIN_PAGE_MM = 1;

const ANCHOR_XY: Record<PageAnchor, [number, number]> = {
  nw: [0, 0],
  n: [0.5, 0],
  ne: [1, 0],
  w: [0, 0.5],
  center: [0.5, 0.5],
  e: [1, 0.5],
  sw: [0, 1],
  s: [0.5, 1],
  se: [1, 1],
};

/**
 * Commands to change the document's page to `rect` (in current page mm).
 *
 * Because a document's page always lives at `(0, 0)..(width, height)`, a non-zero `(rect.x, rect.y)`
 * translates every top-level node across every layer (including locked and hidden ones, so traced
 * PDF references and hidden layers never drift out of alignment with the artwork) by `(-rect.x, -rect.y)`.
 * Returns `[]` when the page and all nodes would remain unchanged.
 */
export function resizePageRectCommands(
  doc: VectorDocument,
  rect: { x: number; y: number; width: number; height: number },
): Command[] {
  const { width, height, x, y } = rect;
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return [];
  if (!Number.isFinite(x) || !Number.isFinite(y)) return [];
  const dx = -x;
  const dy = -y;
  const sameSize = Math.abs(width - doc.page.width) < EPS && Math.abs(height - doc.page.height) < EPS;
  const sameOrigin = Math.abs(dx) < EPS && Math.abs(dy) < EPS;
  if (sameSize && sameOrigin) return [];

  const cmds: Command[] = [];
  if (!sameSize) {
    cmds.push({ type: "updateDocument", patch: { page: { width, height } } });
  }
  if (!sameOrigin) {
    // The other artboards live in the same space as the nodes: they move with them.
    for (const a of doc.artboards.slice(1)) {
      cmds.push({ type: "updateArtboard", id: a.id, patch: { x: a.x + dx, y: a.y + dy } });
    }
    for (const layer of doc.layers) {
      for (const node of layer.children) {
        const t = node.transform;
        cmds.push({
          type: "updateNode",
          id: node.id,
          patch: { transform: { x: t.x + dx, y: t.y + dy } },
        });
      }
    }
  }
  return cmds;
}

/**
 * Commands to resize the document's page to `width × height` (mm), keeping the point indicated by
 * `anchor` fixed relative to the artwork.
 */
export function resizePageAnchorCommands(
  doc: VectorDocument,
  width: number,
  height: number,
  anchor: PageAnchor = "nw",
): Command[] {
  const [ax, ay] = ANCHOR_XY[anchor];
  const x = (doc.page.width - width) * ax;
  const y = (doc.page.height - height) * ay;
  return resizePageRectCommands(doc, { x, y, width, height });
}

/**
 * Union of the page-space bounds of every visible top-level object in every visible layer.
 * Returns `null` when there is no visible artwork.
 */
export function contentBounds(doc: VectorDocument, measureText?: (n: TextNode) => Box): Box | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const layer of doc.layers) {
    if (!layer.visible) continue;
    for (const node of layer.children) {
      if (!node.visible) continue;
      const b = nodeBounds(doc, node.id, measureText);
      if (!b) continue;
      if (b.x < minX) minX = b.x;
      if (b.y < minY) minY = b.y;
      if (b.x + b.width > maxX) maxX = b.x + b.width;
      if (b.y + b.height > maxY) maxY = b.y + b.height;
    }
  }
  if (!Number.isFinite(minX)) return null;
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/**
 * Commands to fit the document's page to the visible artwork's bounds (plus optional uniform `margin` in mm).
 */
export function fitPageToContentCommands(
  doc: VectorDocument,
  opts: { margin?: number; measureText?: (n: TextNode) => Box } = {},
): Command[] {
  const b = contentBounds(doc, opts.measureText);
  if (b === null) return [];
  const m = Math.max(0, opts.margin ?? 0);
  const rawW = b.width + 2 * m;
  const rawH = b.height + 2 * m;
  const width = Math.max(MIN_PAGE_MM, rawW);
  const height = Math.max(MIN_PAGE_MM, rawH);
  const x = b.x - m - (width - rawW) / 2;
  const y = b.y - m - (height - rawH) / 2;
  return resizePageRectCommands(doc, { x, y, width, height });
}
