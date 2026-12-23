import type { Box, Point } from "@vector/core";

/** Where the floating toolbar goes. Pure: everything is in CSS px of the canvas stage. */

export type Size = { width: number; height: number };
export type Placement = { left: number; top: number; side: "below" | "above" | "inside" | "pinned" };

/** Between the selection's box and the bar. */
const GAP = 12;
/** Between the bar and the stage's edges. */
const MARGIN = 8;

/** `v` within the margins of a stage `room` long; the start wins when the bar does not fit. */
const within = (v: number, length: number, room: number): number =>
  Math.max(MARGIN, Math.min(v, room - length - MARGIN));

/**
 * Centered below `target`; above it when there is no room, and at the bottom of the stage when
 * there is none on either side. A pinned bar stays at `pin`, brought back inside the stage. Null:
 * `target` is out of view, so there is nothing to follow.
 */
export function placeBar(target: Box, bar: Size, stage: Size, pin: Point | null): Placement | null {
  if (pin !== null) {
    return { left: within(pin.x, bar.width, stage.width), top: within(pin.y, bar.height, stage.height), side: "pinned" };
  }
  const right = target.x + target.width;
  const bottom = target.y + target.height;
  if (right < 0 || bottom < 0 || target.x > stage.width || target.y > stage.height) return null;
  const left = within(target.x + target.width / 2 - bar.width / 2, bar.width, stage.width);
  const below = bottom + GAP;
  if (below + bar.height + MARGIN <= stage.height) return { left, top: Math.max(MARGIN, below), side: "below" };
  const above = target.y - GAP - bar.height;
  if (above >= MARGIN) return { left, top: above, side: "above" };
  return { left, top: within(Infinity, bar.height, stage.height), side: "inside" };
}

/** How many of `widths`, from the first, fit in `available` px next to the "more" button. */
export function fitCount(widths: readonly number[], moreWidth: number, available: number): number {
  let used = moreWidth;
  let n = 0;
  for (const w of widths) {
    used += w;
    if (used > available) break;
    n++;
  }
  return n;
}
