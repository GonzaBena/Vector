import {
  applyToPoint,
  cornerRadiusCommands,
  cornerWidgets,
  deleteNodesCommands,
  dragPathCornerRadius,
  dragRadius,
  effectiveRadius,
  editsAsPath,
  findNode,
  insertNodeCommands,
  isEditable,
  moveHandleCommands,
  moveNodesCommands,
  nodePositions,
  nodeWorldMatrix,
  hitTest,
  pathCornerWidgets,
  pathHit,
  rectCornerOf,
  roundPathCornersCommands,
  selectionBox,
  setNodeKindCommands,
  type Box,
  type Command,
  type Corner,
  type Guide,
  type Handle,
  type HandleRef,
  type NodeRef,
  type Point,
  type SceneNode,
  type SnapVisuals,
  type VectorDocument,
} from "@vector/core";
import { execEdit } from "../edit/run-edit";
import { hasSnapVisuals, type Snapper } from "../edit/snapper";
import { handleCursor, ROTATE_CURSOR } from "../view/cursors";
import { frameGeometry, handleAt, sizeLabel } from "../view/handles";
import { nodeKey, nodesOverlay } from "./nodes-overlay";
import { frameCursor, HIT_PX, moveDrag, resizeDrag, rotateDrag } from "./select";
import type { MeasureText, Tool, ToolContext, ToolPointer } from "./types";

/** A drag shorter than this (screen px, both axes) is a click. */
const CLICK_PX = 3;
/** A corner widget sits this far (screen px) from its corner when the radius is smaller. */
const WIDGET_MIN_PX = 12;
export const CONVERT_HINT = "Convertí a trayecto (Ctrl+Shift+O) para editar sus nodos";

type Sel = { id: string; ref: NodeRef };
type Grab =
  | { kind: "nodes"; pivot: Point }
  | { kind: "handle"; id: string; ref: HandleRef; origin: Point }
  | { kind: "segment"; id: string; subpath: number; segment: number; t: number; move: string[] }
  | { kind: "corner"; id: string; grabbed: Corner; corners: Corner[]; start: number; selected: boolean }
  | { kind: "pathCorner"; id: string; grabbed: NodeRef; refs: NodeRef[] }
  | { kind: "marquee"; base: Sel[] }
  /** A press on an object's body (or a segment, `move` there): a drag moves `ids` whole. */
  | { kind: "object"; ids: string[]; frame?: boolean }
  /** Image selection frame handles: resize and rotate behave just like the Select tool. */
  | { kind: "resize"; ids: string[]; handle: Handle; anchor: Point }
  | { kind: "rotate"; ids: string[]; center: Point; rotation: number };
/** What a press without a drag does. */
type Click =
  | { kind: "toggle" | "only"; node: Sel }
  | { kind: "type"; node: Sel }
  | { kind: "toggleObject" | "onlyObject"; id: string }
  | { kind: "clear" }
  | null;

const boxOf = (a: Point, b: Point): Box => ({
  x: Math.min(a.x, b.x),
  y: Math.min(a.y, b.y),
  width: Math.abs(b.x - a.x),
  height: Math.abs(b.y - a.y),
});
const inside = (b: Box, p: Point) => p.x >= b.x && p.x <= b.x + b.width && p.y >= b.y && p.y <= b.y + b.height;
const sameNode = (a: Sel, b: Sel) => a.id === b.id && a.ref.subpath === b.ref.subpath && a.ref.point === b.ref.point;

/** Whether `id` can be edited node by node: a path, a line, or a rect without size or radius bindings. */
const editsNodes = (doc: VectorDocument, id: string) => editsAsPath(doc, id) && isEditable(doc, id);
/** Whether `id` cannot be edited node by node (text, image, ellipse, reference, bound rect) and uses a selection frame. */
const usesFrame = (doc: VectorDocument, id: string) => {
  const node = findNode(doc, id)?.node;
  return node !== undefined && node.type !== "group" && !editsAsPath(doc, id);
};

/**
 * The objects the tool works on for the selection `ids`: each id, and for a group everything inside
 * it (nested groups too), as Illustrator's Direct Selection does with a selected group.
 */
function reach(doc: VectorDocument, ids: readonly string[]): string[] {
  const out = new Set<string>();
  const add = (node: SceneNode) => {
    out.add(node.id);
    if (node.type === "group") for (const c of node.children) add(c);
  };
  for (const id of ids) {
    const node = findNode(doc, id)?.node;
    if (node) add(node);
  }
  return [...out];
}

