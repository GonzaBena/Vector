import {
  emptySnapVisuals,
  snapBox,
  snapMove,
  snapPoint,
  snapTargets,
  type Box,
  type Guide,
  type Point,
  type SnapBoxResult,
  type SnapLines,
  type SnapMoveResult,
  type SnapPointResult,
  type SnapSource,
  type SnapVisuals,
  type VectorDocument,
} from "@vector/core";
import type { MeasureText } from "../tools/types";
import type { ViewSnapshot } from "../view/view-state";
import type { Viewport } from "../view/viewport";

/** The grid's step, mm. */
export const GRID_MM = 5;
/** How close (screen px) something must be to pull magnetically. */
export const SNAP_PX = 8;

export function hasSnapVisuals(v: SnapVisuals | undefined): v is SnapVisuals {
  if (!v) return false;
  return (
    v.fullGuides.length > 0 ||
    v.segments.length > 0 ||
    v.markers.length > 0 ||
    v.spacings.length > 0 ||
    v.centers.length > 0
  );
}

/**
 * Snapping for one gesture: the targets (the page's edges and center, visible ruler guides,
 * object edges/centers, boxes for equal spacing, and real geometric corners/midpoints/edges —
 * including children inside groups and rotated shapes) are computed once on creation.
 * Tolerance is `SNAP_PX` screen px at the viewport of that moment. Nothing snaps when both
 * `view.snap` and `view.snapGrid` are off or Ctrl/Cmd is held; objects/page/guides pull when
 * `view.snap` is on, and the grid pulls independently when `view.snapGrid` is on (with no guide).
 */
export class Snapper {
  private readonly targets: SnapLines;
  private readonly tol: number;
  private readonly grid: number | undefined;
  private readonly on: boolean;

  constructor(doc: VectorDocument, exclude: string[], viewport: Viewport, view: ViewSnapshot, measureText: MeasureText, scope: string | null = null) {
    this.on = view.snap || view.snapGrid;
    this.targets = view.snap ? snapTargets(doc, exclude, measureText, scope, { includeGuides: view.guides }) : { x: [], y: [] };
    this.tol = SNAP_PX / viewport.pxPerMm();
    this.grid = view.snapGrid ? (view.prefs?.gridMm ?? GRID_MM) : undefined;
  }

  point(p: Point, e: { ctrl: boolean }): SnapPointResult {
    if (e.ctrl || !this.on) return { p, guides: [] };
    return snapPoint(p, this.targets, this.tol, this.grid);
  }

  box(b: Box, e: { ctrl: boolean }): SnapBoxResult {
    if (e.ctrl || !this.on) return { dx: 0, dy: 0, guides: [] };
    return snapBox(b, this.targets, this.tol, this.grid);
  }

  move(
    source: SnapSource,
    dx: number,
    dy: number,
    e: { ctrl: boolean },
    lock?: { lockX?: boolean; lockY?: boolean },
  ): SnapMoveResult {
    if (e.ctrl || !this.on) return { dx: 0, dy: 0, guides: [], visuals: emptySnapVisuals() };
    return snapMove(source, dx, dy, this.targets, this.tol, {
      grid: this.grid,
      lockX: lock?.lockX,
      lockY: lock?.lockY,
    });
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
