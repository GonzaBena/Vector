import {
  cmykToRgb,
  convertColor,
  createPath,
  defaultStyle,
  newId,
  toCssColor,
  type Color,
  type PathNode,
  type PathPoint,
  type Point,
  type VectorDocument,
} from "@vector/core";
import { execEdit } from "../edit/run-edit";
import type { ActivePaint } from "../view/view-state";
import { createCommands, pickTarget, targetOk, type Target } from "./shape";
import type { Tool, ToolContext, ToolPointer } from "./types";

const LOST_LAYER = "La capa se bloqueó, se ocultó o ya no existe";

function pointToSegmentDistSq(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-12) return (p.x - a.x) ** 2 + (p.y - a.y) ** 2;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  const cx = a.x + dx * t;
  const cy = a.y + dy * t;
  return (p.x - cx) ** 2 + (p.y - cy) ** 2;
}

/** Ramer-Douglas-Peucker polyline simplification (tolerance in mm). */
export function simplifyPolyline(points: readonly Point[], epsilon: number): Point[] {
  if (points.length <= 2 || epsilon <= 0) return points.map((p) => ({ x: p.x, y: p.y }));
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const eps2 = epsilon * epsilon;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length > 0) {
    const [start, end] = stack.pop()!;
    if (end - start <= 1) continue;
    const a = points[start]!;
    const b = points[end]!;
    let maxD2 = -1;
    let index = -1;
    for (let i = start + 1; i < end; i++) {
      const d2 = pointToSegmentDistSq(points[i]!, a, b);
      if (d2 > maxD2) {
        maxD2 = d2;
        index = i;
      }
    }
    if (maxD2 > eps2 && index > start) {
      keep[index] = 1;
      stack.push([start, index], [index, end]);
    }
  }
  const out: Point[] = [];
  for (let i = 0; i < points.length; i++) {
    if (keep[i]) out.push({ x: points[i]!.x, y: points[i]!.y });
  }
  return out;
}

/** Chaikin corner-cutting smoothing (preserves endpoints on open curves). */
export function smoothPolyline(points: readonly Point[], passes: number, closed = false): Point[] {
  let cur: Point[] = points.map((p) => ({ x: p.x, y: p.y }));
  for (let pass = 0; pass < passes; pass++) {
    if (cur.length < 3) break;
    const next: Point[] = [];
    if (closed) {
      const n = cur.length;
      for (let i = 0; i < n; i++) {
        const a = cur[i]!;
        const b = cur[(i + 1) % n]!;
        next.push(
          { x: 0.75 * a.x + 0.25 * b.x, y: 0.75 * a.y + 0.25 * b.y },
          { x: 0.25 * a.x + 0.75 * b.x, y: 0.25 * a.y + 0.75 * b.y },
        );
      }
    } else {
      next.push(cur[0]!);
      for (let i = 0; i < cur.length - 1; i++) {
        const a = cur[i]!;
        const b = cur[i + 1]!;
        next.push(
          { x: 0.75 * a.x + 0.25 * b.x, y: 0.75 * a.y + 0.25 * b.y },
          { x: 0.25 * a.x + 0.75 * b.x, y: 0.25 * a.y + 0.75 * b.y },
        );
      }
      next.push(cur[cur.length - 1]!);
    }
    cur = next;
  }
  return cur;
}

/**
 * Fits smooth cubic Bézier `PathPoint[]` through `points` using clamped Catmull-Rom tangents.
 * Handles are clamped to 45% of each adjacent chord length to prevent loops or overshoot.
 */
