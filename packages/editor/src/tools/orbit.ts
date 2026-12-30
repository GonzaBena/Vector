import { isEditable, snapSource, type IsoCorner, type Point, type SnapSource, type VectorDocument } from "@vector/core";
import { isDimensionNodeId } from "../edit/dimension";
import { execEdit } from "../edit/run-edit";
import type { Snapper } from "../edit/snapper";
import { handTool } from "./hand";
import { moveDrag, reportLost } from "./select";
import type { Tool, ToolContext, ToolPointer } from "./types";

/** A drag shorter than this (screen px) is a click. */
const CLICK_PX = 4;
/** The corners in the order the arrows go through them. */
const TURN: IsoCorner[] = ["se", "ne", "nw", "sw"];

export const turnCorner = (corner: IsoCorner, dir: 1 | -1): IsoCorner => TURN[(TURN.indexOf(corner) + dir + 4) % 4]!;

type Options = {
  /** The object seen at a point of the canvas, or null. */
  hit(screen: Point): string | null;
  /** Whether the camera is on its way somewhere: a drag then only moves the view. */
  moving(): boolean;
  turn(dir: 1 | -1): void;
  leave(): void;
};

/** A press: on `ids` it slides them over the ground, without them it moves the view. */
type Press = { at: ToolPointer; hit: string | null; ids: string[]; dragging: boolean; snapper: Snapper | null; source: SnapSource | null };

/**
 * What the pointer does in the 3D view: a click selects; dragging an object slides the selection over
 * the ground (Shift: along one axis of the plan; Ctrl: without snapping) as one edit on release, and
 * dragging anything else moves the view. The arrows turn it; Esc drops the drag, or leaves.
 */
export function orbitTool(o: Options): Tool {
  const hand = handTool();
  let press: Press | null = null;

  const move = (doc: VectorDocument, p: Press, e: ToolPointer, ctx: ToolContext) =>
    // The pointer's plan points are on the ground, and an object at any height slides as the ground does.
    moveDrag(doc, p.ids, p.at.page, e, ctx, p.snapper, p.source);

  const cancel = (ctx: ToolContext) => {
    const p = press;
    press = null;
    if (!p?.dragging || p.ids.length === 0) return;
    ctx.store.setPreview(null);
    ctx.setOverlay(null);
  };

  return {
    id: "select",
    frameless: true,
    get cursor() {
      if (!press?.dragging) return "default";
      return press.ids.length > 0 ? "move" : "grabbing";
    },
    cursorAt(h) {
      if (press !== null) return this.cursor;
      return h.screen !== null && !o.moving() && o.hit(h.screen) !== null ? "move" : "default";
    },
    onPointerDown(e, ctx) {
      const doc = ctx.store.getSnapshot().document;
      const hit = o.hit(e.screen);
      let ids: string[] = [];
      if (doc !== null && hit !== null && !o.moving() && !isDimensionNodeId(doc, hit)) {
        const selected = ctx.selection.ids;
        ids = (selected.includes(hit) ? [...selected] : e.shift ? [...selected, hit] : [hit]).filter((id) => !isDimensionNodeId(doc, id) && isEditable(doc, id));
      }
      press = { at: e, hit, ids, dragging: false, snapper: null, source: null };
    },
    onPointerMove(e, ctx) {
      const p = press;
      if (p === null) return;
      const doc = ctx.store.getSnapshot().document;
      if (!p.dragging) {
        if (Math.hypot(e.screen.x - p.at.screen.x, e.screen.y - p.at.screen.y) < CLICK_PX) return;
        p.dragging = true;
        if (p.ids.length === 0) hand.onPointerDown(p.at, ctx);
        else if (doc !== null) {
          ctx.selection.set(p.ids);
          p.snapper = ctx.snapper(p.ids);
          p.source = snapSource(doc, p.ids, ctx.measureText);
        }
      }
      if (p.ids.length === 0) return hand.onPointerMove(e, ctx);
      const lost = p.ids.find((id) => doc === null || !isEditable(doc, id));
      if (doc === null || lost !== undefined) {
        cancel(ctx);
        if (lost !== undefined) reportLost(ctx, doc, lost);
        return;
      }
      const { commands, guides, snapVisuals } = move(doc, p, e, ctx);
      ctx.store.setPreview(commands);
      ctx.setOverlay({ ...(guides.length > 0 ? { guides } : {}), ...(snapVisuals ? { snapVisuals } : {}) });
    },
    onPointerUp(e, ctx) {
      const p = press;
      press = null;
      if (p === null) return;
      if (!p.dragging) {
        if (p.at.shift || p.at.ctrl) {
          if (p.hit !== null) ctx.selection.toggle(p.hit);
        } else if (p.hit !== null) ctx.selection.set([p.hit]);
        else ctx.selection.clear();
        return;
      }
      if (p.ids.length === 0) return hand.onPointerUp(e, ctx);
      ctx.setOverlay(null);
      // As in Seleccionar: the edit may wait for another one, and the object be gone by then.
      void execEdit(
        ctx.store,
        (now) => {
          const lost = p.ids.find((id) => !isEditable(now, id));
          const commands = lost === undefined ? move(now, p, e, ctx).commands : [];
          if (commands.length === 0) ctx.store.setPreview(null);
          if (lost !== undefined) reportLost(ctx, now, lost);
          return commands;
        },
        "Mover",
      );
    },
    onPointerCancel(ctx) {
      cancel(ctx);
    },
    onKey(e, ctx) {
      if (press?.dragging && press.ids.length > 0) {
        // The other keys wait: turning or leaving half way would move the ground under the drag.
        if (e.key === "Escape") cancel(ctx);
        return true;
      }
      // A focused slider (the height's) steps with the arrows.
      const slider = e.target instanceof HTMLInputElement && e.target.type === "range";
      if (e.ctrlKey || e.metaKey || e.altKey) return false;
      if (e.key === "Escape") {
        o.leave();
        return true;
      }
      if (slider || !e.key.startsWith("Arrow")) return false;
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") o.turn(e.key === "ArrowRight" ? 1 : -1);
      return true; // up and down too: they would nudge the selection
    },
  };
}
