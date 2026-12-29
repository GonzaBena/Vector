import {
  convertColor,
  createEllipse,
  createGroup,
  createLayer,
  createLine,
  createRect,
  findContainer,
  findNode,
  fromTransform,
  invert,
  isEditable,
  multiply,
  newId,
  nodeWorldMatrix,
  type Box,
  type Command,
  type Layer,
  type Matrix,
  type Point,
  type SceneNode,
  type Transform,
  type VectorDocument,
} from "@vector/core";
import { hasSnapVisuals, landedGuides, type Snapper } from "../edit/snapper";
import { execEdit } from "../edit/run-edit";
import type { Selection } from "../edit/selection";
import type { ActivePaint, DrawMode } from "../view/view-state";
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

export type LayerTarget = { kind: "layer"; id: string; index?: number } | { kind: "new"; layer: Layer };

/** Where the new node goes: an existing layer (optionally at an index), a new layer, or inside a clip group. */
export type Target =
  | LayerTarget
  | { kind: "clipGroup"; groupId: string }
  | { kind: "wrapClip"; parentId: string; index: number; maskId: string; groupId: string };

const usable = (l: Layer) => l.visible && !l.locked;
const CLIPPABLE = new Set<SceneNode["type"]>(["rect", "ellipse", "path", "text"]);

export function pickTarget(doc: VectorDocument, selection: Selection): LayerTarget;
export function pickTarget(doc: VectorDocument, selection: Selection, drawMode: DrawMode): Target;
/**
 * Picks where a newly drawn node lands according to the active drawing mode:
 * - `"normal"`: top of active free layer (or new layer).
 * - `"behind"`: directly behind the first selected top-level layer child, or bottom (`index: 0`) of the active free layer.
 * - `"inside"`: inside the active clip group, or wraps a single selected clippable shape into a new clip group.
 */
export function pickTarget(doc: VectorDocument, selection: Selection, drawMode: DrawMode = "normal"): Target {
  if (drawMode === "inside") {
    if (selection.scope !== null) {
      const scoped = findNode(doc, selection.scope)?.node;
      if (scoped?.type === "group" && scoped.clip && isEditable(doc, scoped.id)) {
        return { kind: "clipGroup", groupId: scoped.id };
      }
    }
    if (selection.ids.length === 1) {
      const f = findNode(doc, selection.ids[0]!);
      if (f && isEditable(doc, f.node.id)) {
        if (f.node.type === "group" && f.node.clip) {
          return { kind: "clipGroup", groupId: f.node.id };
        }
        if ("type" in f.parent && f.parent.type === "group" && f.parent.clip && isEditable(doc, f.parent.id)) {
          return { kind: "clipGroup", groupId: f.parent.id };
        }
        if (CLIPPABLE.has(f.node.type)) {
          return { kind: "wrapClip", parentId: f.parent.id, index: f.index, maskId: f.node.id, groupId: newId() };
        }
      }
    }
  }

  if (drawMode === "behind") {
    for (const id of selection.ids) {
      const f = findNode(doc, id);
      if (f && !("type" in f.parent) && usable(f.parent)) {
        return { kind: "layer", id: f.parent.id, index: f.index };
      }
    }
  }

  const activeId = selection.activeLayer(doc);
  const active = doc.layers.find((l) => l.id === activeId);
  const layer = active && usable(active) ? active : doc.layers.find(usable);
  if (layer) {
    return drawMode === "behind" ? { kind: "layer", id: layer.id, index: 0 } : { kind: "layer", id: layer.id };
  }
  return { kind: "new", layer: createLayer(NEW_LAYER) };
}

