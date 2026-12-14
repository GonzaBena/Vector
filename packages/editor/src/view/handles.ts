import { applyToPoint, type Box, type Handle, type Matrix, type Point } from "@vector/core";
import { mmShort } from "./format";
import type { Viewport } from "./viewport";

/** A selection's box in its own frame and the matrix to the page (`selectionBox` without the angle). */
export type Frame = { box: Box; matrix: Matrix };

/** Handle squares, CSS px. */
export const HANDLE_PX = 7;
/** The rotation circle: its distance above the `n` handle and its radius, CSS px. */
export const ROTATE_GAP_PX = 20;
export const ROTATE_RADIUS_PX = 4;

/** Corners first: where handles overlap (a tiny or flat box), the corner wins. */
const HANDLES: [Handle, number, number][] = [
  ["nw", 0, 0],
  ["ne", 1, 0],
  ["se", 1, 1],
  ["sw", 0, 1],
  ["n", 0.5, 0],
  ["e", 1, 0.5],
  ["s", 0.5, 1],
  ["w", 0, 0.5],
];

export type FrameGeometry = {
  /** The box's corners on screen (nw, ne, se, sw). */
  corners: [Point, Point, Point, Point];
  handles: { handle: Handle; at: Point }[];
  /** The rotation circle's center on screen. */
  rotate: Point;
  /** The `n` handle (where the line to the rotation circle starts). */
  top: Point;
  /** The angle of the box's x axis on screen, radians. */
  angle: number;
};

/** Where a frame's outline, handles and rotation circle are on screen (constant size at any zoom). */
export function frameGeometry(f: Frame, viewport: Viewport): FrameGeometry {
  const at = (u: number, v: number) =>
    viewport.toScreen(applyToPoint(f.matrix, { x: f.box.x + u * f.box.width, y: f.box.y + v * f.box.height }));
  const handles = HANDLES.map(([handle, u, v]) => ({ handle, at: at(u, v) }));
  const top = at(0.5, 0);
  const m = f.matrix;
  // Up is against the box's y axis; a degenerate matrix falls back to the screen's up.
  const len = Math.hypot(m[2], m[3]);
  const up = len > 0 ? { x: -m[2] / len, y: -m[3] / len } : { x: 0, y: -1 };
  return {
    corners: [at(0, 0), at(1, 0), at(1, 1), at(0, 1)],
    handles,
    rotate: { x: top.x + up.x * ROTATE_GAP_PX, y: top.y + up.y * ROTATE_GAP_PX },
    top,
    angle: Math.atan2(m[1], m[0]),
  };
}

/** The handle (or the rotation circle) under the screen point `p`, with a couple of px to spare. */
export function handleAt(g: FrameGeometry, p: Point): Handle | "rotate" | null {
  const reach = HANDLE_PX / 2 + 2;
  for (const h of g.handles) if (Math.abs(p.x - h.at.x) <= reach && Math.abs(p.y - h.at.y) <= reach) return h.handle;
  if (Math.hypot(p.x - g.rotate.x, p.y - g.rotate.y) <= ROTATE_RADIUS_PX + 3) return "rotate";
  return null;
}

/** The frame's size on the page, mm (its box scaled by the matrix' axes). */
export function frameSize(f: Frame): { width: number; height: number } {
  const m = f.matrix;
  return { width: f.box.width * Math.hypot(m[0], m[1]), height: f.box.height * Math.hypot(m[2], m[3]) };
}

/** `70 × 110 mm` */
export function sizeLabel(f: Frame): string {
  const s = frameSize(f);
  return `${mmShort(s.width)} × ${mmShort(s.height)} mm`;
}
