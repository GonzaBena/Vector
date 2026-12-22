import type { Bleed, VectorDocument } from "../model/types";

export const NO_BLEED: Bleed = { top: 0, right: 0, bottom: 0, left: 0 };

/** Gap between the bleed edge and the start of a crop mark, and the mark's length (mm). */
export const MARK_GAP_MM = 1;
export const MARK_LENGTH_MM = 5;
export const MARK_WIDTH_PT = 0.25;

/** The document's bleed, or zero on every side when it has none. */
export const bleedOf = (doc: Pick<VectorDocument, "bleed">): Bleed => doc.bleed ?? NO_BLEED;

export type OutputMargins = {
  /** Bleed per side (mm). Zero when the export doesn't include it. */
  bleed: Bleed;
  /** Total margin per side (mm): bleed plus, with crop marks, the slug that holds them. */
  top: number;
  right: number;
  bottom: number;
  left: number;
  cropMarks: boolean;
};

/**
 * How far the exported area extends past the trim size (the page) on each side.
 * Without `includeBleed` everything is zero and the output is exactly the page.
 */
export function outputMargins(
  doc: Pick<VectorDocument, "bleed">,
  opts: { includeBleed?: boolean; cropMarks?: boolean },
): OutputMargins {
  const bleed = opts.includeBleed ? bleedOf(doc) : NO_BLEED;
  const cropMarks = opts.includeBleed === true && opts.cropMarks === true;
  const slug = cropMarks ? MARK_GAP_MM + MARK_LENGTH_MM : 0;
  return {
    bleed,
    top: bleed.top + slug,
    right: bleed.right + slug,
    bottom: bleed.bottom + slug,
    left: bleed.left + slug,
    cropMarks,
  };
}
