import type { Box, Point } from "@vector/core";

/** 100 % zoom is real size: 96 CSS px per inch. */
export const PX_PER_MM = 96 / 25.4;
export const MIN_ZOOM = 0.02;
export const MAX_ZOOM = 64;

const clampZoom = (z: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));

/** Zoom levels of Acercar / Alejar (fractions of 100 %). */
const PRESETS = [
  0.02, 0.03, 0.05, 0.08, 0.12, 0.16, 0.25, 1 / 3, 0.5, 2 / 3, 1, 1.5, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48, 64,
];

/** The next preset zoom above (`dir` 1) or below (`dir` −1) `z`, within the limits. */
export function zoomStep(z: number, dir: 1 | -1): number {
  const eps = 1e-6;
  if (dir > 0) return PRESETS.find((p) => p > z * (1 + eps)) ?? MAX_ZOOM;
  return PRESETS.findLast((p) => p < z * (1 - eps)) ?? MIN_ZOOM;
}

/**
 * Zoom multiplier for a Ctrl/Cmd+wheel or trackpad-pinch `deltaY` (in CSS px).
 * Trackpad pinches deliver small per-frame deltas (~1–15 px), so a 0.008 rate keeps pinching
 * responsive, while clamping each event to ±35 px keeps discrete mouse-wheel notches smooth
 * (~1.32× per notch) and strictly monotonic.
 */
export function wheelZoomFactor(dy: number): number {
  const clamped = Math.max(-35, Math.min(35, dy));
  return Math.exp(-clamped * 0.008);
}

type Size = { width: number; height: number };

/**
 * The canvas' view of the page: `zoom` (1 = 100 %) and the pan, the screen position (CSS px,
 * relative to the canvas) of the page's origin. Page coordinates are mm. `width`/`height` are the
 * canvas' size in CSS px, kept current by the canvas. Every change through a method notifies the
 * listeners; writing the fields directly does not.
 */
export class Viewport {
  zoom = 1;
  panX = 0;
  panY = 0;
  width = 0;
  height = 0;
  private readonly listeners = new Set<() => void>();

  pxPerMm(): number {
    return this.zoom * PX_PER_MM;
  }

  toScreen(p: Point): Point {
    const k = this.pxPerMm();
    return { x: this.panX + p.x * k, y: this.panY + p.y * k };
  }

  toPage(p: Point): Point {
    const k = this.pxPerMm();
    return { x: (p.x - this.panX) / k, y: (p.y - this.panY) / k };
  }

  /** Multiplies the zoom by `factor`, keeping the page point under `screen` where it is. */
  zoomAt(screen: Point, factor: number): void {
    this.setZoom(this.zoom * factor, screen);
  }

  /** Sets the zoom (clamped to [0.02, 64]), keeping the page point under `center` where it is. */
  setZoom(z: number, center: Point): void {
    const page = this.toPage(center);
    this.zoom = clampZoom(z);
    const k = this.pxPerMm();
    this.panX = center.x - page.x * k;
    this.panY = center.y - page.y * k;
    this.changed();
  }

  panBy(dx: number, dy: number): void {
    this.panX += dx;
    this.panY += dy;
    this.changed();
  }

  /** Fits the whole page in `view`, `margin` px from the edges, centered. */
  fit(page: Size, view: Size = this, margin = 40): void {
    this.fitRect({ x: 0, y: 0, width: page.width, height: page.height }, view, margin);
  }

  /** Fits `rect` (page mm) in `view`, `margin` px from the edges, centered. */
  fitRect(rect: Box, view: Size = this, margin = 40): void {
    this.restore(this.framing(rect, view, margin));
  }

  /** The zoom and pan of `fitRect`, without applying them. */
  framing(rect: Box, view: Size = this, margin = 40): { zoom: number; panX: number; panY: number } {
    const room = (n: number) => Math.max(0, n - 2 * margin);
    const zooms: number[] = [];
    if (rect.width > 0) zooms.push(room(view.width) / (rect.width * PX_PER_MM));
    if (rect.height > 0) zooms.push(room(view.height) / (rect.height * PX_PER_MM));
    const zoom = clampZoom(zooms.length > 0 ? Math.min(...zooms) : 1);
    const k = zoom * PX_PER_MM;
    return { zoom, panX: (view.width - rect.width * k) / 2 - rect.x * k, panY: (view.height - rect.height * k) / 2 - rect.y * k };
  }

  setSize(width: number, height: number): void {
    this.width = width;
    this.height = height;
    this.changed();
  }

  /** Restores a saved camera (`zoom`, `panX`, `panY`) when switching back to an open document tab. */
  restore(cam: { zoom: number; panX: number; panY: number }): void {
    this.zoom = clampZoom(cam.zoom);
    this.panX = cam.panX;
    this.panY = cam.panY;
    this.changed();
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  }

  private changed(): void {
    for (const fn of [...this.listeners]) fn();
  }
}