/** Whether `target` can still take the node in `doc`. */
export function targetOk(doc: VectorDocument, t: Target): boolean {
  if (t.kind === "new") return true;
  if (t.kind === "layer") {
    const l = doc.layers.find((x) => x.id === t.id);
    return l !== undefined && usable(l);
  }
  if (t.kind === "clipGroup") {
    const g = findNode(doc, t.groupId)?.node;
    return g?.type === "group" && g.clip === true && isEditable(doc, g.id);
  }
  const mask = findNode(doc, t.maskId);
  return mask !== null && isEditable(doc, t.maskId) && findContainer(doc, t.parentId) !== null;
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

function matrixToTransform(m: Matrix): Transform | null {
  const sx = Math.hypot(m[0], m[1]);
  const sy = Math.hypot(m[2], m[3]);
  if (sx < 1e-9 || sy < 1e-9) return null;
  const det = m[0] * m[3] - m[1] * m[2];
  return {
    x: m[4],
    y: m[5],
    rotation: (Math.atan2(m[1], m[0]) * 180) / Math.PI,
    scaleX: sx,
    scaleY: det < 0 ? -sy : sy,
  };
}

/** Converts `node`'s page-space transform into `parentId`'s local coordinates when `parentId` is a group. */
function inParentCoords(doc: VectorDocument | undefined, parentId: string, node: SceneNode): SceneNode {
  if (!doc) return node;
  const parentFound = findNode(doc, parentId);
  if (!parentFound) return node; // parent is a top-level layer (identity world matrix)
  const world = nodeWorldMatrix(doc, parentId);
  const inv = invert(world);
  if (!inv) return node;
  const localT = matrixToTransform(multiply(inv, fromTransform(node.transform)));
  if (!localT) return node;
  return { ...node, transform: localT };
}

/** Applies the user's explicit `activePaint` (if set) to a newly created shape or line. */
export function applyActivePaintToNode(
  node: SceneNode,
  paint: ActivePaint | null | undefined,
  mode: VectorDocument["colorMode"],
): SceneNode {
  if (!paint || !("style" in node)) return node;
  const stroke = paint.stroke
    ? { ...paint.stroke, color: convertColor(paint.stroke.color, mode) }
    : null;
  if (node.type === "line") {
    return stroke ? { ...node, style: { ...node.style, fill: null, stroke } } : node;
  }
  const fill = paint.fill ? convertColor(paint.fill, mode) : null;
  const fillGradient = paint.fillGradient
    ? {
        ...paint.fillGradient,
        stops: paint.fillGradient.stops.map((s) => ({ ...s, color: convertColor(s.color, mode) })),
      }
    : undefined;
  return {
    ...node,
    style: {
      ...node.style,
      fill,
      ...(fillGradient ? { fillGradient } : {}),
      stroke,
    },
  };
}

/**
 * The node a drag from `from` to `e` draws, with id `id`. Alt draws from the center (the press is
 * the middle of the shape); the style uses `activePaint` when set, else the document color mode's default.
 */
function shapeNode(
  kind: ShapeKind,
  id: string,
  from: Point,
  e: ToolPointer,
  doc: VectorDocument,
  paint?: ActivePaint | null,
): SceneNode {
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
    return applyActivePaintToNode(createLine({ id, transform: at(a.x, a.y), points }, mode), paint, mode);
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
  const created = kind === "rect" ? createRect(box, mode) : createEllipse(box, mode);
  return applyActivePaintToNode(created, paint, mode);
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

/** The commands that add `node` at `t` (creating a layer or clip group first when needed). */
export function createCommands(t: Target, node: SceneNode, doc?: VectorDocument): Command[] {
  if (t.kind === "layer") {
    return [{ type: "createNode", parentId: t.id, ...(t.index !== undefined ? { index: t.index } : {}), node }];
  }
  if (t.kind === "new") {
    return [
      { type: "createLayer", layer: t.layer },
      { type: "createNode", parentId: t.layer.id, node },
    ];
  }
  if (t.kind === "clipGroup") {
    return [{ type: "createNode", parentId: t.groupId, node: inParentCoords(doc, t.groupId, node) }];
  }
  const maskFound = doc ? findNode(doc, t.maskId) : null;
  const parentId = maskFound ? maskFound.parent.id : t.parentId;
  const idx = maskFound ? maskFound.index : t.index;
  const group = createGroup([], { id: t.groupId, clip: true });
  return [
    { type: "createNode", parentId, index: idx, node: group },
    { type: "moveNode", id: t.maskId, parentId: t.groupId, index: 0 },
    { type: "createNode", parentId: t.groupId, node: inParentCoords(doc, parentId, node) },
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
      target = pickTarget(doc, ctx.selection, ctx.drawMode?.() ?? "normal");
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
      const node = shapeNode(kind, id, from, { ...e, page: end.p }, doc, ctx.activePaint?.());
      ctx.store.setPreview(commands(target, node, doc));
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
      const paint = ctx.activePaint?.();
      void execEdit(
        ctx.store,
        (now) => {
          if (targetOk(now, t)) return commands(t, shapeNode(kind, nodeId, start, end, now, paint), now);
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
