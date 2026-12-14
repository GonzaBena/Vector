import type { Point } from "@vector/core";
import type { Tool } from "./types";

/** Mano (H, or Space held): dragging moves the page with the pointer. */
export function handTool(): Tool {
  let last: Point | null = null;
  return {
    id: "hand",
    get cursor() {
      return last === null ? "grab" : "grabbing";
    },
    onPointerDown(e) {
      last = e.screen;
    },
    onPointerMove(e, ctx) {
      if (last === null) return;
      ctx.viewport.panBy(e.screen.x - last.x, e.screen.y - last.y);
      last = e.screen;
    },
    onPointerUp() {
      last = null;
    },
  };
}