export function fitCubicPathPoints(points: readonly Point[], closed = false): PathPoint[] {
  const n = points.length;
  if (n === 0) return [];
  if (n === 1) {
    const p = points[0]!;
    return [{ x: p.x, y: p.y, in: null, out: null, kind: "corner" }];
  }
  if (n === 2 && !closed) {
    return [
      { x: points[0]!.x, y: points[0]!.y, in: null, out: null, kind: "corner" },
      { x: points[1]!.x, y: points[1]!.y, in: null, out: null, kind: "corner" },
    ];
  }

  const out: PathPoint[] = [];
  for (let i = 0; i < n; i++) {
    const cur = points[i]!;
    const hasPrev = closed || i > 0;
    const hasNext = closed || i < n - 1;
    const prev = hasPrev ? points[(i - 1 + n) % n]! : cur;
    const next = hasNext ? points[(i + 1) % n]! : cur;

    if (!hasPrev || !hasNext) {
      // Open endpoint: leave handle pointing gently toward neighbor if there are 3+ points.
      if (!hasPrev && hasNext) {
        const next2 = i + 2 < n ? points[i + 2]! : next;
        const dNext = Math.hypot(next.x - cur.x, next.y - cur.y);
        const tx = (next.x - cur.x) * 0.5 + (next.x - next2.x) * 0.1;
        const ty = (next.y - cur.y) * 0.5 + (next.y - next2.y) * 0.1;
        const tLen = Math.hypot(tx, ty);
        const hLen = Math.min(dNext * 0.33, tLen > 1e-6 ? dNext * 0.33 : 0);
        out.push({
          x: cur.x,
          y: cur.y,
          in: null,
          out: tLen > 1e-6 && hLen > 1e-4 ? { x: cur.x + (tx / tLen) * hLen, y: cur.y + (ty / tLen) * hLen } : null,
          kind: "corner",
        });
      } else {
        const prev2 = i - 2 >= 0 ? points[i - 2]! : prev;
        const dPrev = Math.hypot(cur.x - prev.x, cur.y - prev.y);
        const tx = (prev.x - cur.x) * 0.5 + (prev.x - prev2.x) * 0.1;
        const ty = (prev.y - cur.y) * 0.5 + (prev.y - prev2.y) * 0.1;
        const tLen = Math.hypot(tx, ty);
        const hLen = Math.min(dPrev * 0.33, tLen > 1e-6 ? dPrev * 0.33 : 0);
        out.push({
          x: cur.x,
          y: cur.y,
          in: tLen > 1e-6 && hLen > 1e-4 ? { x: cur.x + (tx / tLen) * hLen, y: cur.y + (ty / tLen) * hLen } : null,
          out: null,
          kind: "corner",
        });
      }
      continue;
    }

    const dPrev = Math.hypot(cur.x - prev.x, cur.y - prev.y);
    const dNext = Math.hypot(next.x - cur.x, next.y - cur.y);
    const tx = next.x - prev.x;
    const ty = next.y - prev.y;
    const tLen = Math.hypot(tx, ty);
    if (tLen < 1e-6 || dPrev < 1e-6 || dNext < 1e-6) {
      out.push({ x: cur.x, y: cur.y, in: null, out: null, kind: "corner" });
      continue;
    }
    const ux = tx / tLen;
    const uy = ty / tLen;
    const inLen = Math.min(dPrev * 0.45, Math.min(dPrev, tLen * 0.5) / 3);
    const outLen = Math.min(dNext * 0.45, Math.min(dNext, tLen * 0.5) / 3);
    out.push({
      x: cur.x,
      y: cur.y,
      in: { x: cur.x - ux * inLen, y: cur.y - uy * inLen },
      out: { x: cur.x + ux * outLen, y: cur.y + uy * outLen },
      kind: "smooth",
    });
  }
  return out;
}

function strokeColorFor(doc: VectorDocument, paint: ActivePaint | null | undefined): Color {
  const mode = doc.colorMode;
  if (paint?.stroke) return convertColor(paint.stroke.color, mode);
  if (paint?.fill) return convertColor(paint.fill, mode);
  return defaultStyle("line", mode).stroke!.color;
}

function cssOfColor(c: Color): string {
  return toCssColor(c.space === "cmyk" ? cmykToRgb(c) : c);
}

function polylineLength(pts: readonly Point[]): number {
  let len = 0;
  for (let i = 1; i < pts.length; i++) {
    len += Math.hypot(pts[i]!.x - pts[i - 1]!.x, pts[i]!.y - pts[i - 1]!.y);
  }
  return len;
}

export function buildBrushPathNode(
  id: string,
  rawPoints: readonly Point[],
  widthMm: number,
  smoothPct: number,
  doc: VectorDocument,
  paint: ActivePaint | null | undefined,
): PathNode {
  const color = strokeColorFor(doc, paint);
  const smooth = Math.max(0, Math.min(100, smoothPct));
  const totalLen = polylineLength(rawPoints);

  let closed = false;
  let fitted: PathPoint[];

  if (rawPoints.length < 2 || totalLen < 0.3) {
    const p = rawPoints[0] ?? { x: 0, y: 0 };
    fitted = [
      { x: p.x - 0.025, y: p.y, in: null, out: null, kind: "corner" },
      { x: p.x + 0.025, y: p.y, in: null, out: null, kind: "corner" },
    ];
  } else {
    let pts = rawPoints.map((p) => ({ x: p.x, y: p.y }));
    const closeThresh = Math.max(3, widthMm * 1.5);
    const endDist = Math.hypot(pts[pts.length - 1]!.x - pts[0]!.x, pts[pts.length - 1]!.y - pts[0]!.y);
    if (pts.length >= 4 && totalLen > 8 && endDist <= closeThresh) {
      closed = true;
      pts = pts.slice(0, -1);
    }

    const epsilon = 0.08 + (smooth / 100) * 1.4;
    let simplified = simplifyPolyline(pts, epsilon);
    if (smooth >= 25 && simplified.length >= 3) {
      const passes = smooth >= 75 ? 2 : 1;
      simplified = smoothPolyline(simplified, passes, closed);
      simplified = simplifyPolyline(simplified, epsilon * 0.55);
    }
    if (closed && simplified.length < 3) closed = false;
    fitted = fitCubicPathPoints(simplified, closed);
  }

  let minX = Infinity;
  let minY = Infinity;
  for (const p of fitted) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
  }
  if (!Number.isFinite(minX)) minX = 0;
  if (!Number.isFinite(minY)) minY = 0;

  const normalized: PathPoint[] = fitted.map((p) => ({
    x: p.x - minX,
    y: p.y - minY,
    in: p.in ? { x: p.in.x - minX, y: p.in.y - minY } : null,
    out: p.out ? { x: p.out.x - minX, y: p.out.y - minY } : null,
    kind: p.kind,
  }));

  return createPath(
    {
      id,
      transform: { x: minX, y: minY, rotation: 0, scaleX: 1, scaleY: 1 },
      style: {
        fill: null,
        stroke: {
          color,
          width: Math.max(0.1, widthMm),
          cap: "round",
          join: "round",
          dash: [],
        },
      },
      subpaths: [{ closed, points: normalized }],
    },
    doc.colorMode,
  );
}

