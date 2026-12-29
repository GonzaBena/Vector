import {
  canDistort,
  distortCommands,
  hitTest,
  isConvexQuad,
  isSelectable,
  nodeBounds,
  perspectiveQuad,
  shearQuad,
  type Point,
  type Quad,
  type VectorDocument,
} from "@vector/core";
import { execEdit } from "../edit/run-edit";
import { isDimensionNodeId } from "../edit/dimension";
import type { FreeTransformMode } from "../view/view-state";
import { HIT_PX } from "./select";
import type { Hover, Tool, ToolContext, ToolPointer } from "./types";

const HANDLE_HIT_PX = 10;

const MODE_LABELS: Record<FreeTransformMode, string> = {
  free: "Distorsión libre",
  perspective: "Perspectiva",
  shear: "Sesgado",
};

function selectionQuad(doc: VectorDocument, ids: readonly string[], ctx: ToolContext): Quad | null {
  const validIds = ids.filter((id) => !isDimensionNodeId(doc, id));
  if (validIds.length === 0 || !canDistort(doc, validIds)) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const id of validIds) {
    const b = nodeBounds(doc, id, ctx.measureText);
    if (!b) continue;
    if (b.x < minX) minX = b.x;
    if (b.y < minY) minY = b.y;
    if (b.x + b.width > maxX) maxX = b.x + b.width;
    if (b.y + b.height > maxY) maxY = b.y + b.height;
  }
  if (!Number.isFinite(minX) || maxX - minX < 1e-4 || maxY - minY < 1e-4) return null;
  return [
    { x: minX, y: minY },
    { x: maxX, y: minY },
    { x: maxX, y: maxY },
    { x: minX, y: maxY },
  ];
}

function hitQuadHandles(
  quad: Quad,
  screen: Point,
  ctx: ToolContext,
): { kind: "corner"; index: 0 | 1 | 2 | 3 } | { kind: "edge"; index: 0 | 1 | 2 | 3 } | null {
  const pts = quad.map((p) => ctx.viewport.toScreen(p));
  for (let i = 0; i < 4; i++) {
    const p = pts[i]!;
    if (Math.hypot(screen.x - p.x, screen.y - p.y) <= HANDLE_HIT_PX) {
      return { kind: "corner", index: i as 0 | 1 | 2 | 3 };
    }
  }
  for (let i = 0; i < 4; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % 4]!;
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    if (Math.hypot(screen.x - mx, screen.y - my) <= HANDLE_HIT_PX) {
      return { kind: "edge", index: i as 0 | 1 | 2 | 3 };
    }
  }
  return null;
}

/**
 * Transformación libre / Distorsión / Perspectiva / Sesgado (E):
 * Displays a 4-corner distortion quad around the selected vector shapes.
 * - Dragging a corner applies Free Distort, Symmetric Perspective, or Shear according to the active mode.
 * - Dragging an edge midpoint always applies clean Shear along that edge.
 * Projects all vertices and cubic Bézier handles via a 2D projective homography with live preview.
 */
