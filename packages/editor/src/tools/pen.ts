import {
  createPath,
  defaultStyle,
  newId,
  type PathPoint,
  type Point,
  type Segment,
  type Subpath,
  type VectorDocument,
} from "@vector/core";
import { execEdit } from "../edit/run-edit";
import type { Snapper } from "../edit/snapper";
import { createCommands, lineDelta, pickTarget } from "./shape";
import type { Overlay, Tool, ToolContext, ToolPointer } from "./types";

/** A press shorter than this (screen px, both axes) is a click: the node has no handles. */
const CLICK_PX = 3;
/** A press this close to the first node (screen px) closes the path. */
const CLOSE_PX = 5;

/** A node being drawn, in page mm. */
type Node = { p: Point; in: Point | null; out: Point | null; kind: PathPoint["kind"] };

const same = (a: Point, b: Point) => a.x === b.x && a.y === b.y;
const mirror = (anchor: Point, h: Point): Point => ({ x: 2 * anchor.x - h.x, y: 2 * anchor.y - h.y });

/** The segment from `a` to `b`: a line, or a cubic when a handle is out. */
function segment(a: Node, b: Node | { p: Point; in: null }): Segment {
  if (!a.out && !b.in) return { type: "L", x: b.p.x, y: b.p.y };
  const c1 = a.out ?? a.p;
  const c2 = b.in ?? b.p;
  return { type: "C", x1: c1.x, y1: c1.y, x2: c2.x, y2: c2.y, x: b.p.x, y: b.p.y };
}

/**
 * Pluma (P). A click adds a corner node; a click and drag adds a symmetric one whose handles
 * follow the pointer (Shift: 45° steps from the previous node, or from the node for a handle).
 * Every point goes through the snapper. A click on the first node (5 px) closes the path; Enter,
 * Esc (or changing tool) finish it open (Esc with fewer than 2 nodes drops it); Backspace removes
 * the last node. The path is only an overlay until it is finished; then one edit adds it at the
 * top of the active layer (like the shapes), selects it, and the tool stays active.
 */
