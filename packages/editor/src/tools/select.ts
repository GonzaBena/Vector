import {
  applyCommand,
  applyToPoint,
  findNode,
  hitTest,
  hitTestAll,
  isEditable,
  moveCommands,
  nodeBounds,
  nodesInBox,
  resizeCommands,
  rotateCommands,
  selectionBox,
  snapSource,
  type Box,
  type Command,
  type Guide,
  type Handle,
  type Matrix,
  type Point,
  type SceneNode,
  type SnapSource,
  type SnapVisuals,
  type VectorDocument,
} from "@vector/core";
import {
  isDimensionGroup,
  isDimensionNodeId,
  isOverDimensionNumber,
  readDimensionInfo,
  signedPerpOffset,
  updateDimensionOffsetCommands,
  type DimensionInfo,
} from "../edit/dimension";
import { hasSnapVisuals, landedGuides, type Snapper } from "../edit/snapper";
import { execEdit } from "../edit/run-edit";
import { handleCursor, ROTATE_CURSOR } from "../view/cursors";
import { degrees, mmShort } from "../view/format";
import { frameGeometry, handleAt, insideFrame, sizeLabel } from "../view/handles";
import type { Tool, ToolContext, ToolPointer } from "./types";

/** A drag shorter than this (screen px, both axes) is a click. */
const CLICK_PX = 3;
/** Hit-testing reach around shapes and lines, screen px. */
export const HIT_PX = 4;
/** Shift snaps rotations to this step, degrees. */
const ROTATE_STEP = 15;

/** What the pointer took hold of. */
type Grab =
  | { kind: "move"; ids: string[]; source: SnapSource | null }
  | { kind: "resize"; ids: string[]; handle: Handle; /** The handle's page point at the press. */ anchor: Point }
  | { kind: "rotate"; ids: string[]; center: Point; rotation: number }
  | { kind: "dimensionOffset"; ids: [string]; dim: DimensionInfo; grabDeltaMm: number }
  | { kind: "marquee"; base: readonly string[] };

/** What a press without a drag does. */
type Click = { kind: "toggle" | "only"; id: string } | { kind: "clear" } | null;

const LABELS = { move: "Mover", resize: "Escalar", rotate: "Rotar", dimensionOffset: "Ajustar cota" } as const;

/** Says that `lost`, one of the objects being edited, is gone from `doc` or can no longer be edited. */
export function reportLost(ctx: Pick<ToolContext, "store">, doc: VectorDocument | null, lost: string): void {
  const gone = doc === null || findNode(doc, lost) === null;
  ctx.store.report({
    kind: "error",
    code: "NODE_GONE",
    message: gone ? "El objeto ya no existe" : "El objeto se bloqueó",
  });
}

/**
 * The commands of moving `ids` by a drag from `from` to `e` (Shift keeps the main axis) and the snap
 * guides & smart visuals to show; the selection snaps geometrically when `snapper` is given.
 * Also used by the Nodes tool.
 */
export function moveDrag(
  doc: VectorDocument,
  ids: string[],
  from: Point,
  e: ToolPointer,
  ctx: Pick<ToolContext, "measureText">,
  snapper: Snapper | null,
  precomputedSource?: SnapSource | null,
): { commands: Command[]; guides: Guide[]; snapVisuals?: SnapVisuals } {
  let dx = e.page.x - from.x;
  let dy = e.page.y - from.y;
  let lockX = false;
  let lockY = false;
  if (e.shift) {
    if (Math.abs(dx) >= Math.abs(dy)) (dy = 0), (lockY = true);
    else (dx = 0), (lockX = true);
  }
  let guides: Guide[] = [];
  let snapVisuals: SnapVisuals | undefined;
  const source = snapper ? (precomputedSource ?? snapSource(doc, ids, ctx.measureText)) : null;
  if (snapper && source) {
    const s = snapper.move(source, dx, dy, e, { lockX, lockY });
    // Shift keeps its axis: the other one is not pulled.
    if (!lockX) dx += s.dx;
    if (!lockY) dy += s.dy;
    guides = s.guides.filter((gd) => (gd.axis === "x" ? !lockX : !lockY));
    if (hasSnapVisuals(s.visuals)) snapVisuals = s.visuals;
  }
  const commands = dx === 0 && dy === 0 ? [] : moveCommands(doc, ids, dx, dy);
  return snapVisuals ? { commands, guides, snapVisuals } : { commands, guides };
}

