import type { IsoCorner } from "@vector/core";
import { handTool } from "./hand";
import type { Tool, ToolContext, ToolPointer } from "./types";

/** A drag shorter than this (screen px) is a click. */
const CLICK_PX = 4;
/** The corners in the order the arrows go through them. */
const TURN: IsoCorner[] = ["se", "ne", "nw", "sw"];

export const turnCorner = (corner: IsoCorner, dir: 1 | -1): IsoCorner => TURN[(TURN.indexOf(corner) + dir + 4) % 4]!;

type Options = {
  /** What a click at the pointer selects, or null. */
  hit(e: ToolPointer): string | null;
  turn(dir: 1 | -1): void;
  leave(): void;
};

/** What the pointer does in the 3D view: a click selects, a drag moves the view, the arrows turn it, Esc leaves. */
export function orbitTool(o: Options): Tool {
  const hand = handTool();
  let start: ToolPointer | null = null;
  let dragging = false;
  const end = (ctx: ToolContext, e?: ToolPointer) => {
    if (dragging && e) hand.onPointerUp(e, ctx);
    start = null;
    dragging = false;
  };
  return {
    id: "select",
    frameless: true,
    get cursor() {
      return dragging ? "grabbing" : "default";
    },
    onPointerDown(e) {
      start = e;
    },
    onPointerMove(e, ctx) {
      if (start === null) return;
      if (!dragging) {
        if (Math.hypot(e.screen.x - start.screen.x, e.screen.y - start.screen.y) < CLICK_PX) return;
        dragging = true;
        hand.onPointerDown(start, ctx);
      }
      hand.onPointerMove(e, ctx);
    },
    onPointerUp(e, ctx) {
      if (start !== null && !dragging) {
        const id = o.hit(start);
        if (start.shift || start.ctrl) {
          if (id !== null) ctx.selection.toggle(id);
        } else if (id !== null) ctx.selection.set([id]);
        else ctx.selection.clear();
      }
      end(ctx, e);
    },
    onPointerCancel(ctx) {
      end(ctx);
    },
    onKey(e) {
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
