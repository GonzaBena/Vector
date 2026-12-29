import {
  blendCommands,
  DEFAULT_BLEND_OPTIONS,
  findBlendVertex,
  findNode,
  hitTest,
  isBlendGroup,
  isEditable,
  nodeBounds,
  nodeToSubpaths,
  nodeWorldMatrix,
  transformSubpaths,
  type Point,
  type SceneNode,
  type Subpath,
  type VectorDocument,
} from "@vector/core";
import { execEdit } from "../edit/run-edit";
import { HIT_PX } from "./select";
import type { Tool, ToolContext, ToolPointer } from "./types";

const BLENDABLE = new Set<SceneNode["type"]>(["rect", "ellipse", "line", "path"]);
const VERTEX_HIT_PX = 10;

function outlineOf(doc: VectorDocument, id: string): Subpath[] | null {
  const node = findNode(doc, id)?.node;
  if (!node || !BLENDABLE.has(node.type)) return null;
  if (node.type === "group" || node.type === "text" || node.type === "image" || node.type === "reference") return null;
  return transformSubpaths(nodeToSubpaths(node), nodeWorldMatrix(doc, id));
}

function centerOf(doc: VectorDocument, id: string, ctx: ToolContext): Point | null {
  const b = nodeBounds(doc, id, ctx.measureText);
  return b ? { x: b.x + b.width / 2, y: b.y + b.height / 2 } : null;
}

/**
 * Finds the blendable shape under `pagePoint` (either via direct vertex proximity or standard hitTest),
 * plus the exact vertex anchor & perimeter fraction if the pointer is over a vertex.
 */
function pickBlendTarget(
  doc: VectorDocument,
  pagePoint: Point,
  ctx: ToolContext,
): { id: string; vertex: { point: Point; fraction: number } | null } | null {
  const pxPerMm = ctx.viewport.pxPerMm();
  const vertexTol = VERTEX_HIT_PX / pxPerMm;
  const hitTol = Math.max(HIT_PX / pxPerMm, vertexTol);
  const scope = ctx.selection.scope;
  const hit = hitTest(doc, pagePoint, hitTol, ctx.measureText, scope === null ? {} : { scope });
  if (!hit || !isEditable(doc, hit)) return null;
  const node = findNode(doc, hit)?.node;
  if (!node) return null;
  if (isBlendGroup(node)) return { id: node.id, vertex: null };
  if (!BLENDABLE.has(node.type)) return null;
  const vertex = findBlendVertex(doc, hit, pagePoint, vertexTol);
  return { id: hit, vertex };
}

/**
 * Fusión / Blend (W):
 * - Click shape A then shape B (body) for standard smooth auto-aligned morphing.
 * - Click a specific vertex on shape A then a specific vertex on shape B to map those two corners
 *   directly (just like Illustrator — clicking offset vertices produces twisting/rotating steps).
 * - Clicking an existing Blend group selects it so its full Blend options appear.
 * - Esc clears the pending first shape.
 */
export function blendTool(): Tool {
  let first: { id: string; vertex: { point: Point; fraction: number } | null } | null = null;
  let hover: { id: string; vertex: { point: Point; fraction: number } | null } | null = null;

  const clear = (ctx: ToolContext) => {
    first = null;
    hover = null;
    ctx.setOverlay(null);
  };

  return {
    id: "blend",
    cursor: "crosshair",
    frameless: true,

    overlay(ctx: ToolContext) {
      const doc = ctx.store.displayDocument;
      if (!doc) return null;

      if (!first) {
        // Before picking shape A: highlight a hovered vertex so the user can target corners accurately.
        if (hover?.vertex) {
          return {
            blendHighlight: {
              secondOutline: outlineOf(doc, hover.id) ?? undefined,
              secondVertex: hover.vertex.point,
            },
          };
        }
        return null;
      }

      const firstOutline = outlineOf(doc, first.id);
      if (!firstOutline) return null;
      const hasSecond = hover !== null && hover.id !== first.id;
      const secondOutline = hasSecond ? outlineOf(doc, hover!.id) : null;
      const p1 = first.vertex?.point ?? centerOf(doc, first.id, ctx);
      const p2 = hasSecond ? (hover!.vertex?.point ?? centerOf(doc, hover!.id, ctx)) : null;

      return {
        blendHighlight: {
          firstOutline,
          ...(secondOutline ? { secondOutline } : {}),
          ...(first.vertex ? { firstVertex: first.vertex.point } : {}),
          ...(hasSecond && hover!.vertex ? { secondVertex: hover!.vertex.point } : {}),
          ...(p1 && p2 ? { spine: [p1, p2] as [Point, Point] } : {}),
        },
      };
    },

    onHover(e: ToolPointer, ctx: ToolContext) {
      const doc = ctx.store.displayDocument;
      if (!doc) return;
      const target = pickBlendTarget(doc, e.page, ctx);
      const node = target ? findNode(doc, target.id)?.node : undefined;
      const next = target && node && BLENDABLE.has(node.type) ? target : null;
      const changed =
        next?.id !== hover?.id ||
        next?.vertex?.point.x !== hover?.vertex?.point.x ||
        next?.vertex?.point.y !== hover?.vertex?.point.y;
      if (changed) {
        hover = next;
        ctx.setOverlay(null);
      }
    },

    onPointerDown(e: ToolPointer, ctx: ToolContext) {
      if (e.button !== 0) return;
      const doc = ctx.store.getSnapshot().document;
      if (!doc) return;
      const target = pickBlendTarget(doc, e.page, ctx);
      if (!target) {
        clear(ctx);
        return;
      }
      const node = findNode(doc, target.id)?.node;
      if (!node) {
        clear(ctx);
        return;
      }

      // Clicking an existing Blend group selects it for editing options, expanding, or releasing.
      if (isBlendGroup(node)) {
        clear(ctx);
        ctx.selection.set([node.id]);
        return;
      }

      if (!BLENDABLE.has(node.type)) return;

      if (!first || first.id === target.id) {
        first = target;
        hover = null;
        ctx.selection.set([target.id]);
        ctx.setOverlay(null);
        return;
      }

      const startId = first.id;
      const endId = target.id;
      const vertexA = first.vertex;
      const vertexB = target.vertex;
      const baseOpts = ctx.blendOptions?.() ?? DEFAULT_BLEND_OPTIONS;
      const opts = {
        ...baseOpts,
        ...(vertexA && vertexB
          ? { startFractionA: vertexA.fraction, startFractionB: vertexB.fraction }
          : { startFractionA: undefined, startFractionB: undefined }),
      };
      clear(ctx);

      let resultId: string | null = null;
      void execEdit(
        ctx.store,
        (now) => {
          const res = blendCommands(now, [startId, endId], opts);
          resultId = res.resultId;
          return res.commands;
        },
        "Crear fusión",
      ).then((done) => {
        if (done && resultId !== null) ctx.selection.set([resultId]);
      });
    },

    onPointerMove() {
      // Blend acts on click A -> click B (body or vertex).
    },

    onPointerUp() {
      // Committed on second click in onPointerDown.
    },

    onPointerCancel(ctx) {
      clear(ctx);
    },

    onDeactivate(ctx) {
      clear(ctx);
    },

    onKey(e, ctx) {
      if (e.key === "Escape" && first !== null) {
        clear(ctx);
        return true;
      }
      return false;
    },
  };
}
