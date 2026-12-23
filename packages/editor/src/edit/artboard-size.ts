import { resizePageAnchorCommands, type Artboard, type Command, type PageAnchor, type VectorDocument } from "@vector/core";

/** The artboard being edited: the one with `id`, or the first (the page). */
export function activeArtboardOf(doc: VectorDocument, id: string | null | undefined): Artboard {
  return doc.artboards.find((a) => a.id === id) ?? doc.artboards[0]!;
}

const fx = (a: PageAnchor): number => (a === "nw" || a === "w" || a === "sw" ? 0 : a === "ne" || a === "e" || a === "se" ? 1 : 0.5);
const fy = (a: PageAnchor): number => (a === "nw" || a === "n" || a === "ne" ? 0 : a === "sw" || a === "s" || a === "se" ? 1 : 0.5);

/**
 * Commands to give artboard `id` a new size. The first artboard is the page: its artwork moves with the
 * anchor like before. Any other artboard just resizes, keeping the anchor point of its frame fixed (the
 * artwork stays where it is).
 */
export function resizeArtboardCommands(
  doc: VectorDocument,
  id: string,
  width: number,
  height: number,
  anchor: PageAnchor,
): Command[] {
  const a = doc.artboards.find((x) => x.id === id);
  if (!a || !(width > 0) || !(height > 0)) return [];
  if (a.id === doc.artboards[0]!.id) return resizePageAnchorCommands(doc, width, height, anchor);
  if (width === a.width && height === a.height) return [];
  return [
    {
      type: "updateArtboard",
      id,
      patch: { width, height, x: a.x + (a.width - width) * fx(anchor), y: a.y + (a.height - height) * fy(anchor) },
    },
  ];
}
