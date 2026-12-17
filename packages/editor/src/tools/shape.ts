import {
  createEllipse,
  createLayer,
  createLine,
  createRect,
  newId,
  type Box,
  type Command,
  type Layer,
  type Point,
  type SceneNode,
  type VectorDocument,
} from "@vector/core";
import { hasSnapVisuals, landedGuides, type Snapper } from "../edit/snapper";
import { execEdit } from "../edit/run-edit";
import type { Selection } from "../edit/selection";
import type { Tool, ToolContext, ToolPointer } from "./types";

export type ShapeKind = "rect" | "ellipse" | "line";

/** A drag shorter than this (mm, both axes) is a click: it creates nothing. */
const CLICK_MM = 0.5;

const LABELS: Record<ShapeKind, string> = { rect: "Rectángulo", ellipse: "Elipse", line: "Línea" };

/** The name of the layer made for a document without a free one. */
const NEW_LAYER = "Capa 1";

/** Shift on a line: the 8 directions of 45° steps, as integer vectors (exact projections). */
const DIRECTIONS: readonly Point[] = [
  { x: 1, y: 0 },
  { x: 1, y: 1 },
  { x: 0, y: 1 },
  { x: -1, y: 1 },
  { x: -1, y: 0 },
  { x: -1, y: -1 },
  { x: 0, y: -1 },
  { x: 1, y: -1 },
];

/** Where the new node goes: an existing layer, or one the same edit creates first. */
export type Target = { kind: "layer"; id: string } | { kind: "new"; layer: Layer };

const usable = (l: Layer) => l.visible && !l.locked;

/** The active layer if it is free, else the first free layer, else a new one. */
export function pickTarget(doc: VectorDocument, selection: Selection): Target {
  const activeId = selection.activeLayer(doc);
  const active = doc.layers.find((l) => l.id === activeId);
  const layer = active && usable(active) ? active : doc.layers.find(usable);
  return layer ? { kind: "layer", id: layer.id } : { kind: "new", layer: createLayer(NEW_LAYER) };
}

/** Whether `target` can still take the node in `doc`. */
export function targetOk(doc: VectorDocument, t: Target): boolean {
  if (t.kind === "new") return true;
  const l = doc.layers.find((x) => x.id === t.id);
  return l !== undefined && usable(l);
}

/** The line's end for a drag `d`: with Shift, projected on the nearest 45° direction. */
export function lineDelta(d: Point, shift: boolean): Point {
  if (!shift) return d;
  const k = (Math.round(Math.atan2(d.y, d.x) / (Math.PI / 4)) + 8) % 8;
  const v = DIRECTIONS[k]!;
  const t = (d.x * v.x + d.y * v.y) / (v.x * v.x + v.y * v.y);
  return { x: t * v.x + 0, y: t * v.y + 0 };
}

/** The drag `d` for a box: with Shift, both sides as long as the longer one (keeping each side's direction). */
function boxDelta(d: Point, shift: boolean): Point {
  if (!shift) return d;
  const s = Math.max(Math.abs(d.x), Math.abs(d.y));
  return { x: d.x < 0 ? -s : s, y: d.y < 0 ? -s : s };
}

/**
 * The node a drag from `from` to `e` draws, with id `id`. Alt draws from the center (the press is
 * the middle of the shape); the style is the core factory's in the document's color mode.
 */
function shapeNode(kind: ShapeKind, id: string, from: Point, e: ToolPointer, doc: VectorDocument): SceneNode {
  const raw = { x: e.page.x - from.x, y: e.page.y - from.y };
  const mode = doc.colorMode;
  const at = (x: number, y: number) => ({ x, y, rotation: 0, scaleX: 1, scaleY: 1 });
  if (kind === "line") {
    const d = lineDelta(raw, e.shift);
    const a = e.alt ? { x: from.x - d.x, y: from.y - d.y } : from;
    const b = { x: from.x + d.x, y: from.y + d.y };
    const points: [Point, Point] = [
      { x: 0, y: 0 },
      { x: b.x - a.x, y: b.y - a.y },
    ];
    return createLine({ id, transform: at(a.x, a.y), points }, mode);
  }
  const d = boxDelta(raw, e.shift);
  const a = e.alt ? { x: from.x - d.x, y: from.y - d.y } : from;
  const b = { x: from.x + d.x, y: from.y + d.y };
  const box = {
    id,
    transform: at(Math.min(a.x, b.x), Math.min(a.y, b.y)),
    width: Math.abs(b.x - a.x),
    height: Math.abs(b.y - a.y),
  };
  return kind === "rect" ? createRect(box, mode) : createEllipse(box, mode);
}

/** The page box a new shape covers (a line: the box of its two points). */
function nodeSpan(node: SceneNode): Box {
  if (node.type === "line") {
    const [p, q] = node.points;
    const x = node.transform.x;
    const y = node.transform.y;
    const bx = Math.min(x + p.x, x + q.x);
    const by = Math.min(y + p.y, y + q.y);
    return { x: bx, y: by, width: Math.abs(q.x - p.x), height: Math.abs(q.y - p.y) };
  }
  const n = node as SceneNode & { width: number; height: number };
  return { x: n.transform.x, y: n.transform.y, width: n.width, height: n.height };
}

