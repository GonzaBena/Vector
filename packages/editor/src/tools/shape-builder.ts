import {
  buildShapeBuilderRegions,
  hitShapeBuilderRegion,
  shapeBuilderCommands,
  type Point,
  type ShapeBuilderSession,
  type VectorDocument,
} from "@vector/core";
import { execEdit } from "../edit/run-edit";
import type { Hover, Tool, ToolContext, ToolPointer } from "./types";

/**
 * Creador de formas / Shape Builder (Shift+M):
 * Detects all atomic closed regions from the selected vector shapes.
 * - Drag or click across regions: unites them into one shape (+).
 * - Alt + click or drag: deletes touched regions (-).
 * Untouched regions remain as independent editable paths in a single undoable step.
 */
export function shapeBuilderTool(): Tool {
  let cache: { doc: VectorDocument; key: string; session: ShapeBuilderSession | null } | null = null;
  let hoverIndex = -1;
  let altHover = false;
  let dragging = false;
  let dragMode: "merge" | "erase" = "merge";
  let picked: number[] = [];
  let trail: Point[] = [];

  const getSession = (ctx: ToolContext): ShapeBuilderSession | null => {
    const doc = ctx.store.displayDocument;
    if (!doc) return null;
    const key = ctx.selection.ids.join("\0");
    if (!cache || cache.doc !== doc || cache.key !== key) {
      cache = { doc, key, session: buildShapeBuilderRegions(doc, ctx.selection.ids) };
    }
    return cache.session;
  };

  const resetDrag = () => {
    dragging = false;
    picked = [];
    trail = [];
  };

  const addRegionAt = (session: ShapeBuilderSession, p: Point) => {
    const idx = hitShapeBuilderRegion(session.regions, p);
    if (idx >= 0 && !picked.includes(idx)) picked.push(idx);
    hoverIndex = idx;
  };

  return {
    id: "shapeBuilder",
    cursor: "crosshair",
    frameless: true,

    cursorAt(h: Hover) {
      altHover = h.alt;
      return h.alt ? "not-allowed" : "crosshair";
    },

    overlay(ctx: ToolContext) {
      const session = getSession(ctx);
      if (!session) return null;
      return {
        shapeBuilder: {
          regions: session.regions.map((r) => r.drawSubpaths),
          activeIndices: dragging ? [...picked] : [],
          hoverIndex,
          mode: dragging ? dragMode : altHover ? "erase" : "merge",
          ...(dragging && trail.length >= 2 ? { trail: [...trail] } : {}),
        },
      };
    },

    onHover(e: ToolPointer, ctx: ToolContext) {
      altHover = e.alt;
      if (dragging) return;
      const session = getSession(ctx);
      const next = session ? hitShapeBuilderRegion(session.regions, e.page) : -1;
      if (next !== hoverIndex) {
        hoverIndex = next;
        ctx.setOverlay(null);
      }
    },

    onPointerDown(e: ToolPointer, ctx: ToolContext) {
      if (e.button !== 0) return;
      const session = getSession(ctx);
      if (!session) return;
      dragging = true;
      dragMode = e.alt ? "erase" : "merge";
      altHover = e.alt;
      picked = [];
      trail = [e.page];
      addRegionAt(session, e.page);
      ctx.setOverlay(null);
    },

    onPointerMove(e: ToolPointer, ctx: ToolContext) {
      if (!dragging) return;
      const session = getSession(ctx);
      if (!session) return;
      const prev = trail[trail.length - 1] ?? e.page;
      const dist = Math.hypot(e.page.x - prev.x, e.page.y - prev.y);
      // Sample along fast mouse drags so narrow intermediate regions are never skipped.
      const samples = Math.max(1, Math.min(20, Math.ceil(dist / 1.5)));
      for (let s = 1; s <= samples; s++) {
        const t = s / samples;
        addRegionAt(session, {
          x: prev.x + (e.page.x - prev.x) * t,
          y: prev.y + (e.page.y - prev.y) * t,
        });
      }
      if (dist >= 0.4) trail.push(e.page);
      ctx.setOverlay(null);
    },

    onPointerUp(_e: ToolPointer, ctx: ToolContext) {
      if (!dragging) return;
      const regionsToAct = [...picked];
      const mode = dragMode;
      const selIds = [...ctx.selection.ids];
      resetDrag();
      ctx.setOverlay(null);
      if (regionsToAct.length === 0) return;

      let nextSelection: string[] | null = null;
      void execEdit(
        ctx.store,
        (now) => {
          const res = shapeBuilderCommands(now, selIds, regionsToAct, mode);
          if (res.commands.length > 0) nextSelection = res.createdIds;
          return res.commands;
        },
        mode === "erase" ? "Creador de formas (eliminar)" : "Creador de formas",
      ).then((done) => {
        if (done && nextSelection !== null) {
          cache = null;
          ctx.selection.set(nextSelection);
        }
      });
    },

    onPointerCancel(ctx) {
      resetDrag();
      ctx.setOverlay(null);
    },

    onDeactivate(ctx) {
      resetDrag();
      hoverIndex = -1;
      cache = null;
      ctx.setOverlay(null);
    },

    onKey(e, ctx) {
      if (e.key === "Escape" && dragging) {
        resetDrag();
        ctx.setOverlay(null);
        return true;
      }
      return false;
    },
  };
}
