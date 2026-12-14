import {
  applyToPoint,
  findNode,
  hitTest,
  isSelectable,
  moveCommands,
  nodesInBox,
  resizeCommands,
  rotateCommands,
  selectionBox,
  type Box,
  type Command,
  type Handle,
  type Point,
  type VectorDocument,
} from "@vector/core";
import { execEdit } from "../edit/run-edit";
import { handleCursor, ROTATE_CURSOR } from "../view/cursors";
import { degrees } from "../view/format";
import { frameGeometry, handleAt, insideFrame, sizeLabel } from "../view/handles";
import type { Tool, ToolContext, ToolPointer } from "./types";

/** A drag shorter than this (screen px, both axes) is a click. */
const CLICK_PX = 3;
/** Hit-testing reach around shapes and lines, screen px. */
const HIT_PX = 4;
/** Shift snaps rotations to this step, degrees. */
const ROTATE_STEP = 15;

/** What the pointer took hold of. */
type Grab =
  | { kind: "move"; ids: string[] }
  | { kind: "resize"; ids: string[]; handle: Handle }
  | { kind: "rotate"; ids: string[]; center: Point; rotation: number }
  | { kind: "marquee"; base: readonly string[] };

/** What a press without a drag does. */
type Click = { kind: "toggle" | "only"; id: string } | { kind: "clear" } | null;

const LABELS = { move: "Mover", resize: "Escalar", rotate: "Rotar" } as const;

/** (-180, 180] */
const normalize = (deg: number) => {
  const r = ((deg % 360) + 360) % 360;
  return r > 180 ? r - 360 : r;
};

const boxOf = (a: Point, b: Point): Box => ({
  x: Math.min(a.x, b.x),
  y: Math.min(a.y, b.y),
  width: Math.abs(b.x - a.x),
  height: Math.abs(b.y - a.y),
});

/**
 * Seleccionar (V). A click selects the object under the pointer (Shift adds or removes it; on
 * empty space it deselects); a drag from empty space selects what the box encloses (Shift adds).
 * Dragging an object moves the selection (Shift: along the axis of the larger displacement); the
 * handles resize (Shift keeps the ratio, Alt scales from the center) and the circle above them
 * rotates around the box's center (Shift: 15° steps). The drag is a preview; releasing sends one
 * edit, Esc cancels it. If the document loses a dragged object meanwhile, the drag is cancelled.
 *
 * Cursors: over a handle the resize arrow along its direction on screen, over the circle the
 * rotate arrow, inside the selection `move`, elsewhere `default` (an unselected object too: no
 * hit-test on hover). A drag keeps the cursor it started with until it ends.
 */