const isClick = (from: Point, e: ToolPointer) =>
  Math.abs(e.page.x - from.x) < CLICK_MM && Math.abs(e.page.y - from.y) < CLICK_MM;

/** The commands that add `node` at `t` (creating the layer first when `t` is a new one). */
export function createCommands(t: Target, node: SceneNode): Command[] {
  if (t.kind === "layer") return [{ type: "createNode", parentId: t.id, node }];
  return [
    { type: "createLayer", layer: t.layer },
    { type: "createNode", parentId: t.layer.id, node },
  ];
}

const LOST_LAYER = "La capa se bloqueó, se ocultó o ya no existe";

/**
 * Rectángulo (M), Elipse (L) and Línea (\). Dragging draws from the press (Shift: a square or a
 * circle, or a line in 45° steps; Alt: from the center). The drag is a preview; releasing sends
 * one edit that adds the node at the top of the active layer (if it is locked or hidden, the first
 * free layer; with none, the same edit creates Capa 1 first) and selects it. The tool stays
 * active. A drag under 0.5 mm is a click and creates nothing; Esc or a pointercancel cancel.
 */
export function shapeTool(kind: ShapeKind): Tool {
  let from: Point | null = null;
  let target: Target | null = null;
  let id: string | null = null;
  let dragging = false;
  /** Where the press was before snapping (a click is judged by it). */
  let pressed: Point | null = null;
  let snapper: Snapper | null = null;

  const reset = () => {
    pressed = null;
    snapper = null;
    from = null;
    target = null;
    id = null;
    dragging = false;
  };

  /** Ends the gesture without sending anything. */
  const cancel = (ctx: ToolContext) => {
    const shown = dragging;
    reset();
    if (shown) ctx.store.setPreview(null);
    ctx.setOverlay(null);
  };

  const commands = createCommands;

  const lostLayer = (ctx: ToolContext) =>
    ctx.store.report({ kind: "error", code: "LAYER_GONE", message: LOST_LAYER });

  return {
    id: kind,
    cursor: "crosshair",

    onPointerDown(e, ctx) {
      reset();
      const doc = ctx.store.getSnapshot().document;
      if (doc === null) return;
      snapper = ctx.snapper([]);
      pressed = e.page;
      from = snapper.point(e.page, e).p;
      target = pickTarget(doc, ctx.selection);
      // Made once: the preview, the commit and the selection share it.
      id = newId();
    },

    onPointerMove(e, ctx) {
      if (from === null || target === null || id === null || pressed === null || snapper === null) return;
      if (!dragging && isClick(pressed, e)) return;
      const doc = ctx.store.getSnapshot().document;
      if (doc === null) return;
      if (!targetOk(doc, target)) {
        const shown = dragging;
        cancel(ctx);
        if (shown) lostLayer(ctx);
        return;
      }
      dragging = true;
      const end = snapper.point(e.page, e);
      const node = shapeNode(kind, id, from, { ...e, page: end.p }, doc);
      ctx.store.setPreview(commands(target, node));
      // Shift and Alt may move the end elsewhere: only the guides the shape lands on.
      const guides = landedGuides(end.guides, nodeSpan(node));
      const snapVisuals = guides.length === end.guides.length && hasSnapVisuals(end.visuals) ? end.visuals : undefined;
      ctx.setOverlay(
        guides.length > 0 || snapVisuals
          ? { ...(guides.length > 0 ? { guides } : {}), ...(snapVisuals ? { snapVisuals } : {}) }
          : null,
      );
    },

    onPointerUp(e, ctx) {
      if (from === null || target === null || id === null || pressed === null || snapper === null) return;
      const start = from;
      const raw = pressed;
      const snap = snapper;
      const t = target;
      const nodeId = id;
      const wasDragging = dragging;
      reset();
      ctx.setOverlay(null);
      if (isClick(raw, e)) {
        if (wasDragging) ctx.store.setPreview(null);
        return;
      }
      const end: ToolPointer = { ...e, page: snap.point(e.page, e).p };
      // The commit may wait behind another edit; by its turn the layer may be gone, locked or
      // hidden: then nothing is sent.
      void execEdit(
        ctx.store,
        (now) => {
          if (targetOk(now, t)) return commands(t, shapeNode(kind, nodeId, start, end, now));
          ctx.store.setPreview(null);
          lostLayer(ctx);
          return [];
        },
        LABELS[kind],
      ).then((done) => {
        if (done) ctx.selection.set([nodeId]);
      });
    },

    onPointerCancel(ctx) {
      if (from !== null) cancel(ctx);
    },

    onKey(e, ctx) {
      if (e.key !== "Escape" || from === null) return false;
      cancel(ctx);
      return true;
    },
  };
}