/**
 * The commands of resizing `ids` by dragging `handle` (starting at page point `anchor`) from `from`
 * to `e` (Shift: keep ratio, Alt: from center, Ctrl: scale box text) and the landed snap guides.
 * Also used by the Nodes tool for selected images.
 */
export function resizeDrag(
  doc: VectorDocument,
  ids: string[],
  handle: Handle,
  anchor: Point,
  from: Point,
  e: ToolPointer,
  ctx: Pick<ToolContext, "measureText">,
  snapper: Snapper | null,
): { commands: Command[]; guides: Guide[]; snapVisuals?: SnapVisuals } {
  const opts = { keepRatio: e.shift, fromCenter: e.alt, measureText: ctx.measureText, scaleBoxText: e.ctrl };
  // The dragged handle's own point snaps; the resize follows from the snapped point.
  let to = e.page;
  let guides: Guide[] = [];
  let snapVisuals: SnapVisuals | undefined;
  if (snapper) {
    const h = { x: anchor.x + e.page.x - from.x, y: anchor.y + e.page.y - from.y };
    const s = snapper.point(h, e);
    to = { x: e.page.x + s.p.x - h.x, y: e.page.y + s.p.y - h.y };
    guides = s.guides;
    if (hasSnapVisuals(s.visuals)) snapVisuals = s.visuals;
  }
  const commands = resizeCommands(doc, ids, handle, from, to, opts);
  if (guides.length > 0) {
    // Only the guides the resized selection really lands on (ratio, center and rotation may move it elsewhere).
    const after = applyCommand(doc, { type: "batch", commands }).doc;
    const sel = selectionBox(after, ids, ctx.measureText);
    const landed = sel ? landedGuides(guides, movedBounds(sel, 0, 0)) : [];
    if (landed.length !== guides.length) {
      // Some axis guides were overridden by handle/ratio constraints: clear axis visuals that didn't land.
      snapVisuals = undefined;
    }
    guides = landed;
  }
  return snapVisuals ? { commands, guides, snapVisuals } : { commands, guides };
}

/**
 * The commands of rotating `ids` around `center` from `from` to `e` (Shift: 15° steps) and the
 * angle label to show. Also used by the Nodes tool for selected images.
 */
export function rotateDrag(
  doc: VectorDocument,
  ids: string[],
  center: Point,
  rotation: number,
  from: Point,
  e: ToolPointer,
): { commands: Command[]; label: string } {
  const angle = (p: Point) => (Math.atan2(p.y - center.y, p.x - center.x) * 180) / Math.PI;
  let deg = normalize(angle(e.page) - angle(from));
  if (e.shift) deg = Math.round((rotation + deg) / ROTATE_STEP) * ROTATE_STEP - rotation;
  const commands = deg === 0 ? [] : rotateCommands(doc, ids, center, deg);
  return { commands, label: degrees(normalize(rotation + deg)) };
}

/** The hover cursor for a selection frame: resize arrow on handles, rotate on the circle, move inside. */
export function frameCursor(sel: { box: Box; matrix: Matrix }, screen: Point, viewport: ToolContext["viewport"]): string {
  const g = frameGeometry(sel, viewport);
  const handle = handleAt(g, screen);
  if (handle === "rotate") return ROTATE_CURSOR;
  if (handle !== null) return handleCursor(handle, sel.matrix);
  return insideFrame(g, screen, HIT_PX) ? "move" : "default";
}