/**
 * Pincel vectorial (B): freehand vector stroke smoothed into editable cubic Bézier curves.
 * Uses the active brush size & smoothing from ViewState, active paint stroke color, and drawMode.
 */
export function brushTool(): Tool {
  let points: Point[] = [];
  let target: Target | null = null;
  let drawing = false;
  let previewColor = "#111111";
  let hoverPt: Point | null = null;

  const reset = () => {
    points = [];
    target = null;
    drawing = false;
  };

  return {
    id: "brush",
    cursor: "crosshair",
    frameless: true,

    overlay(ctx: ToolContext) {
      if (drawing || !hoverPt) return null;
      const size = ctx.brushSize?.() ?? 2;
      return { cursorCircle: { center: hoverPt, radiusMm: size / 2, kind: "brush" } };
    },

    onHover(e: ToolPointer, ctx: ToolContext) {
      hoverPt = e.page;
      if (drawing) return;
      ctx.setOverlay(null);
    },

    onPointerDown(e: ToolPointer, ctx: ToolContext) {
      if (e.button !== 0) return;
      const doc = ctx.store.getSnapshot().document;
      if (doc === null) return;
      drawing = true;
      points = [e.page];
      target = pickTarget(doc, ctx.selection, ctx.drawMode?.() ?? "normal");
      const size = ctx.brushSize?.() ?? 2;
      previewColor = cssOfColor(strokeColorFor(doc, ctx.activePaint?.()));
      ctx.setOverlay({
        brushStroke: { points: [...points], widthMm: size, kind: "brush", color: previewColor },
        cursorCircle: { center: e.page, radiusMm: size / 2, kind: "brush" },
      });
    },

    onPointerMove(e: ToolPointer, ctx: ToolContext) {
      if (!drawing) return;
      const size = ctx.brushSize?.() ?? 2;
      const minStep = Math.max(0.35, size * 0.15);
      const last = points[points.length - 1]!;
      if (Math.hypot(e.page.x - last.x, e.page.y - last.y) >= minStep) {
        points.push(e.page);
      }
      ctx.setOverlay({
        brushStroke: { points: [...points], widthMm: size, kind: "brush", color: previewColor },
        cursorCircle: { center: e.page, radiusMm: size / 2, kind: "brush" },
      });
    },

    onPointerUp(e: ToolPointer, ctx: ToolContext) {
      if (!drawing || target === null) return;
      const last = points[points.length - 1];
      if (!last || Math.hypot(e.page.x - last.x, e.page.y - last.y) >= 0.2) {
        points.push(e.page);
      }
      const raw = points;
      const t = target;
      const width = ctx.brushSize?.() ?? 2;
      const smooth = ctx.brushSmooth?.() ?? 50;
      const paint = ctx.activePaint?.();
      const nodeId = newId();
      hoverPt = e.page;
      reset();
      ctx.setOverlay(null);

      void execEdit(
        ctx.store,
        (now) => {
          if (!targetOk(now, t)) {
            ctx.store.report({ kind: "error", code: "LAYER_GONE", message: LOST_LAYER });
            return [];
          }
          const node = buildBrushPathNode(nodeId, raw, width, smooth, now, paint);
          return createCommands(t, node, now);
        },
        "Pincel",
      ).then((done) => {
        if (done) ctx.selection.set([nodeId]);
      });
    },

    onPointerCancel(ctx) {
      reset();
      ctx.setOverlay(null);
    },

    onDeactivate(ctx) {
      hoverPt = null;
      reset();
      ctx.setOverlay(null);
    },

    onKey(e, ctx) {
      if (e.key === "Escape" && drawing) {
        reset();
        ctx.setOverlay(null);
        return true;
      }
      return false;
    },
  };
}
