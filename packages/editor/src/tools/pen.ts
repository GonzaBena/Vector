import {
  applyToPoint,
  createPath,
  defaultStyle,
  findContainer,
  findNode,
  invert,
  isEditable,
  newId,
  nodeWorldMatrix,
  type Matrix,
  type PathNode,
  type PathPoint,
  type Point,
  type SceneNode,
  type Segment,
  type Subpath,
  type VectorDocument,
} from "@vector/core";
import { execEdit } from "../edit/run-edit";
import type { Snapper } from "../edit/snapper";
import { PEN_CLOSE_CURSOR, PEN_CONTINUE_CURSOR } from "../view/cursors";
import { applyActivePaintToNode, createCommands, lineDelta, pickTarget } from "./shape";
import type { Overlay, Tool, ToolContext, ToolPointer } from "./types";

/** A press shorter than this (screen px, both axes) is a click: the node has no handles. */
const CLICK_PX = 3;
/** A press this close to the first node (screen px) closes the path (or picks an open endpoint). */
const CLOSE_PX = 5;

/** A node being drawn, in page mm. */
type Node = { p: Point; in: Point | null; out: Point | null; kind: PathPoint["kind"] };

type Continuing = {
  id: string;
  subpathIndex: number;
  inv: Matrix;
  modified: boolean;
};

type EndpointHit = {
  node: PathNode;
  subpathIndex: number;
  end: "start" | "end";
  world: Matrix;
  inv: Matrix;
  dist: number;
};

const same = (a: Point, b: Point) => a.x === b.x && a.y === b.y;
const mirror = (anchor: Point, h: Point): Point => ({ x: 2 * anchor.x - h.x, y: 2 * anchor.y - h.y });

/** The segment from `a` to `b`: a line, or a cubic when a handle is out. */
function segment(a: Node, b: Node | { p: Point; in: null }): Segment {
  if (!a.out && !b.in) return { type: "L", x: b.p.x, y: b.p.y };
  const c1 = a.out ?? a.p;
  const c2 = b.in ?? b.p;
  return { type: "C", x1: c1.x, y1: c1.y, x2: c2.x, y2: c2.y, x: b.p.x, y: b.p.y };
}

/** Finds the closest open editable path endpoint within `CLOSE_PX` of `screen`, topmost first. */
function findOpenEndpoint(doc: VectorDocument, screen: Point, ctx: ToolContext): EndpointHit | null {
  let best: EndpointHit | null = null;
  const checkPath = (node: PathNode) => {
    if (!isEditable(doc, node.id)) return;
    const world = nodeWorldMatrix(doc, node.id);
    const inv = invert(world);
    if (inv === null) return;
    for (let si = 0; si < node.subpaths.length; si++) {
      const sub = node.subpaths[si]!;
      if (sub.closed || sub.points.length < 2) continue;
      const candidates: [end: "end" | "start", pt: PathPoint][] = [
        ["end", sub.points[sub.points.length - 1]!],
        ["start", sub.points[0]!],
      ];
      for (const [end, pt] of candidates) {
        const ps = ctx.viewport.toScreen(applyToPoint(world, { x: pt.x, y: pt.y }));
        const dist = Math.hypot(ps.x - screen.x, ps.y - screen.y);
        if (dist <= CLOSE_PX && (best === null || dist < best.dist)) {
          best = { node, subpathIndex: si, end, world, inv, dist };
        }
      }
    }
  };
  const visit = (list: readonly SceneNode[]) => {
    for (let i = list.length - 1; i >= 0; i--) {
      const n = list[i]!;
      if (!n.visible) continue;
      if (n.type === "path") checkPath(n);
      else if (n.type === "group") visit(n.children);
    }
  };
  const scope = ctx.selection.scope;
  if (scope !== null) {
    const c = findContainer(doc, scope);
    if (c) {
      visit(c.children);
      return best;
    }
  }
  for (let i = doc.layers.length - 1; i >= 0; i--) {
    const layer = doc.layers[i]!;
    if (!layer.visible || layer.locked) continue;
    visit(layer.children);
  }
  return best;
}

/**
 * Pluma (P). A click adds a corner node; a click and drag adds a symmetric one whose handles
 * follow the pointer (Shift: 45° steps from the previous node, or from the node for a handle).
 * Every point goes through the snapper. Clicking an endpoint of an open editable path continues
 * extending it; clicking the first node (5 px) closes the path; Enter, Esc (or changing tool)
 * finish it open (Esc with fewer than 2 nodes drops it); Backspace/Delete removes the last node.
 * The path is only an overlay until it is finished; then one edit adds or updates it, selects it,
 * and the tool stays active.
 */
