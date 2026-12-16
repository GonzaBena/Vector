import {
  snapBox,
  snapPoint,
  snapTargets,
  type Box,
  type Guide,
  type Point,
  type SnapLines,
  type VectorDocument,
} from "@vector/core";
import type { MeasureText } from "../tools/types";
import type { ViewSnapshot } from "../view/view-state";
import type { Viewport } from "../view/viewport";

/** The grid's step, mm. */
export const GRID_MM = 5;
/** How close (screen px) something must be to pull. */
const SNAP_PX = 5;

/**
 * Snapping for one gesture: the targets (the page's edges and center, and the edges and centers
 * of the objects not in `exclude`) are computed once, on creation. The tolerance is 5 screen px
 * at the viewport and view of that moment. Nothing snaps when the view's `snap` is off or Ctrl is
 * held; the grid pulls only when `grid` is on (and adds no guide).
 */
export class Snapper {
  private readonly targets: SnapLines;
  private readonly tol: number;
  private readonly grid: number | undefined;
  private readonly on: boolean;

  constructor(doc: VectorDocument, exclude: string[], viewport: Viewport, view: ViewSnapshot, measureText: MeasureText, scope: string | null = null) {
    this.on = view.snap;
    this.targets = view.snap ? snapTargets(doc, exclude, measureText, scope) : { x: [], y: [] };
    this.tol = SNAP_PX / viewport.pxPerMm();
    this.grid = view.grid ? (view.prefs?.gridMm ?? GRID_MM) : undefined;
  }

  point(p: Point, e: { ctrl: boolean }): { p: Point; guides: Guide[] } {
    if (e.ctrl || !this.on) return { p, guides: [] };
    return snapPoint(p, this.targets, this.tol, this.grid);
  }

  box(b: Box, e: { ctrl: boolean }): { dx: number; dy: number; guides: Guide[] } {
    if (e.ctrl || !this.on) return { dx: 0, dy: 0, guides: [] };
    return snapBox(b, this.targets, this.tol, this.grid);
  }
}

/** The guides the result really lands on: an edge or the center of `b` within 1e-6 mm of the guide. */
export function landedGuides(guides: Guide[], b: Box): Guide[] {
  const hit = (g: Guide) => {
    const start = g.axis === "x" ? b.x : b.y;
    const size = g.axis === "x" ? b.width : b.height;
    return [start, start + size / 2, start + size].some((v) => Math.abs(v - g.at) < 1e-6);
  };
  return guides.filter(hit);
}