/** The page-aligned bounds of a selection frame moved by (dx, dy). */
function movedBounds(sel: { box: Box; matrix: Matrix }, dx: number, dy: number): Box {
  const { box, matrix } = sel;
  const xs: number[] = [];
  const ys: number[] = [];
  for (const [u, v] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) {
    const p = applyToPoint(matrix, { x: box.x + u * box.width, y: box.y + v * box.height });
    xs.push(p.x + dx);
    ys.push(p.y + dy);
  }
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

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
 * What a double click on a path, a line or a text does: paths and lines go to the Nodes tool with
 * the object selected (texts are edited by Task 9). True when it took the click.
 */
export const onDoubleClickNode = (node: SceneNode, ctx: ToolContext): boolean => {
  if ((node.type !== "path" && node.type !== "line") || !ctx.setTool) return false;
  ctx.selection.set([node.id]);
  ctx.setTool("nodes");
  return true;
};

export type SelectOptions = { onDoubleClickNode?: (node: SceneNode, ctx: ToolContext) => boolean };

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
 *
 * A double click on a group enters it (`selection.scope`): clicks and the marquee then pick its
 * children, a click outside its bounds leaves it, and Esc clears the selection and then leaves.
 */
export function selectTool(options: SelectOptions = {}): Tool {
  const doubleClickNode = options.onDoubleClickNode ?? onDoubleClickNode;
  let start: ToolPointer | null = null;
  let grab: Grab | null = null;
  let click: Click = null;
  let dragging = false;
  let unwatch: (() => void) | null = null;
  /** The cursor of the gesture in progress (null: none). */
  let held: string | null = null;
  /** The snapping of the gesture (null: none: rotating, marquee). */
  let snapper: Snapper | null = null;

  const reset = () => {
    unwatch?.();
    unwatch = null;
    start = null;
    grab = null;
    click = null;
    dragging = false;
    held = null;
    snapper = null;
  };

  /** Ends the gesture without sending anything. */
  const cancel = (ctx: ToolContext) => {
    const previewing = dragging && grab !== null && grab.kind !== "marquee";
    reset();
    if (previewing) ctx.store.setPreview(null);
    ctx.setOverlay(null);
  };

  /** Cancels the drag when a new document lacks (or locks) an object being dragged. */
  const watch = (ctx: ToolContext, ids: readonly string[]) => {
    let seen = ctx.store.getSnapshot().document;
    unwatch = ctx.store.subscribe(() => {
      const doc = ctx.store.getSnapshot().document;
      if (doc === seen) return;
      seen = doc;
      const lost = ids.find((id) => doc === null || !isEditable(doc, id));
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
    snapper: Snapper | null,
  ): { commands: Command[]; label: string | null; guides: Guide[]; snapVisuals?: SnapVisuals } => {
    switch (g.kind) {
      case "move":
        return { ...moveDrag(doc, g.ids, from, e, ctx, snapper, g.source), label: null };
      case "resize":
        return { ...resizeDrag(doc, g.ids, g.handle, g.anchor, from, e, ctx, snapper), label: null };
      case "rotate":
        return { ...rotateDrag(doc, g.ids, g.center, g.rotation, from, e), guides: [] };
      case "dimensionOffset": {
        const raw = signedPerpOffset(g.dim.fromWorld, g.dim.toWorld, e.page) - g.grabDeltaMm;
        const nextOff = e.shift ? Math.round(raw / 5) * 5 : Math.round(raw * 10) / 10;
        const commands = updateDimensionOffsetCommands(doc, g.dim.groupId, nextOff);
        return { commands, label: `Sep. ${mmShort(Math.abs(nextOff))} mm`, guides: [] };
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
      const padMm = (HIT_PX + 2) / ctx.viewport.pxPerMm();
      const pagePt = ctx.viewport.toPage(h.screen);
      if (ids.length === 1) {
        const dim = readDimensionInfo(doc, ids[0]!);
        if (dim) {
          return isOverDimensionNumber(doc, dim, pagePt, ctx.measureText, padMm) ? "grab" : "default";
        }
      }
      const transformIds = ids.filter((id) => !isDimensionNodeId(doc, id));
      if (transformIds.length === 0) return "default";
      const sel = selectionBox(doc, transformIds, ctx.measureText);
      return sel === null ? "default" : frameCursor(sel, h.screen, ctx.viewport);
    },

    onPointerDown(e, ctx) {
      reset();
      const doc = ctx.store.getSnapshot().document;
      if (doc === null) return;
      start = e;
      let selected = ctx.selection.ids;
      const measureText = ctx.measureText;
      const padMm = (HIT_PX + 2) / ctx.viewport.pxPerMm();

      // If a single dimension is selected and the user presses on its number/handle, drag its perpendicular offset.
      if (selected.length === 1 && !e.shift) {
        const selectedDim = readDimensionInfo(doc, selected[0]!);
        if (selectedDim && isOverDimensionNumber(doc, selectedDim, e.page, measureText, padMm)) {
          const grabDeltaMm = signedPerpOffset(selectedDim.fromWorld, selectedDim.toWorld, e.page) - selectedDim.offsetMm;
          grab = { kind: "dimensionOffset", ids: [selectedDim.groupId], dim: selectedDim, grabDeltaMm };
          held = "grabbing";
          watch(ctx, [selectedDim.groupId]);
          return;
        }
      }

      const transformSelected = selected.filter((id) => !isDimensionNodeId(doc, id));
      const sel = transformSelected.length > 0 ? selectionBox(doc, transformSelected, measureText) : null;
      const handle = sel ? handleAt(frameGeometry(sel, ctx.viewport), e.screen) : null;
      if (sel && handle !== null) {
        const ids = transformSelected;
        if (handle === "rotate") {
          const { box, matrix } = sel;
          const center = applyToPoint(matrix, { x: box.x + box.width / 2, y: box.y + box.height / 2 });
          grab = { kind: "rotate", ids, center, rotation: sel.rotation };
          held = ROTATE_CURSOR;
        } else {
          const at = frameGeometry(sel, ctx.viewport).handles.find((h) => h.handle === handle)!.at;
          grab = { kind: "resize", ids, handle, anchor: ctx.viewport.toPage(at) };
          snapper = ctx.snapper(ids);
          held = handleCursor(handle, sel.matrix);
        }
        watch(ctx, ids);
        return;
      }

      const tol = HIT_PX / ctx.viewport.pxPerMm();
      const scope = ctx.selection.scope;
      let hit = hitTest(doc, e.page, tol, measureText, scope === null ? {} : { scope });
      if (scope !== null && hit === null) {
        const b = nodeBounds(doc, scope, measureText);
        const inside = b !== null && e.page.x >= b.x && e.page.x <= b.x + b.width && e.page.y >= b.y && e.page.y <= b.y + b.height;
        if (!inside) {
          // Outside the group: leave it and act as usual.
          ctx.selection.exit();
          selected = ctx.selection.ids;
          hit = hitTest(doc, e.page, tol, measureText);
        }
      }
      if ((e.detail ?? 1) >= 2 && !e.shift && hit !== null) {
        const node = findNode(doc, hit)?.node;
        if (node && isDimensionGroup(node)) {
          // Dimensions cannot be entered as editable sub-groups.
          ctx.selection.set([hit]);
          reset();
          return;
        }
        if (node?.type === "group") {
          ctx.selection.enter(hit);
          const child = hitTest(doc, e.page, tol, measureText, { scope: hit });
          ctx.selection.set(child === null ? [] : [child]);
          reset();
          return;
        }
        if ((node?.type === "path" || node?.type === "line" || node?.type === "text") && doubleClickNode(node, ctx)) {
          reset();
          return;
        }
      }
      if (hit === null) {
        grab = { kind: "marquee", base: e.shift ? selected : [] };
        click = e.shift ? null : { kind: "clear" };
        held = "default";
        return;
      }
      // Pressing directly on an unselected dimension's number selects it and immediately allows dragging its offset.
      if (!e.shift) {
        const hitDim = readDimensionInfo(doc, hit);
        if (hitDim) {
          ctx.selection.set([hit]);
          if (isOverDimensionNumber(doc, hitDim, e.page, measureText, padMm)) {
            const grabDeltaMm = signedPerpOffset(hitDim.fromWorld, hitDim.toWorld, e.page) - hitDim.offsetMm;
            grab = { kind: "dimensionOffset", ids: [hitDim.groupId], dim: hitDim, grabDeltaMm };
            held = "grabbing";
            watch(ctx, [hitDim.groupId]);
            return;
          }
          // Clicking elsewhere on a dimension selects it without allowing free movement or scaling.
          reset();
          return;
        }
      }
      if (e.shift) {
        click = { kind: "toggle", id: hit };
        const moveIds = (selected.includes(hit) ? [...selected] : [...selected, hit]).filter(
          (id) => !isDimensionNodeId(doc, id),
        );
        if (moveIds.length === 0) {
          // Toggle-only click on dimensions (no move grab).
          grab = null;
          return;
        }
        grab = { kind: "move", ids: moveIds, source: snapSource(doc, moveIds, measureText) };
      } else {
        // A press on a selected object that another one covers still grabs the selection: a drag moves it,
        // a click (no drag) picks the covering object.
        const under = selected.length > 0 && !selected.includes(hit)
          ? hitTestAll(doc, e.page, tol, measureText, ctx.selection.scope === null ? {} : { scope: ctx.selection.scope })
          : [];
        const grabbed = under.some((id) => selected.includes(id));
        if (grabbed) click = { kind: "only", id: hit };
        else if (!selected.includes(hit)) ctx.selection.set([hit]);
        else if (selected.length > 1) click = { kind: "only", id: hit };
        const moveIds = ctx.selection.ids.filter((id) => !isDimensionNodeId(doc, id));
        if (moveIds.length === 0) {
          grab = null;
          return;
        }
        grab = { kind: "move", ids: moveIds, source: snapSource(doc, moveIds, measureText) };
      }
      held = "move";
      snapper = ctx.snapper(grab.ids);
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
      const { commands, label, guides, snapVisuals } = edit(doc, start.page, e, grab, ctx, snapper);
      ctx.store.setPreview(commands);
      const shown = ctx.store.displayDocument;
      if (grab.kind === "dimensionOffset") {
        const liveDim = shown ? readDimensionInfo(shown, grab.dim.groupId) : null;
        ctx.setOverlay({
          ...(liveDim ? { dimensionHandle: { p: liveDim.handleWorld, active: true } } : {}),
          ...(label ? { hint: label } : {}),
        });
        return;
      }
      const frame = shown && selectionBox(shown, grab.ids, ctx.measureText);
      const text = label ?? (frame ? sizeLabel(frame) : null);
      ctx.setOverlay({
        ...(text === null ? {} : { label: text }),
        ...(guides.length > 0 ? { guides } : {}),
        ...(snapVisuals ? { snapVisuals } : {}),
      });
    },

    onPointerUp(e, ctx) {
      if (start === null) return;
      if (grab === null) {
        const c = click;
        reset();
        if (c?.kind === "toggle") ctx.selection.toggle(c.id);
        else if (c?.kind === "only") ctx.selection.set([c.id]);
        else if (c?.kind === "clear") ctx.selection.clear();
        return;
      }
      const g = grab;
      const c = click;
      const from = start.page;
      const wasDragging = dragging;
      const snap = snapper;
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
        const scope = ctx.selection.scope;
        const inside = nodesInBox(doc, boxOf(from, e.page), ctx.measureText, scope === null ? {} : { scope });
        ctx.selection.set([...g.base, ...inside]);
        return;
      }
      // The commit may wait behind another edit; the document may have lost or locked a
      // dragged object by its turn (the watch ended with the gesture): then nothing is sent.
      void execEdit(
        ctx.store,
        (now) => {
          const lost = g.ids.find((id) => !isEditable(now, id));
          const { commands } = lost === undefined ? edit(now, from, e, g, ctx, snap) : { commands: [] };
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
      if (e.key !== "Escape") return false;
      if (start === null) {
        // Inside a group: the first Esc clears the selection, the next leaves the group.
        if (ctx.selection.scope === null) return false;
        if (ctx.selection.ids.length > 0) ctx.selection.clear();
        else ctx.selection.exit();
        return true;
      }
      cancel(ctx);
      return true;
    },
  };
}
