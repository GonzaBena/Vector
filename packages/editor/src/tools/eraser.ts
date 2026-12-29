import { eraseCommands, type Point } from "@vector/core";
import { execEdit } from "../edit/run-edit";
import type { Tool, ToolContext, ToolPointer } from "./types";

/**
 * Goma / Borrador vectorial (Shift+E): drags a circular brush that subtracts vector geometry
 * from selected shapes (or all touched editable shapes when nothing is selected) in one undoable edit.
 */
export function eraserTool(): Tool {
  let points: Point[] = [];
  let erasing = false;
  let hoverPt: Point | null = null;

  const reset = () => {
    points = [];
    erasing = false;
  };

  return {
    id: "eraser",
    cursor: "crosshair",
    frameless: true,

    overlay(ctx: ToolContext) {
      if (erasing || !hoverPt) return null;
      const size = ctx.eraserSize?.() ?? 6;
      return { cursorCircle: { center: hoverPt, radiusMm: size / 2, kind: "eraser" } };
    },

    onHover(e: ToolPointer, ctx: ToolContext) {
      hoverPt = e.page;
      if (erasing) return;
      ctx.setOverlay(null);
    },

    onPointerDown(e: ToolPointer, ctx: ToolContext) {
      if (e.button !== 0) return;
      if (ctx.store.getSnapshot().document === null) return;
      erasing = true;
      points = [e.page];
      const size = ctx.eraserSize?.() ?? 6;
      ctx.setOverlay({
        brushStroke: { points: [...points], widthMm: size, kind: "eraser" },
        cursorCircle: { center: e.page, radiusMm: size / 2, kind: "eraser" },
      });
    },

    onPointerMove(e: ToolPointer, ctx: ToolContext) {
      if (!erasing) return;
      const size = ctx.eraserSize?.() ?? 6;
      const minStep = Math.max(0.4, size * 0.15);
      const last = points[points.length - 1]!;
      if (Math.hypot(e.page.x - last.x, e.page.y - last.y) >= minStep) {
        points.push(e.page);
      }
      ctx.setOverlay({
        brushStroke: { points: [...points], widthMm: size, kind: "eraser" },
        cursorCircle: { center: e.page, radiusMm: size / 2, kind: "eraser" },
      });
    },

    onPointerUp(e: ToolPointer, ctx: ToolContext) {
      if (!erasing) return;
      const last = points[points.length - 1];
      if (!last || Math.hypot(e.page.x - last.x, e.page.y - last.y) >= 0.2) {
        points.push(e.page);
      }
      const stroke = points;
      const size = ctx.eraserSize?.() ?? 6;
      const radiusMm = Math.max(0.25, size / 2);
      const hadSelection = ctx.selection.ids.length > 0;
      const selectedIds = [...ctx.selection.ids];
      hoverPt = e.page;
      reset();
      ctx.setOverlay(null);

      let nextSelected: string[] | null = null;
      void execEdit(
        ctx.store,
        (now) => {
          const result = eraseCommands(now, hadSelection ? selectedIds : [], stroke, radiusMm);
          if (hadSelection && result.commands.length > 0) {
            const deleted = new Set(result.deletedIds);
            nextSelected = [...selectedIds.filter((id) => !deleted.has(id)), ...result.createdIds];
          }
          return result.commands;
        },
        "Borrar",
      ).then((done) => {
        if (done && nextSelected !== null) {
          ctx.selection.set(nextSelected);
        }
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
      if (e.key === "Escape" && erasing) {
        reset();
        ctx.setOverlay(null);
        return true;
      }
      return false;
    },
  };
}