export function freeTransformTool(): Tool {
  let srcQuad: Quad | null = null;
  let curQuad: Quad | null = null;
  let grab: { kind: "corner" | "edge"; index: 0 | 1 | 2 | 3; startPage: Point; axis?: "x" | "y" } | null = null;
  let activeMode: FreeTransformMode = "free";
  let hoverHit: { kind: "corner" | "edge"; index: 0 | 1 | 2 | 3 } | null = null;

  const reset = (ctx?: ToolContext) => {
    const wasDragging = grab !== null;
    srcQuad = null;
    curQuad = null;
    grab = null;
    if (wasDragging && ctx) ctx.store.setPreview(null);
  };

  const computeNextQuad = (e: ToolPointer): Quad | null => {
    if (!srcQuad || !grab) return null;
    const delta = { x: e.page.x - grab.startPage.x, y: e.page.y - grab.startPage.y };

    if (grab.kind === "edge") {
      return shearQuad(srcQuad, grab.index, delta);
    }

    if (activeMode === "perspective") {
      if (!grab.axis && Math.hypot(delta.x, delta.y) >= 1.5) {
        grab.axis = Math.abs(delta.x) >= Math.abs(delta.y) ? "x" : "y";
      }
      return perspectiveQuad(srcQuad, grab.index, delta, grab.axis);
    }

    if (activeMode === "shear") {
      const edgeMap: Record<0 | 1 | 2 | 3, 0 | 1 | 2 | 3> = { 0: 0, 1: 0, 2: 2, 3: 2 };
      const vertMap: Record<0 | 1 | 2 | 3, 0 | 1 | 2 | 3> = { 0: 3, 1: 1, 2: 1, 3: 3 };
      const edge = Math.abs(delta.x) >= Math.abs(delta.y) ? edgeMap[grab.index] : vertMap[grab.index];
      return shearQuad(srcQuad, edge, delta);
    }

    // Free distort: move the grabbed corner independently (Shift locks to horizontal or vertical axis).
    const out: Quad = [
      { ...srcQuad[0] },
      { ...srcQuad[1] },
      { ...srcQuad[2] },
      { ...srcQuad[3] },
    ];
    let dx = delta.x;
    let dy = delta.y;
    if (e.shift) {
      if (Math.abs(dx) >= Math.abs(dy)) dy = 0;
      else dx = 0;
    }
    out[grab.index] = { x: srcQuad[grab.index].x + dx, y: srcQuad[grab.index].y + dy };
    return out;
  };

  return {
    id: "freeTransform",
    cursor: "default",
    frameless: true,

    cursorAt(h: Hover, ctx: ToolContext) {
      if (grab !== null) return "grabbing";
      if (!h.screen) return "default";
      const doc = ctx.store.displayDocument;
      if (!doc) return "default";
      const q = selectionQuad(doc, ctx.selection.ids, ctx);
      if (!q) return "default";
      const hit = hitQuadHandles(q, h.screen, ctx);
      return hit ? "grab" : "default";
    },

    overlay(ctx: ToolContext) {
      const mode = ctx.freeTransformMode?.() ?? "free";
      if (grab && curQuad) {
        return {
          distortQuad: {
            quad: curQuad,
            mode: activeMode,
            ...(grab.kind === "corner" ? { activeCorner: grab.index } : { activeEdge: grab.index }),
          },
        };
      }
      const doc = ctx.store.displayDocument;
      if (!doc) return null;
      const q = selectionQuad(doc, ctx.selection.ids, ctx);
      if (!q) return null;
      return {
        distortQuad: {
          quad: q,
          mode,
          ...(hoverHit?.kind === "corner" ? { activeCorner: hoverHit.index } : {}),
          ...(hoverHit?.kind === "edge" ? { activeEdge: hoverHit.index } : {}),
        },
      };
    },

    onHover(e: ToolPointer, ctx: ToolContext) {
      if (grab) return;
      const doc = ctx.store.displayDocument;
      if (!doc) return;
      const q = selectionQuad(doc, ctx.selection.ids, ctx);
      const next = q ? hitQuadHandles(q, e.screen, ctx) : null;
      if (next?.kind !== hoverHit?.kind || next?.index !== hoverHit?.index) {
        hoverHit = next;
        ctx.setOverlay(null);
      }
    },

    onPointerDown(e: ToolPointer, ctx: ToolContext) {
      if (e.button !== 0) return;
      const doc = ctx.store.getSnapshot().document;
      if (!doc) return;

      const q = selectionQuad(doc, ctx.selection.ids, ctx);
      const hit = q ? hitQuadHandles(q, e.screen, ctx) : null;
      if (q && hit) {
        srcQuad = q;
        curQuad = q;
        grab = { kind: hit.kind, index: hit.index, startPage: e.page };
        activeMode = hit.kind === "edge" ? "shear" : (ctx.freeTransformMode?.() ?? "free");
        ctx.setOverlay(null);
        return;
      }

      // Click outside handles: pick an editable shape directly so you can switch targets easily.
      const tol = HIT_PX / ctx.viewport.pxPerMm();
      const scope = ctx.selection.scope;
      const picked = hitTest(doc, e.page, tol, ctx.measureText, scope === null ? {} : { scope });
      if (picked && isSelectable(doc, picked)) {
        if (e.shift) ctx.selection.toggle(picked);
        else ctx.selection.set([picked]);
      } else if (!e.shift) {
        ctx.selection.clear();
      }
    },

    onPointerMove(e: ToolPointer, ctx: ToolContext) {
      if (!grab || !srcQuad) return;
      const doc = ctx.store.getSnapshot().document;
      if (!doc) return;
      const next = computeNextQuad(e);
      if (!next || !isConvexQuad(next)) return;
      curQuad = next;
      const selIds = ctx.selection.ids.filter((id) => !isDimensionNodeId(doc, id));
      const { commands } = distortCommands(doc, selIds, srcQuad, next);
      ctx.store.setPreview(commands.length > 0 ? commands : null);
      ctx.setOverlay(null);
    },

    onPointerUp(e: ToolPointer, ctx: ToolContext) {
      if (!grab || !srcQuad) return;
      const fromQuad = srcQuad;
      const finalQuad = computeNextQuad(e) ?? curQuad;
      const modeLabel = MODE_LABELS[activeMode];
      const selIds = [...ctx.selection.ids];
      srcQuad = null;
      curQuad = null;
      grab = null;
      ctx.setOverlay(null);

      if (!finalQuad || !isConvexQuad(finalQuad)) {
        ctx.store.setPreview(null);
        return;
      }

      // Skip commit if corners barely moved.
      const moved = fromQuad.some(
        (p, i) => Math.hypot(p.x - finalQuad[i]!.x, p.y - finalQuad[i]!.y) > 0.05,
      );
      if (!moved) {
        ctx.store.setPreview(null);
        return;
      }

      let nextSelection: string[] | null = null;
      void execEdit(
        ctx.store,
        (now) => {
          const valid = selIds.filter((id) => !isDimensionNodeId(now, id));
          const res = distortCommands(now, valid, fromQuad, finalQuad);
          if (res.commands.length > 0) nextSelection = res.resultIds;
          else ctx.store.setPreview(null);
          return res.commands;
        },
        modeLabel,
      ).then((done) => {
        if (done && nextSelection !== null) ctx.selection.set(nextSelection);
      });
    },

    onPointerCancel(ctx) {
      reset(ctx);
      ctx.setOverlay(null);
    },

    onDeactivate(ctx) {
      hoverHit = null;
      reset(ctx);
      ctx.setOverlay(null);
    },

    onKey(e, ctx) {
      if (e.key === "Escape" && grab !== null) {
        reset(ctx);
        ctx.setOverlay(null);
        return true;
      }
      return false;
    },
  };
}