export function selectTool(): Tool {
  let start: ToolPointer | null = null;
  let grab: Grab | null = null;
  let click: Click = null;
  let dragging = false;
  let unwatch: (() => void) | null = null;
  /** The cursor of the gesture in progress (null: none). */
  let held: string | null = null;

  const reset = () => {
    unwatch?.();
    unwatch = null;
    start = null;
    grab = null;
    click = null;
    dragging = false;
    held = null;
  };

  /** Ends the gesture without sending anything. */
  const cancel = (ctx: ToolContext) => {
    const previewing = dragging && grab !== null && grab.kind !== "marquee";
    reset();
    if (previewing) ctx.store.setPreview(null);
    ctx.setOverlay(null);
  };

  /** Says that `lost`, one of the objects being edited, is gone from `doc` or can no longer be edited. */
  const reportLost = (ctx: ToolContext, doc: VectorDocument | null, lost: string) => {
    const gone = doc === null || findNode(doc, lost) === null;
    ctx.store.report({
      kind: "error",
      code: "NODE_GONE",
      message: gone ? "El objeto ya no existe" : "El objeto se bloqueó o se ocultó",
    });
  };

  /** Cancels the drag when a new document lacks (or locks, or hides) an object being dragged. */
  const watch = (ctx: ToolContext, ids: readonly string[]) => {
    let seen = ctx.store.getSnapshot().document;
    unwatch = ctx.store.subscribe(() => {
      const doc = ctx.store.getSnapshot().document;
      if (doc === seen) return;
      seen = doc;
      const lost = ids.find((id) => doc === null || !isSelectable(doc, id));
      if (lost === undefined) return;
      const shown = dragging;
      cancel(ctx);
      if (shown) reportLost(ctx, doc, lost);
    });
  };

  /** The commands of a drag from `from` to `e`, against `doc`, and the label to show (null: the size). */
  const edit = (
    doc: VectorDocument,
    from: Point,
    e: ToolPointer,
    g: Exclude<Grab, { kind: "marquee" }>,
    ctx: ToolContext,
  ): { commands: Command[]; label: string | null } => {
    switch (g.kind) {
      case "move": {
        let dx = e.page.x - from.x;
        let dy = e.page.y - from.y;
        if (e.shift) {
          if (Math.abs(dx) >= Math.abs(dy)) dy = 0;
          else dx = 0;
        }
        const commands = dx === 0 && dy === 0 ? [] : moveCommands(doc, g.ids, dx, dy);
        return { commands, label: null };
      }
      case "resize": {
        const opts = { keepRatio: e.shift, fromCenter: e.alt, measureText: ctx.measureText };
        return { commands: resizeCommands(doc, g.ids, g.handle, from, e.page, opts), label: null };
      }
      case "rotate": {
        const angle = (p: Point) => (Math.atan2(p.y - g.center.y, p.x - g.center.x) * 180) / Math.PI;
        let deg = normalize(angle(e.page) - angle(from));
        if (e.shift) deg = Math.round((g.rotation + deg) / ROTATE_STEP) * ROTATE_STEP - g.rotation;
        const commands = deg === 0 ? [] : rotateCommands(doc, g.ids, g.center, deg);
        return { commands, label: degrees(normalize(g.rotation + deg)) };
      }
    }
  };

  return {
    id: "select",
    get cursor() {
      return held ?? "default";
    },

    cursorAt(h, ctx) {
      if (held !== null) return held;
      const doc = ctx.store.displayDocument;
      const ids = ctx.selection.ids;
      if (h.screen === null || doc === null || ids.length === 0) return "default";
      const sel = selectionBox(doc, [...ids], ctx.measureText);
      if (sel === null) return "default";
      const g = frameGeometry(sel, ctx.viewport);
      const handle = handleAt(g, h.screen);
      if (handle === "rotate") return ROTATE_CURSOR;
      if (handle !== null) return handleCursor(handle, sel.matrix);
      return insideFrame(g, h.screen, HIT_PX) ? "move" : "default";
    },

    onPointerDown(e, ctx) {
      reset();
      const doc = ctx.store.getSnapshot().document;
      if (doc === null) return;
      start = e;
      const selected = ctx.selection.ids;
      const measureText = ctx.measureText;

      const sel = selected.length > 0 ? selectionBox(doc, [...selected], measureText) : null;
      const handle = sel ? handleAt(frameGeometry(sel, ctx.viewport), e.screen) : null;
      if (sel && handle !== null) {
        const ids = [...selected];
        if (handle === "rotate") {
          const { box, matrix } = sel;
          const center = applyToPoint(matrix, { x: box.x + box.width / 2, y: box.y + box.height / 2 });
          grab = { kind: "rotate", ids, center, rotation: sel.rotation };
          held = ROTATE_CURSOR;
        } else {
          grab = { kind: "resize", ids, handle };
          held = handleCursor(handle, sel.matrix);
        }
        watch(ctx, ids);
        return;
      }

      const hit = hitTest(doc, e.page, HIT_PX / ctx.viewport.pxPerMm(), measureText);
      if (hit === null) {
        grab = { kind: "marquee", base: e.shift ? selected : [] };
        click = e.shift ? null : { kind: "clear" };
        held = "default";
        return;
      }
      if (e.shift) {
        click = { kind: "toggle", id: hit };
        grab = { kind: "move", ids: selected.includes(hit) ? [...selected] : [...selected, hit] };
      } else {
        if (!selected.includes(hit)) ctx.selection.set([hit]);
        else if (selected.length > 1) click = { kind: "only", id: hit };
        grab = { kind: "move", ids: [...ctx.selection.ids] };
      }
      held = "move";
      watch(ctx, grab.ids);
    },

    onPointerMove(e, ctx) {
      if (start === null || grab === null) return;
      if (!dragging) {
        if (Math.abs(e.screen.x - start.screen.x) < CLICK_PX && Math.abs(e.screen.y - start.screen.y) < CLICK_PX) return;
        dragging = true;
        // Shift+drag of an unselected object adds it and moves them all.
        if (grab.kind === "move") ctx.selection.set(grab.ids);
      }
      if (grab.kind === "marquee") {
        ctx.setOverlay({ marquee: boxOf(start.page, e.page) });
        return;
      }
      const doc = ctx.store.getSnapshot().document;
      if (doc === null) return;
      const { commands, label } = edit(doc, start.page, e, grab, ctx);
      ctx.store.setPreview(commands);
      const shown = ctx.store.displayDocument;
      const frame = shown && selectionBox(shown, grab.ids, ctx.measureText);
      const text = label ?? (frame ? sizeLabel(frame) : null);
      ctx.setOverlay(text === null ? {} : { label: text });
    },

    onPointerUp(e, ctx) {
      if (start === null || grab === null) return;
      const g = grab;
      const c = click;
      const from = start.page;
      const wasDragging = dragging;
      reset();
      const doc = ctx.store.getSnapshot().document;
      if (!wasDragging) {
        if (c?.kind === "toggle") ctx.selection.toggle(c.id);
        else if (c?.kind === "only") ctx.selection.set([c.id]);
        else if (c?.kind === "clear") ctx.selection.clear();
        return;
      }
      ctx.setOverlay(null);
      if (g.kind === "marquee") {
        if (doc === null) return;
        const inside = nodesInBox(doc, boxOf(from, e.page), ctx.measureText);
        ctx.selection.set([...g.base, ...inside]);
        return;
      }
      // The commit may wait behind another edit; the document may have lost, locked or hidden a
      // dragged object by its turn (the watch ended with the gesture): then nothing is sent.
      void execEdit(
        ctx.store,
        (now) => {
          const lost = g.ids.find((id) => !isSelectable(now, id));
          const { commands } = lost === undefined ? edit(now, from, e, g, ctx) : { commands: [] };
          if (commands.length === 0) ctx.store.setPreview(null);
          if (lost !== undefined) reportLost(ctx, now, lost);
          return commands;
        },
        LABELS[g.kind],
      );
    },

    onPointerCancel(ctx) {
      if (start !== null) cancel(ctx);
    },

    onKey(e, ctx) {
      if (e.key !== "Escape" || start === null) return false;
      cancel(ctx);
      return true;
    },
  };
}