export function penTool(): Tool {
  let nodes: Node[] = [];
  let snapper: Snapper | null = null;
  /** The press in progress. */
  let press: { screen: Point; closing: boolean; dragged: boolean } | null = null;
  let hover: Point | null = null;

  const reset = () => {
    nodes = [];
    snapper = null;
    press = null;
    hover = null;
  };

  /** Where `e` lands: snapped, then (Shift) on a 45° step from `anchor`. */
  const place = (e: ToolPointer, ctx: ToolContext, anchor: Point | null): Point => {
    const s = (snapper ??= ctx.snapper([])).point(e.page, e).p;
    if (!e.shift || anchor === null) return s;
    const d = lineDelta({ x: s.x - anchor.x, y: s.y - anchor.y }, true);
    return { x: anchor.x + d.x, y: anchor.y + d.y };
  };

  const finish = (ctx: ToolContext, closed: boolean) => {
    const drawn = nodes;
    reset();
    ctx.setOverlay(null);
    if (drawn.length < 2) return;
    const origin = drawn[0]!.p;
    const rel = (h: Point | null) => (h === null ? null : { x: h.x - origin.x, y: h.y - origin.y });
    const points: PathPoint[] = drawn.map((n) => ({
      x: n.p.x - origin.x,
      y: n.p.y - origin.y,
      in: rel(n.in),
      out: rel(n.out),
      kind: n.kind,
    }));
    const id = newId();
    void execEdit(
      ctx.store,
      (doc: VectorDocument) => {
        const mode = doc.colorMode;
        const node = createPath(
          {
            id,
            transform: { x: origin.x, y: origin.y, rotation: 0, scaleX: 1, scaleY: 1 },
            subpaths: [{ closed, points }],
            // An open path has no fill: a line's style.
            ...(closed ? {} : { style: defaultStyle("line", mode) }),
          },
          mode,
        );
        return createCommands(pickTarget(doc, ctx.selection), node);
      },
      "Trazado",
    ).then((done) => {
      if (done) ctx.selection.set([id]);
    });
  };

  const discard = (ctx: ToolContext) => {
    reset();
    ctx.setOverlay(null);
  };

  /**
   * Asks for a redraw: the path itself comes from `overlay()`, which the canvas merges under the
   * one set here, so this only clears any stale overlay (e.g. a marquee) and invalidates the scene.
   */
  const show = (ctx: ToolContext) => ctx.setOverlay(null);

  return {
    id: "pen",
    cursor: "crosshair",
    frameless: true,

    overlay() {
      if (nodes.length === 0) return null;
      const last = nodes[nodes.length - 1]!;
      const sub: Subpath = [{ type: "M", x: nodes[0]!.p.x, y: nodes[0]!.p.y }];
      for (let i = 1; i < nodes.length; i++) sub.push(segment(nodes[i - 1]!, nodes[i]!));
      if (hover !== null && press === null) sub.push(segment(last, { p: hover, in: null }));
      const o: Overlay = {
        outline: [sub],
        nodes: nodes.map((n, i) => ({
          p: n.p,
          selected: i === nodes.length - 1,
          handles: i === nodes.length - 1 ? [n.in, n.out].filter((h): h is Point => h !== null) : [],
        })),
      };
      return o;
    },

    onPointerDown(e, ctx) {
      if (ctx.store.getSnapshot().document === null) return;
      snapper = ctx.snapper([]);
      const first = nodes[0];
      const closing =
        first !== undefined &&
        nodes.length >= 2 &&
        Math.hypot(ctx.viewport.toScreen(first.p).x - e.screen.x, ctx.viewport.toScreen(first.p).y - e.screen.y) <= CLOSE_PX;
      const sole = nodes.length === 1 && Math.hypot(ctx.viewport.toScreen(first!.p).x - e.screen.x, ctx.viewport.toScreen(first!.p).y - e.screen.y) <= CLOSE_PX;
      // A press on the only node would add a zero-length duplicate: ignored.
      if (sole) return;
      press = { screen: e.screen, closing, dragged: false };
      if (!closing) {
        const last = nodes[nodes.length - 1];
        nodes.push({ p: place(e, ctx, last?.p ?? null), in: null, out: null, kind: "corner" });
      }
      show(ctx);
    },

    onPointerMove(e, ctx) {
      if (press === null) return;
      if (!press.dragged) {
        if (Math.abs(e.screen.x - press.screen.x) < CLICK_PX && Math.abs(e.screen.y - press.screen.y) < CLICK_PX) return;
        press.dragged = true;
      }
      const n = nodes[nodes.length - 1];
      if (press.closing || n === undefined) return;
      const out = place(e, ctx, n.p);
      const inn = mirror(n.p, out);
      n.out = same(out, n.p) ? null : out;
      n.in = same(inn, n.p) ? null : inn;
      n.kind = "symmetric";
      hover = null;
      show(ctx);
    },

    onPointerUp(_e, ctx) {
      if (press === null) return;
      const closing = press.closing;
      press = null;
      if (closing) finish(ctx, true);
      else show(ctx);
    },

    onPointerCancel(ctx) {
      press = null;
      show(ctx);
    },

    onHover(e, ctx) {
      if (nodes.length === 0) return;
      hover = place(e, ctx, nodes[nodes.length - 1]!.p);
      show(ctx);
    },

    onKey(e, ctx) {
      if (nodes.length === 0) return false;
      if (e.key !== "Enter" && e.key !== "Escape" && e.key !== "Backspace" && e.key !== "Delete") return false;
      // Mid-press or with Ctrl/Meta: the key is the pen's but does nothing (never the global delete).
      if (press !== null || e.ctrlKey || e.metaKey) return true;
      if (e.key === "Enter") {
        finish(ctx, false);
        return true;
      }
      if (e.key === "Escape") {
        if (nodes.length < 2) discard(ctx);
        else finish(ctx, false);
        return true;
      }
      nodes.pop();
      if (nodes.length === 0) discard(ctx);
      else show(ctx);
      return true;
    },

    onDeactivate(ctx) {
      finish(ctx, false);
    },
  };
}