export function penTool(): Tool {
  let nodes: Node[] = [];
  let continuing: Continuing | null = null;
  let snapper: Snapper | null = null;
  /** The press in progress. */
  let press: { screen: Point; closing: boolean; dragged: boolean } | null = null;
  let hover: Point | null = null;
  let closingHover = false;

  const reset = () => {
    nodes = [];
    continuing = null;
    snapper = null;
    press = null;
    hover = null;
    closingHover = false;
  };

  /** True when `screen` is within `CLOSE_PX` of the first node and the path has at least 2 nodes. */
  const overFirst = (screen: Point, ctx: ToolContext): boolean => {
    const first = nodes[0];
    if (first === undefined || nodes.length < 2) return false;
    const fs = ctx.viewport.toScreen(first.p);
    return Math.hypot(fs.x - screen.x, fs.y - screen.y) <= CLOSE_PX;
  };

  /** Where `e` lands: snapped, then (Shift) on a 45° step from `anchor`. */
  const place = (e: ToolPointer, ctx: ToolContext, anchor: Point | null): Point => {
    const s = (snapper ??= ctx.snapper(continuing ? [continuing.id] : [])).point(e.page, e).p;
    if (!e.shift || anchor === null) return s;
    const d = lineDelta({ x: s.x - anchor.x, y: s.y - anchor.y }, true);
    return { x: anchor.x + d.x, y: anchor.y + d.y };
  };

  const finish = (ctx: ToolContext, closed: boolean) => {
    const drawn = nodes;
    const cont = continuing;
    reset();
    ctx.setOverlay(null);
    if (drawn.length < 2) return;
    if (cont !== null) {
      if (!closed && !cont.modified) return;
      const toLocal = (pt: Point) => applyToPoint(cont.inv, pt);
      const points: PathPoint[] = drawn.map((n) => ({
        ...toLocal(n.p),
        in: n.in === null ? null : toLocal(n.in),
        out: n.out === null ? null : toLocal(n.out),
        kind: n.kind,
      }));
      void execEdit(
        ctx.store,
        (doc: VectorDocument) => {
          const existing = findNode(doc, cont.id)?.node;
          if (!existing || existing.type !== "path" || !isEditable(doc, cont.id)) return [];
          const subpaths = existing.subpaths.map((sp, i) => (i === cont.subpathIndex ? { closed, points } : sp));
          return [{ type: "updateNode", id: cont.id, patch: { subpaths } }];
        },
        "Trazado",
      ).then((done) => {
        if (done) ctx.selection.set([cont.id]);
      });
      return;
    }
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
        const rawNode = createPath(
          {
            id,
            transform: { x: origin.x, y: origin.y, rotation: 0, scaleX: 1, scaleY: 1 },
            subpaths: [{ closed, points }],
            // An open path has no fill: a line's style.
            ...(closed ? {} : { style: defaultStyle("line", mode) }),
          },
          mode,
        );
        const paint = ctx.activePaint?.();
        const node = closed
          ? applyActivePaintToNode(rawNode, paint, mode)
          : paint?.stroke
            ? { ...rawNode, style: { ...rawNode.style, stroke: paint.stroke } }
            : rawNode;
        return createCommands(pickTarget(doc, ctx.selection, ctx.drawMode?.() ?? "normal"), node, doc);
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

    cursorAt(h, ctx) {
      if (h.screen === null || press !== null) return "crosshair";
      if (nodes.length >= 2 && overFirst(h.screen, ctx)) return PEN_CLOSE_CURSOR;
      if (nodes.length === 0) {
        const doc = ctx.store.displayDocument;
        if (doc !== null && findOpenEndpoint(doc, h.screen, ctx) !== null) return PEN_CONTINUE_CURSOR;
      }
      return "crosshair";
    },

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
        ...(closingHover && press === null ? { closeTarget: nodes[0]!.p } : {}),
      };
      return o;
    },

    onPointerDown(e, ctx) {
      const doc = ctx.store.getSnapshot().document;
      if (doc === null) return;
      if (nodes.length === 0) {
        const hit = findOpenEndpoint(doc, e.screen, ctx);
        if (hit !== null) {
          const sub = hit.node.subpaths[hit.subpathIndex]!;
          const worldPts: Node[] = sub.points.map((pt) => ({
            p: applyToPoint(hit.world, { x: pt.x, y: pt.y }),
            in: pt.in === null ? null : applyToPoint(hit.world, pt.in),
            out: pt.out === null ? null : applyToPoint(hit.world, pt.out),
            kind: pt.kind,
          }));
          if (hit.end === "start") {
            worldPts.reverse();
            for (const n of worldPts) [n.in, n.out] = [n.out, n.in];
          }
          nodes = worldPts;
          continuing = { id: hit.node.id, subpathIndex: hit.subpathIndex, inv: hit.inv, modified: false };
          snapper = ctx.snapper([hit.node.id]);
          press = { screen: e.screen, closing: false, dragged: false };
          closingHover = false;
          show(ctx);
          return;
        }
      }
      snapper = ctx.snapper(continuing ? [continuing.id] : []);
      const first = nodes[0];
      const closing = overFirst(e.screen, ctx);
      const sole = nodes.length === 1 && Math.hypot(ctx.viewport.toScreen(first!.p).x - e.screen.x, ctx.viewport.toScreen(first!.p).y - e.screen.y) <= CLOSE_PX;
      // A press on the only node would add a zero-length duplicate: ignored.
      if (sole) return;
      press = { screen: e.screen, closing, dragged: false };
      if (!closing) {
        const last = nodes[nodes.length - 1];
        nodes.push({ p: place(e, ctx, last?.p ?? null), in: null, out: null, kind: "corner" });
        if (continuing !== null) continuing.modified = true;
        closingHover = false;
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
      if (continuing !== null) continuing.modified = true;
      hover = null;
      closingHover = false;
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
      if (overFirst(e.screen, ctx)) {
        hover = { ...nodes[0]!.p };
        closingHover = true;
      } else {
        hover = place(e, ctx, nodes[nodes.length - 1]!.p);
        closingHover = false;
      }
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
      if (continuing !== null) continuing.modified = true;
      closingHover = false;
      if (nodes.length === 0) discard(ctx);
      else show(ctx);
      return true;
    },

    onDeactivate(ctx) {
      finish(ctx, false);
    },
  };
}
