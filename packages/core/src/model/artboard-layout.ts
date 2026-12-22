import type { Artboard } from "./types";
import { newId } from "./id";

export const MAX_ARTBOARDS = 64;
/** Default space between artboards when laid out together (mm). */
export const DEFAULT_ARTBOARD_GAP_MM = 20;

export type ArtboardLayoutSpec = {
  /** How many artboards (1…{@link MAX_ARTBOARDS}). */
  count: number;
  /** Per row; default: all in one row. */
  columns?: number;
  /** Space between neighbours, mm (default {@link DEFAULT_ARTBOARD_GAP_MM}). */
  gap?: number;
};

/** Columns for a roughly square grid of `count` cells. */
export const gridColumns = (count: number): number => Math.max(1, Math.ceil(Math.sqrt(count)));

/**
 * `count` equal artboards, "Mesa 1"…"Mesa N", filled row by row from (0, 0). The first one is the
 * page; the rest follow at `width + gap` / `height + gap` steps.
 */
export function layoutArtboards(width: number, height: number, spec: ArtboardLayoutSpec): Artboard[] {
  const count = Math.min(MAX_ARTBOARDS, Math.max(1, Math.floor(spec.count)));
  const columns = Math.min(count, Math.max(1, Math.floor(spec.columns ?? count)));
  const gap = Math.max(0, spec.gap ?? DEFAULT_ARTBOARD_GAP_MM);
  return Array.from({ length: count }, (_, i) => ({
    id: newId(),
    name: `Mesa ${i + 1}`,
    x: (i % columns) * (width + gap),
    y: Math.floor(i / columns) * (height + gap),
    width,
    height,
  }));
}
