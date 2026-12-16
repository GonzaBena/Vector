import type { Point } from "@vector/core";
import type { Tool, ToolContext } from "./types";

/** A drag shorter than this (screen px, both axes) is a click. */
const CLICK_PX = 4;

/**
 * Zoom (Z): a click zooms in ×2, Alt+click zooms out, a drag zooms to the dragged box. The cursor
 * says which: zoom-out while Alt is held.
 */
export function zoomTool(): Tool {
  let start: Point | null = null;
  let startAlt = false;
  let dragging = false;

  const box = (a: Point, b: Point, ctx: ToolContext) => {
    const p = ctx.viewport.toPage(a);
    const q = ctx.viewport.toPage(b);
    return { x: Math.min(p.x, q.x), y: Math.min(p.y, q.y), width: Math.abs(q.x - p.x), height: Math.abs(q.y - p.y) };
  };

  const cancel = (ctx: ToolContext) => {
    start = null;
    startAlt = false;
    dragging = false;
    ctx.setOverlay(null);
  };

  return {
    id: "zoom",
    cursor: "zoom-in",
    cursorAt: (h, ctx) => (ctx.zoomMode?.() === "out" || h.alt || h.shift ? "zoom-out" : "zoom-in"),
    onPointerDown(e) {
      start = e.screen;
      startAlt = e.alt || e.shift;
      dragging = false;
    },
    onPointerMove(e, ctx) {
      if (start === null) return;
      if (!dragging && Math.abs(e.screen.x - start.x) < CLICK_PX && Math.abs(e.screen.y - start.y) < CLICK_PX) return;
      dragging = true;
      ctx.setOverlay({ marquee: box(start, e.screen, ctx) });
    },
    onPointerUp(e, ctx) {
      if (start === null) return;
      const from = start;
      const wasAlt = startAlt;
      start = null;
      startAlt = false;
      if (!dragging) {
        const out = ctx.zoomMode?.() === "out" || wasAlt || e.alt || e.shift;
        ctx.viewport.zoomAt(e.screen, out ? 0.5 : 2);
        return;
      }
      dragging = false;
      ctx.setOverlay(null);
      const b = box(from, e.screen, ctx);
      if (b.width > 0 && b.height > 0) ctx.viewport.fitRect(b, ctx.viewport, 0);
    },
    onPointerCancel(ctx) {
      cancel(ctx);
    },
    onKey(e, ctx) {
      if (e.key !== "Escape" || start === null) return false;
      cancel(ctx);
      return true;
    },
  };
}