/**
 * What a drag from object `id` moves: every selected object when `id` is one of them, else (an
 * object inside a selected group) only `id`.
 */
function movers(ctx: ToolContext, id: string): string[] {
  return ctx.selection.ids.includes(id) ? [...ctx.selection.ids] : [id];
}

/** The deepest object under `p`, going into groups without entering them (locked ones are never picked). */
export function deepestHit(doc: VectorDocument, p: Point, tol: number, measureText: MeasureText): string | null {
  let hit = hitTest(doc, p, tol, measureText);
  for (;;) {
    const node = hit === null ? null : findNode(doc, hit)?.node;
    if (!node || node.type !== "group") return hit;
    hit = hitTest(doc, p, tol, measureText, { scope: node.id });
  }
}

export type NodesOptions = {
  /** Called on double-clicking a text node in the Nodes tool (e.g. to enter inline text editing). */
  onDoubleClickText?: (node: SceneNode, ctx: ToolContext) => boolean;
};

/**
 * Nodos (A). Shows the nodes of the selected paths and lines (the handles of the selected nodes).
 * A click on an object selects it (the deepest one under the pointer); on a node selects it (Shift
 * adds or removes); on a segment inserts a node; a drag from empty space selects the nodes inside
 * the box. Non-path objects (text, images, ellipses, references, bound rects) show a normal
 * selection frame and can be selected, moved, resized and rotated directly (even inside groups).
 * Dragging nodes or a handle (Alt: breaks the symmetry) is a preview, released it sends one edit,
 * Esc cancels it. A double click on a node switches corner/smooth; Supr deletes the selected nodes.
 * Esc deselects the nodes, and then goes back to Seleccionar.
 */
