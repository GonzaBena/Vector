import type { Handle, Matrix } from "@vector/core";

/** The resize keywords by direction on screen, every 45° from 0° (pointing right; y down). */
const RESIZE = ["ew-resize", "nwse-resize", "ns-resize", "nesw-resize"] as const;

/** The resize cursor closest to the on-screen direction `deg` (degrees, y down): 45° sectors. */
export function resizeCursor(deg: number): string {
  const i = Math.round(deg / 45);
  return RESIZE[((i % 4) + 4) % 4]!;
}

/** A handle's outward direction in its box's frame: x right, y down. */
const DIRECTION: Record<Handle, [number, number]> = {
  nw: [-1, -1],
  n: [0, -1],
  ne: [1, -1],
  e: [1, 0],
  se: [1, 1],
  s: [0, 1],
  sw: [-1, 1],
  w: [-1, 0],
};

/** `[x, y]` scaled to length 1; a zero vector gives `fallback`. */
const unit = (x: number, y: number, fallback: [number, number]): [number, number] => {
  const len = Math.hypot(x, y);
  return len > 0 ? [x / len, y / len] : fallback;
};

/**
 * The resize cursor for `handle` of a selection whose frame goes to the page through `matrix`
 * (the viewport only scales and pans, so the page's directions are the screen's). Each of the
 * box's axes counts as length 1, so a stretched box keeps its corners on the diagonals; a mirrored
 * matrix puts the handle where it really is.
 */
export function handleCursor(handle: Handle, matrix: Matrix): string {
  const [u, v] = DIRECTION[handle];
  const ax = unit(matrix[0], matrix[1], [1, 0]);
  const ay = unit(matrix[2], matrix[3], [0, 1]);
  const x = u * ax[0] + v * ay[0];
  const y = u * ax[1] + v * ay[1];
  return resizeCursor((Math.atan2(y, x) * 180) / Math.PI);
}

/** A curved double arrow (24 px, white with a dark outline), hotspot at its center. */
const ROTATE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">' +
  '<g fill="none" stroke-linecap="round" stroke-linejoin="round">' +
  '<path d="M5.5 14.5A7 7 0 0 1 18.5 14.5" stroke="#1a1a1a" stroke-width="4.5"/>' +
  '<path d="M2.5 12.5 5.5 15.5 8.5 12.5M15.5 12.5 18.5 15.5 21.5 12.5" stroke="#1a1a1a" stroke-width="4.5"/>' +
  '<path d="M5.5 14.5A7 7 0 0 1 18.5 14.5" stroke="#fff" stroke-width="1.75"/>' +
  '<path d="M2.5 12.5 5.5 15.5 8.5 12.5M15.5 12.5 18.5 15.5 21.5 12.5" stroke="#fff" stroke-width="1.75"/>' +
  "</g></svg>";

/** The rotation circle's cursor; `crosshair` where SVG cursors aren't supported. */
export const ROTATE_CURSOR = `url("data:image/svg+xml,${encodeURIComponent(ROTATE_SVG)}") 12 12, crosshair`;

/** Pen nib + hollow circle (close path), hotspot at nib tip (4, 4). */
const PEN_CLOSE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">' +
  '<g fill="none" stroke-linecap="round" stroke-linejoin="round">' +
  '<path d="M4 4l4.5 11.5 3-3 3.5-1.5L4 4z" stroke="#1a1a1a" stroke-width="3.5" fill="#fff"/>' +
  '<path d="M4 4l4.5 11.5 3-3 3.5-1.5L4 4z" stroke="#1a1a1a" stroke-width="1.25" fill="#fff"/>' +
  '<circle cx="18" cy="18" r="3.5" stroke="#1a1a1a" stroke-width="3.2"/>' +
  '<circle cx="18" cy="18" r="3.5" stroke="#fff" stroke-width="1.6"/>' +
  "</g></svg>";

/** Pen nib + diagonal slash (continue open path), hotspot at nib tip (4, 4). */
const PEN_CONTINUE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">' +
  '<g fill="none" stroke-linecap="round" stroke-linejoin="round">' +
  '<path d="M4 4l4.5 11.5 3-3 3.5-1.5L4 4z" stroke="#1a1a1a" stroke-width="3.5" fill="#fff"/>' +
  '<path d="M4 4l4.5 11.5 3-3 3.5-1.5L4 4z" stroke="#1a1a1a" stroke-width="1.25" fill="#fff"/>' +
  '<path d="M15 20l5-5" stroke="#1a1a1a" stroke-width="3.2"/>' +
  '<path d="M15 20l5-5" stroke="#fff" stroke-width="1.6"/>' +
  "</g></svg>";

/** Cursor when hovering the initial node to close the pen path. */
export const PEN_CLOSE_CURSOR = `url("data:image/svg+xml,${encodeURIComponent(PEN_CLOSE_SVG)}") 4 4, crosshair`;

/** Cursor when hovering an open path endpoint to continue drawing it. */
export const PEN_CONTINUE_CURSOR = `url("data:image/svg+xml,${encodeURIComponent(PEN_CONTINUE_SVG)}") 4 4, crosshair`;
