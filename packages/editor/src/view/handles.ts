import { applyToPoint, type Box, type Handle, type Matrix, type Point } from "@vector/core";
import { mmShort } from "./format";
import type { Viewport } from "./viewport";

/** A selection's box in its own frame and the matrix to the page (`selectionBox` without the angle). */
export type Frame = { box: Box; matrix: Matrix; /** Optional outward screen-px padding (used while editing text so handles never overlap letters). */ padPx?: number };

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
  const m = f.matrix;
  const pad = f.padPx ?? 0;
  const k = viewport.pxPerMm();
  const lenX = Math.hypot(m[0], m[1]) * k;
  const lenY = Math.hypot(m[2], m[3]) * k;
  const px = pad > 0 && lenX > 0 ? pad / lenX : 0;
  const py = pad > 0 && lenY > 0 ? pad / lenY : 0;
  const box: Box =
    px === 0 && py === 0
      ? f.box
      : { x: f.box.x - px, y: f.box.y - py, width: f.box.width + 2 * px, height: f.box.height + 2 * py };
  const at = (u: number, v: number) =>
    viewport.toScreen(applyToPoint(m, { x: box.x + u * box.width, y: box.y + v * box.height }));
  const handles = HANDLES.map(([handle, u, v]) => ({ handle, at: at(u, v) }));
  const top = at(0.5, 0);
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

/**
 * Whether the screen point `p` is inside the frame's outline (a quad, rotated or mirrored), or
 * within `pad` px of it: a flat box (a horizontal line's) has no inside but still has a reach.
 */
export function insideFrame(g: FrameGeometry, p: Point, pad: number): boolean {
  const c = g.corners;
  let pos = false;
  let neg = false;
  for (let i = 0; i < 4; i++) {
    const a = c[i]!;
    const b = c[(i + 1) % 4]!;
    const cross = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
    if (cross > 0) pos = true;
    if (cross < 0) neg = true;
  }
  // Strictly on one side of every edge (a flat or empty quad has no such side: only the reach counts).
  if (pos !== neg) return true;
  for (let i = 0; i < 4; i++) if (segmentDistance(p, c[i]!, c[(i + 1) % 4]!) <= pad) return true;
  return false;
}

function segmentDistance(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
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