export function nodesTool(options: NodesOptions = {}): Tool {
  let nodes: Sel[] = [];
  let start: ToolPointer | null = null;
  let grab: Grab | null = null;
  let click: Click = null;
  let dragging = false;
  let unwatch: (() => void) | null = null;
  let held: string | null = null;
  let snapper: Snapper | null = null;
  /** The objects the gesture edits. */
  let ids: string[] = [];
  /** Which corners were rounded, per rect with selected nodes, when its refs were last checked. */
  let rounded = new Map<string, string>();

  const reset = () => {
    unwatch?.();
    unwatch = null;
    start = null;
    grab = null;
    click = null;
    dragging = false;
    held = null;
    snapper = null;
    ids = [];
  };

  const cancel = (ctx: ToolContext) => {
    const previewing = dragging && grab !== null && grab.kind !== "marquee";
    reset();
    if (previewing) ctx.store.setPreview(null);
    ctx.setOverlay(null);
  };

  /** The selected path and line objects that can still be edited. */
  const targets = (doc: VectorDocument, ctx: ToolContext) => reach(doc, ctx.selection.ids).filter((id) => editsNodes(doc, id));

  /** Selection frame when the selection is made solely of editable non-path objects (behaves like Select). */
  const objectFrame = (doc: VectorDocument, ctx: ToolContext) => {
    const selIds = ctx.selection.ids;
    if (selIds.length === 0 || !selIds.every((id) => usesFrame(doc, id) && isEditable(doc, id))) return null;
    return selectionBox(doc, [...selIds], ctx.measureText);
  };

  /**
   * Drops the selected nodes that no longer exist (or whose object is no longer selected), and all
   * of a rect's when its rounded corners changed since they were checked (its refs now name other
   * nodes: a rounded corner has two).
   */
  const prune = (doc: VectorDocument | null, ctx: ToolContext) => {
    const have = new Map<string, Set<string>>();
    const reached = new Set(doc === null ? [] : reach(doc, ctx.selection.ids));
    const keys = (id: string) => {
      let s = have.get(id);
      if (!s) have.set(id, (s = new Set(doc === null || !reached.has(id) ? [] : nodePositions(doc, id).map((n) => nodeKey(id, n.ref)))));
      return s;
    };
    const now = new Map<string, string>();
    const shifted = new Set<string>();
    for (const id of new Set(nodes.map((n) => n.id))) {
      const r = doc === null ? undefined : roundedOf(doc, id);
      if (r === undefined) continue;
      const seen = rounded.get(id);
      if (seen !== undefined && seen !== r) shifted.add(id);
      else now.set(id, r);
    }
    nodes = nodes.filter((n) => !shifted.has(n.id) && keys(n.id).has(nodeKey(n.id, n.ref)));
    rounded = now;
  };

  /** Which corners of rect `id` are rounded (they decide its nodes), or undefined when it is not a rect. */
  const roundedOf = (doc: VectorDocument, id: string): string | undefined => {
    const rect = findNode(doc, id)?.node;
    if (!rect || rect.type !== "rect") return undefined;
    return ([0, 1, 2, 3] as const).map((c) => (effectiveRadius(rect, c) > 0 ? "1" : "0")).join("");
  };

  /** The nodes of rect `id` on the given corners. */
  const cornerNodes = (doc: VectorDocument, id: string, corners: readonly Corner[]): Sel[] => {
    const rect = findNode(doc, id)?.node;
    if (!rect || rect.type !== "rect") return [];
    return nodePositions(doc, id)
      .filter((n) => corners.includes(rectCornerOf(rect, n.ref)))
      .map((n) => ({ id, ref: n.ref }));
  };

  const watch = (ctx: ToolContext, whole = false) => {
    let seen = ctx.store.getSnapshot().document;
    unwatch = ctx.store.subscribe(() => {
      const doc = ctx.store.getSnapshot().document;
      if (doc === seen) return;
      seen = doc;
      prune(doc, ctx);
      const lost = ids.find((id) => doc === null || (whole ? !isEditable(doc, id) : !editsNodes(doc, id)));
      if (lost === undefined) return;
      const shown = dragging;
      cancel(ctx);
      if (shown) report(ctx, doc, lost);
    });
  };

  const report = (ctx: ToolContext, doc: VectorDocument | null, lost: string) => {
    const gone = doc === null || findNode(doc, lost) === null;
    ctx.store.report({ kind: "error", code: "NODE_GONE", message: gone ? "El objeto ya no existe" : "El objeto se bloqueó" });
  };

  /** The nodes of each object being moved. */
  const byObject = () => {
    const m = new Map<string, NodeRef[]>();
    for (const n of nodes) m.set(n.id, [...(m.get(n.id) ?? []), n.ref]);
    return m;
  };

  /** The commands of the drag from `from` to `e`, the snap guides, and any angle label to show. */
  const edit = (
    doc: VectorDocument,
    from: Point,
    e: ToolPointer,
    g: Grab,
    snap: Snapper | null,
    ctx: ToolContext,
  ): { commands: Command[]; guides: Guide[]; snapVisuals?: SnapVisuals; label?: string } => {
    if (g.kind === "object" || g.kind === "segment") {
      const move = g.kind === "object" ? g.ids : g.move;
      return move.length === 0 ? { commands: [], guides: [] } : moveDrag(doc, move, from, e, ctx, snap);
    }
    if (g.kind === "resize") return resizeDrag(doc, g.ids, g.handle, g.anchor, from, e, ctx, snap);
    if (g.kind === "rotate") return { ...rotateDrag(doc, g.ids, g.center, g.rotation, from, e), guides: [] };
    const delta = { x: e.page.x - from.x, y: e.page.y - from.y };
    if (g.kind === "nodes") {
      const want = { x: g.pivot.x + delta.x, y: g.pivot.y + delta.y };
      const s = snap ? snap.point(want, e) : { p: want, guides: [] };
      const snapVisuals = hasSnapVisuals(s.visuals) ? s.visuals : undefined;
      const dx = s.p.x - g.pivot.x;
      const dy = s.p.y - g.pivot.y;
      if (dx === 0 && dy === 0) return { commands: [], guides: s.guides, ...(snapVisuals ? { snapVisuals } : {}) };
      const commands = [...byObject()].flatMap(([id, refs]) => moveNodesCommands(doc, id, refs, dx, dy));
      return { commands, guides: s.guides, ...(snapVisuals ? { snapVisuals } : {}) };
    }
    if (g.kind === "handle") {
      const want = { x: g.origin.x + delta.x, y: g.origin.y + delta.y };
      const s = snap ? snap.point(want, e) : { p: want, guides: [] };
      const snapVisuals = hasSnapVisuals(s.visuals) ? s.visuals : undefined;
      return { commands: moveHandleCommands(doc, g.id, g.ref, s.p, { breakSymmetry: e.alt }), guides: s.guides, ...(snapVisuals ? { snapVisuals } : {}) };
    }
    if (g.kind === "corner") {
      return { commands: cornerRadiusCommands(doc, g.id, g.corners, dragRadius(doc, g.id, g.grabbed, g.start, delta)), guides: [] };
    }
    if (g.kind === "pathCorner") {
      const r = dragPathCornerRadius(doc, g.id, g.grabbed, delta);
      return { commands: roundPathCornersCommands(doc, g.id, g.refs, r), guides: [] };
    }
    return { commands: [], guides: [] };
  };

  /** The corners of rect `id` the widgets act on: those of its selected nodes, else all four. */
  const cornersOf = (doc: VectorDocument, id: string): Corner[] => {
    const rect = findNode(doc, id)?.node;
    if (!rect || rect.type !== "rect") return [];
    const set = new Set<Corner>(nodes.filter((n) => n.id === id).map((n) => rectCornerOf(rect, n.ref)));
    return set.size === 0 ? [0, 1, 2, 3] : [...set].sort((a, b) => a - b);
  };

  /**
   * The corner widgets of the selected rects and sharp path vertices, in page mm.
   * During a widget drag its object keeps the grabbed corners.
   */
  const widgets = (doc: VectorDocument, ctx: ToolContext): Array<
    { kind: "rect"; id: string; corner: Corner; p: Point } | { kind: "path"; id: string; ref: NodeRef; p: Point }
  > => {
    type Widget =
      | { kind: "rect"; id: string; corner: Corner; p: Point }
      | { kind: "path"; id: string; ref: NodeRef; p: Point };
    const k = ctx.viewport.pxPerMm();
    return targets(doc, ctx).flatMap((id): Widget[] => {
      const node = findNode(doc, id)?.node;
      if (!node) return [];
      if (node.type === "rect") {
        const [a, b, c, d] = nodeWorldMatrix(doc, id);
        if (Math.min(node.width * Math.hypot(a, b), node.height * Math.hypot(c, d)) * k < 2 * WIDGET_MIN_PX) return [];
        const corners = grab?.kind === "corner" && grab.id === id ? grab.corners : cornersOf(doc, id);
        return cornerWidgets(doc, id, corners, WIDGET_MIN_PX / k).map((w) => ({ kind: "rect" as const, id, ...w }));
      }
      if (node.type === "path") {
        const selectedRefs =
          grab?.kind === "pathCorner" && grab.id === id
            ? grab.refs
            : nodes.filter((n) => n.id === id).map((n) => n.ref);
        return pathCornerWidgets(doc, id, WIDGET_MIN_PX / k, selectedRefs.length > 0 ? selectedRefs : undefined).map((w) => ({
          kind: "path" as const,
          id,
          ref: w.ref,
          p: w.p,
        }));
      }
      return [];
    });
  };

  /**
   * The node or handle of the selected objects under `p`: corner widgets (unless a node is at least
   * as close), then handles of selected nodes, nodes, segments.
   */
  const grabAt = (doc: VectorDocument, p: Point, tol: number, ctx: ToolContext) => {
    let widget:
      | { kind: "rect"; id: string; corner: Corner; d: number }
      | { kind: "path"; id: string; ref: NodeRef; d: number }
      | null = null;
    for (const w of widgets(doc, ctx).reverse()) {
      const d = Math.hypot(w.p.x - p.x, w.p.y - p.y);
      if (d <= tol && (!widget || d < widget.d)) {
        widget = w.kind === "rect" ? { kind: "rect", id: w.id, corner: w.corner, d } : { kind: "path", id: w.id, ref: w.ref, d };
      }
    }
    const objs = [...targets(doc, ctx)].reverse();
    let handle: { id: string; ref: HandleRef; at: Point; d: number } | null = null;
    let node: { id: string; ref: NodeRef; at: Point; d: number } | null = null;
    for (const id of objs) {
      for (const n of nodePositions(doc, id)) {
        const d = Math.hypot(n.p.x - p.x, n.p.y - p.y);
        if (d <= tol && (!node || d < node.d)) node = { id, ref: n.ref, at: n.p, d };
        if (!nodes.some((s) => sameNode(s, { id, ref: n.ref }))) continue;
        for (const side of ["in", "out"] as const) {
          const h = n[side];
          if (!h) continue;
          const hd = Math.hypot(h.x - p.x, h.y - p.y);
          if (hd <= tol && (!handle || hd < handle.d)) handle = { id, ref: { ...n.ref, side }, at: h, d: hd };
        }
      }
    }
    if (widget && (!node || widget.d < node.d)) return { widget };
    if (handle) return { handle };
    if (node) return { node };
    for (const id of objs) {
      const h = pathHit(doc, id, p, tol);
      if (h?.kind === "segment") return { segment: { id, subpath: h.subpath, segment: h.segment, t: h.t } };
    }
    return {};
  };

  return {
    id: "nodes",
    get cursor() {
      return held ?? "default";
    },
    frameless: true,

    cursorAt(h, ctx) {
      if (held !== null) return held;
      const doc = ctx.store.displayDocument;
      if (h.screen === null || doc === null) return "default";
      const sel = objectFrame(doc, ctx);
      return sel === null ? "default" : frameCursor(sel, h.screen, ctx.viewport);
    },

    overlay(ctx) {
      const doc = ctx.store.displayDocument;
      if (doc === null) return null;
      prune(ctx.store.getSnapshot().document, ctx);
      const convert = reach(doc, ctx.selection.ids).some((id) => {
        const t = findNode(doc, id)?.node.type;
        return t === "rect" && !editsAsPath(doc, id);
      });
      const frameSel = objectFrame(doc, ctx);
      if (frameSel !== null) return { selection: frameSel, ...(convert ? { hint: CONVERT_HINT } : {}) };
      const shown = targets(doc, ctx);
      // During a widget drag the preview's rect has other nodes: show those of the grabbed corners.
      const g = grab;
      const live = g?.kind === "corner" && dragging && g.selected ? [...nodes.filter((n) => n.id !== g.id), ...cornerNodes(doc, g.id, g.corners)] : nodes;
      const sel = new Set(live.map((n) => nodeKey(n.id, n.ref)));
      const o = shown.length > 0 ? nodesOverlay(doc, shown, sel) : {};
      const corners = widgets(doc, ctx).map((w) => w.p);
      return { ...o, ...(corners.length > 0 ? { corners } : {}), ...(convert ? { hint: CONVERT_HINT } : {}) };
    },

    onPointerDown(e, ctx) {
      reset();
      const doc = ctx.store.getSnapshot().document;
      if (doc === null) return;
      prune(doc, ctx);
      start = e;
      const tol = HIT_PX / ctx.viewport.pxPerMm();
      const frameSel = objectFrame(doc, ctx);
      const handle = frameSel ? handleAt(frameGeometry(frameSel, ctx.viewport), e.screen) : null;
      if (frameSel && handle !== null) {
        const moveIds = [...ctx.selection.ids];
        if (handle === "rotate") {
          const { box, matrix } = frameSel;
          const center = applyToPoint(matrix, { x: box.x + box.width / 2, y: box.y + box.height / 2 });
          grab = { kind: "rotate", ids: moveIds, center, rotation: frameSel.rotation };
          held = ROTATE_CURSOR;
        } else {
          const at = frameGeometry(frameSel, ctx.viewport).handles.find((h) => h.handle === handle)!.at;
          grab = { kind: "resize", ids: moveIds, handle, anchor: ctx.viewport.toPage(at) };
          snapper = ctx.snapper(moveIds);
          held = handleCursor(handle, frameSel.matrix);
        }
        ids = moveIds;
        watch(ctx, true);
        return;
      }

      const found = grabAt(doc, e.page, tol, ctx);

      if (found.widget) {
        if (found.widget.kind === "rect") {
          const { id, corner } = found.widget;
          const rect = findNode(doc, id)?.node;
          if (rect?.type !== "rect") {
            reset();
            return;
          }
          const selected = nodes.some((n) => n.id === id);
          grab = { kind: "corner", id, grabbed: corner, corners: cornersOf(doc, id), start: effectiveRadius(rect, corner), selected };
          ids = [id];
          watch(ctx);
          return;
        }
        const { id, ref } = found.widget;
        const selectedRefs = nodes.filter((n) => n.id === id).map((n) => n.ref);
        const allRefs =
          selectedRefs.length > 0
            ? selectedRefs
            : pathCornerWidgets(doc, id, WIDGET_MIN_PX / ctx.viewport.pxPerMm()).map((w) => w.ref);
        grab = { kind: "pathCorner", id, grabbed: ref, refs: allRefs.length > 0 ? allRefs : [ref] };
        ids = [id];
        watch(ctx);
        return;
      }
      if (found.handle) {
        const { id, ref, at } = found.handle;
        grab = { kind: "handle", id, ref, origin: at };
        ids = [id];
        snapper = ctx.snapper(ids);
        watch(ctx);
        return;
      }
      if (found.node) {
        const { id, ref, at } = found.node;
        const node: Sel = { id, ref };
        const selected = nodes.some((n) => sameNode(n, node));
        if (e.shift) {
          if (!selected) nodes = [...nodes, node];
          else click = { kind: "toggle", node };
        } else if (!selected) nodes = [node];
        else if (nodes.length > 1) click = { kind: "only", node };
        if ((e.detail ?? 1) >= 2 && !e.shift) click = { kind: "type", node };
        grab = { kind: "nodes", pivot: at };
        ids = [...new Set(nodes.map((n) => n.id))];
        snapper = ctx.snapper(ids);
        watch(ctx);
        ctx.setOverlay(null);
        return;
      }
      if (found.segment) {
        const move = movers(ctx, found.segment.id);
        grab = { kind: "segment", ...found.segment, move };
        ids = [found.segment.id];
        snapper = ctx.snapper(move);
        return;
      }
      const hit = deepestHit(doc, e.page, tol, ctx.measureText);
      if (hit !== null && usesFrame(doc, hit)) {
        if ((e.detail ?? 1) >= 2 && !e.shift) {
          const hitNode = findNode(doc, hit)?.node;
          if (hitNode?.type === "text" && options.onDoubleClickText?.(hitNode, ctx)) {
            reset();
            return;
          }
        }
        const selected = ctx.selection.ids;
        if (e.shift) {
          click = { kind: "toggleObject", id: hit };
          grab = { kind: "object", ids: selected.includes(hit) ? [...selected] : [...selected, hit], frame: true };
        } else {
          if (!selected.includes(hit)) ctx.selection.set([hit]);
          else if (selected.length > 1) click = { kind: "onlyObject", id: hit };
          const now = reach(doc, ctx.selection.ids);
          nodes = nodes.filter((n) => now.includes(n.id));
          grab = { kind: "object", ids: [...ctx.selection.ids], frame: true };
        }
        ids = grab.ids;
        held = "move";
        snapper = ctx.snapper(grab.ids);
        watch(ctx, true);
        return;
      }
      if (hit !== null && !reach(doc, ctx.selection.ids).includes(hit)) {
        if (e.shift) ctx.selection.toggle(hit);
        else ctx.selection.set([hit]);
        const now = reach(doc, ctx.selection.ids);
        nodes = nodes.filter((n) => now.includes(n.id));
        const move = !e.shift ? [hit] : ctx.selection.ids.includes(hit) ? [...ctx.selection.ids] : [];
        grab = { kind: "object", ids: move };
        snapper = ctx.snapper(move);
        return;
      }
      if (hit !== null) {
        // An object being edited (or inside a selected group): a drag moves it, a click leaves all as is.
        const move = movers(ctx, hit);
        grab = { kind: "object", ids: move };
        snapper = ctx.snapper(move);
        return;
      }
      grab = { kind: "marquee", base: e.shift ? nodes : [] };
      click = e.shift ? null : { kind: "clear" };
    },

    onPointerMove(e, ctx) {
      if (start === null || grab === null) return;
      if (!dragging) {
        if (Math.abs(e.screen.x - start.screen.x) < CLICK_PX && Math.abs(e.screen.y - start.screen.y) < CLICK_PX) return;
        dragging = true;
        if (grab.kind === "object" && grab.frame) {
          ctx.selection.set(grab.ids);
          const docNow = ctx.store.getSnapshot().document;
          if (docNow !== null) {
            const now = reach(docNow, ctx.selection.ids);
            nodes = nodes.filter((n) => now.includes(n.id));
          }
        }
      }
      if (grab.kind === "marquee") {
        ctx.setOverlay({ marquee: boxOf(start.page, e.page) });
        return;
      }
      const doc = ctx.store.getSnapshot().document;
      if (doc === null) return;
      const { commands, guides, snapVisuals, label } = edit(doc, start.page, e, grab, snapper, ctx);
      ctx.store.setPreview(commands);
      if (grab.kind === "resize" || grab.kind === "rotate" || (grab.kind === "object" && grab.frame)) {
        const shown = ctx.store.displayDocument;
        const frame = shown && selectionBox(shown, grab.ids, ctx.measureText);
        const text = label ?? (frame ? sizeLabel(frame) : null);
        ctx.setOverlay({
          ...(text === null ? {} : { label: text }),
          ...(guides.length > 0 ? { guides } : {}),
          ...(snapVisuals ? { snapVisuals } : {}),
        });
        return;
      }
      ctx.setOverlay(
        guides.length > 0 || snapVisuals
          ? { ...(guides.length > 0 ? { guides } : {}), ...(snapVisuals ? { snapVisuals } : {}) }
          : null,
      );
    },

    onPointerUp(e, ctx) {
      if (start === null || grab === null) return;
      const g = grab;
      const c = click;
      const from = start.page;
      const wasDragging = dragging;
      const snap = snapper;
      const gestureIds = ids;
      reset();
      const doc = ctx.store.getSnapshot().document;
      if (!wasDragging) {
        if (g.kind === "segment") {
          const { id, subpath, segment, t } = g;
          let ref: NodeRef | null = null;
          void execEdit(
            ctx.store,
            (now) => {
              if (!editsNodes(now, id)) return [];
              try {
                const made = insertNodeCommands(now, id, subpath, segment, t);
                ref = made.ref;
                return made.commands;
              } catch {
                return [];
              }
            },
            "Agregar nodo",
          ).then((done) => {
            if (done && ref !== null) {
              nodes = [{ id, ref }];
              ctx.setOverlay(null);
            }
          });
          return;
        }
        if (c?.kind === "toggle") nodes = nodes.filter((n) => !sameNode(n, c.node));
        else if (c?.kind === "only") nodes = [c.node];
        else if (c?.kind === "toggleObject") {
          ctx.selection.toggle(c.id);
          if (doc !== null) {
            const now = reach(doc, ctx.selection.ids);
            nodes = nodes.filter((n) => now.includes(n.id));
          }
        } else if (c?.kind === "onlyObject") {
          ctx.selection.set([c.id]);
          if (doc !== null) {
            const now = reach(doc, ctx.selection.ids);
            nodes = nodes.filter((n) => now.includes(n.id));
          }
        } else if (c?.kind === "clear") {
          nodes = [];
          ctx.selection.clear();
        } else if (c?.kind === "type") {
          const { id, ref } = c.node;
          void execEdit(
            ctx.store,
            (now) => {
              const cur = nodePositions(now, id).find((n) => n.ref.subpath === ref.subpath && n.ref.point === ref.point);
              return cur === undefined ? [] : setNodeKindCommands(now, id, [ref], cur.kind === "corner" ? "smooth" : "corner");
            },
            "Tipo de nodo",
          );
        }
        ctx.setOverlay(null);
        return;
      }
      ctx.setOverlay(null);
      if (g.kind === "marquee") {
        if (doc === null) return;
        const box = boxOf(from, e.page);
        const found: Sel[] = targets(doc, ctx).flatMap((id) =>
          nodePositions(doc, id).filter((n) => inside(box, n.p)).map((n) => ({ id, ref: n.ref })),
        );
        nodes = [...g.base, ...found.filter((n) => !g.base.some((b) => sameNode(b, n)))];
        return;
      }
      if (g.kind === "resize" || g.kind === "rotate") {
        void execEdit(
          ctx.store,
          (now) => {
            const lost = g.ids.find((id) => !isEditable(now, id));
            const { commands } = lost === undefined ? edit(now, from, e, g, snap, ctx) : { commands: [] };
            if (commands.length === 0) ctx.store.setPreview(null);
            if (lost !== undefined) report(ctx, now, lost);
            return commands;
          },
          g.kind === "resize" ? "Escalar" : "Rotar",
        );
        return;
      }
      if (g.kind === "object" || g.kind === "segment") {
        const move = g.kind === "object" ? g.ids : g.move;
        if (move.length === 0) return;
        void execEdit(
          ctx.store,
          (now) => {
            const lost = move.find((id) => findNode(now, id) === null || !isEditable(now, id));
            const { commands } = lost === undefined ? moveDrag(now, move, from, e, ctx, snap) : { commands: [] };
            if (commands.length === 0) ctx.store.setPreview(null);
            if (lost !== undefined) report(ctx, now, lost);
            return commands;
          },
          "Mover",
        );
        return;
      }
      void execEdit(
        ctx.store,
        (now) => {
          const lost = gestureIds.find((id) => !editsNodes(now, id));
          const { commands } = lost === undefined ? edit(now, from, e, g, snap, ctx) : { commands: [] };
          if (commands.length === 0) ctx.store.setPreview(null);
          if (lost !== undefined) report(ctx, now, lost);
          return commands;
        },
        g.kind === "corner" ? "Radio" : g.kind === "pathCorner" ? "Redondear esquinas" : "Nodos",
      ).then((done) => {
        if (!done) return;
        if (g.kind === "pathCorner") {
          nodes = nodes.filter((n) => n.id !== g.id);
          ctx.setOverlay(null);
          return;
        }
        if (g.kind !== "corner" || !g.selected) return;
        // The radius changed the rect's nodes: select those of the corners it rounded.
        const now = ctx.store.getSnapshot().document;
        if (now === null) return;
        nodes = [...nodes.filter((n) => n.id !== g.id), ...cornerNodes(now, g.id, g.corners)];
        const r = roundedOf(now, g.id);
        if (r !== undefined) rounded.set(g.id, r);
        ctx.setOverlay(null);
      });
    },

    onPointerCancel(ctx) {
      if (start !== null) cancel(ctx);
    },

    onDeactivate(ctx) {
      if (start !== null) cancel(ctx);
    },

    onKey(e, ctx) {
      if (e.key === "Escape") {
        if (start !== null) cancel(ctx);
        else if (nodes.length > 0) {
          nodes = [];
          ctx.setOverlay(null);
        } else ctx.setTool?.("select");
        return true;
      }
      if ((e.key === "Delete" || e.key === "Backspace") && start === null && !e.ctrlKey && !e.metaKey) {
        const doc = ctx.store.getSnapshot().document;
        if (doc === null) return false;
        prune(doc, ctx);
        if (nodes.length === 0) return false;
        const build = (d: VectorDocument) => [...byObject()].flatMap(([id, refs]) => deleteNodesCommands(d, id, refs));
        // Nodes are selected but none can go (a line's): the key is theirs, the object stays.
        if (build(doc).length === 0) return true;
        void execEdit(ctx.store, build, "Eliminar nodos").then((done) => {
          if (done) {
            nodes = [];
            ctx.setOverlay(null);
          }
        });
        return true;
      }
      const arrow = ARROW_STEP[e.key];
      if (arrow !== undefined && start === null && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const doc = ctx.store.getSnapshot().document;
        if (doc === null) return false;
        prune(doc, ctx);
        if (nodes.length === 0) return false;
        // Same steps as the global nudge: the selected nodes move, not their objects.
        const prefs = ctx.prefs?.();
        const step = e.shiftKey ? (prefs?.nudgeShiftMm ?? NUDGE_FAR) : (prefs?.nudgeMm ?? NUDGE);
        const build = (d: VectorDocument) => [...byObject()].flatMap(([id, refs]) => moveNodesCommands(d, id, refs, arrow.x * step, arrow.y * step));
        void execEdit(ctx.store, build, "Nodos");
        return true;
      }
      return false;
    },

    contextItems(e, ctx) {
      const doc = ctx.store.getSnapshot().document;
      if (doc === null) return null;
      prune(doc, ctx);
      const tol = HIT_PX / ctx.viewport.pxPerMm();
      // Right-clicking directly on a node selects it if it wasn't already selected.
      for (const id of ids) {
        const hit = pathHit(doc, id, e.page, tol);
        if (hit?.kind === "node") {
          const sel: Sel = { id, ref: hit.ref };
          if (!nodes.some((n) => sameNode(n, sel))) {
            nodes = [sel];
            ctx.setOverlay(null);
          }
          break;
        }
      }
      if (nodes.length === 0) return null;
      const targets = byObject();
      const setKind = (kind: "corner" | "smooth") => {
        const build = (d: VectorDocument) => [...targets].flatMap(([id, refs]) => setNodeKindCommands(d, id, refs, kind));
        void execEdit(ctx.store, build, "Tipo de nodo");
      };
      const del = () => {
        const build = (d: VectorDocument) => [...targets].flatMap(([id, refs]) => deleteNodesCommands(d, id, refs));
        nodes = [];
        ctx.setOverlay(null);
        void execEdit(ctx.store, build, "Eliminar nodos");
      };
      return [
        { id: "nodes.corner", label: "Convertir nodo a esquina", run: () => setKind("corner") },
        { id: "nodes.smooth", label: "Convertir nodo a suave", run: () => setKind("smooth") },
        { id: "nodes.delete", label: "Eliminar nodo", shortcut: "Supr", danger: true, run: del },
      ];
    },
  };
}

/** Arrow keys with nodes selected move them this far (mm), as the global nudge does; with Shift, `NUDGE_FAR`. */
const NUDGE = 0.5;
const NUDGE_FAR = 5;
const ARROW_STEP: Record<string, Point | undefined> = {
  ArrowLeft: { x: -1, y: 0 },
  ArrowRight: { x: 1, y: 0 },
  ArrowUp: { x: 0, y: -1 },
  ArrowDown: { x: 0, y: 1 },
};
