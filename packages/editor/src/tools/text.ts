import {
  applyCommand,
  applyToPoint,
  createLayer,
  createText,
  findNode,
  hitTest,
  indexAtPoint,
  invert,
  isEditable,
  layoutText,
  newId,
  resizeCommands,
  rotateCommands,
  selectionBox,
  type Box,
  type Command,
  type Guide,
  type Handle,
  type Matrix,
  type Point,
  type SceneNode,
  type TextNode,
  type VectorDocument,
} from "@vector/core";
import { execEdit } from "../edit/run-edit";
import { displayOf, displayToRaw } from "../edit/placeholders";
import { landedGuides } from "../edit/snapper";
import { BLINK_MS, TextEditSession, type TextEditing, type TextGeometry, type TextGeometryPatch } from "../edit/text-edit";
import { handleCursor, ROTATE_CURSOR } from "../view/cursors";
import { degrees } from "../view/format";
import { frameGeometry, handleAt, sizeLabel } from "../view/handles";
import { pickTarget } from "./shape";
import { HIT_PX } from "./select";
import type { Overlay, Tool, ToolContext, ToolId, ToolPointer } from "./types";

/** A drag shorter than this (screen px, both axes) is a click: it makes a point text. */
const NEW_BOX_PX = 6;
/** A handle drag shorter than this (screen px, both axes) is a click (does nothing). */
const HANDLE_CLICK_PX = 3;
/** Outward padding (screen px) for the edit-mode handle frame so handles never overlap letters or caret. */
export const EDIT_FRAME_PAD_PX = 6;
/** Shift snaps rotations to this step, degrees. */
const ROTATE_STEP = 15;

/** The font of a new text when none was used yet in this editor session. */
const DEFAULT_FONT: TextNode["font"] = { family: "Noto Sans", weight: 400, style: "normal", size: 12 };

/** The font of the last text created in this editor session (the next new text uses it). */
let lastFont: TextNode["font"] | null = null;

/** Makes `font` the one the next new text gets (the properties panel does when the user picks one). */
export function setLastFont(font: TextNode["font"]): void {
  lastFont = font;
}

/** The font the next new text gets, if one was used (tests). */
export function lastUsedFont(): TextNode["font"] | null {
  return lastFont;
}

/** Forgets the last used font (tests). */
export function resetLastFont(): void {
  lastFont = null;
}

const missingFont = (ctx: ToolContext, family: string) =>
  ctx.store.report({ kind: "error", code: "FONT_MISSING", message: `Falta la fuente «${family}»` });

/** Whether `p` (local) is inside the edited text. */
const inside = (b: Box, p: Point) => p.x >= b.x && p.x <= b.x + b.width && p.y >= b.y && p.y <= b.y + b.height;

/** `page` in the local coordinates of the edited text (null when its matrix cannot be inverted). */
function toLocal(g: TextGeometry, page: Point): Point | null {
  const [a, b, c, d] = g.matrix;
  if (a * d - b * c === 0) return null;
  return applyToPoint(invert(g.matrix), page);
}

/** The character the local point `p` is nearest to (the end, without fonts). */
function indexAt(g: TextGeometry, content: string, p: Point, ctx: ToolContext): number {
  const fonts = ctx.text?.fonts;
  if (!fonts || g.missingFont) return content.length;
  try {
    return displayToRaw(g.display, indexAtPoint(g.node, g.display.text, fonts, p));
  } catch {
    return content.length;
  }
}

/**
 * Checks the fonts of a session that has begun: when the face is not there (not embedded and the
 * server has none) says so; the editing goes on with the node's frame as its box. Redraws when it arrives.
 */
function checkFont(editing: TextEditing, session: TextEditSession, ctx: ToolContext, font: TextNode["font"]): void {
  if (!ctx.text) return;
  void ctx.text.ensureFont(font.family, font.weight, font.style).then((ok) => {
    if (editing.session !== session) return;
    editing.fontsChanged();
    if (!ok) missingFont(ctx, font.family);
  });
}

/** The font a new text gets when none was used: Noto Sans if the server has it, else its first family. */
async function defaultFont(ctx: ToolContext): Promise<TextNode["font"]> {
  try {
    const families = (await ctx.text?.listFonts()) ?? [];
    if (families.length === 0 || families.some((f) => f.family === DEFAULT_FONT.family)) return DEFAULT_FONT;
    const first = families[0]!;
    const face = first.faces.find((f) => f.weight === 400 && f.style === "normal") ?? first.faces[0];
    return { ...DEFAULT_FONT, family: first.family, ...(face ? { weight: face.weight, style: face.style } : {}) };
  } catch {
    return DEFAULT_FONT;
  }
}

/** Starts editing the text `id` (the caret at its end), or null when it is not there. */
function editExisting(editing: TextEditing, id: string, ctx: ToolContext, returnTo: ToolId | null): TextEditSession | null {
  let session: TextEditSession;
  try {
    session = new TextEditSession({ id }, ctx.store);
  } catch {
    return null;
  }
  editing.begin(session, ctx, returnTo);
  ctx.selection.set([id]);
  checkFont(editing, session, ctx, session.node.font);
  return session;
}

/** Starts editing a new text at the layer rule's target; its font is the last one used, or the default. */
function editNew(editing: TextEditing, node: TextNode, ctx: ToolContext): void {
  const doc = ctx.store.getSnapshot().document;
  if (doc === null) return;
  const target = pickTarget(doc, ctx.selection);
  const session = new TextEditSession({ create: node, parentId: target.kind === "layer" ? target.id : "" }, ctx.store);
  editing.begin(session, ctx, null);
  // The panels must not edit the previous object while the new text is typed (the target was picked above).
  ctx.selection.clear();
  session.onEnd((outcome) => {
    if (outcome === "committed") lastFont = session.node.font;
  });
  if (lastFont !== null) {
    checkFont(editing, session, ctx, node.font);
    return;
  }
  void defaultFont(ctx).then((font) => {
    if (editing.session !== session) return;
    session.setFont(font);
    checkFont(editing, session, ctx, font);
  });
}

/**
 * What a double click on a text does in Seleccionar: switches to Texto and edits it; when the
 * editing ends the tool goes back to Seleccionar.
 */
export function startTextEdit(editing: TextEditing, node: SceneNode, ctx: ToolContext): boolean {
  if (node.type !== "text" || !ctx.setTool) return false;
  if (editExisting(editing, node.id, ctx, "select") === null) return false;
  ctx.setTool("text");
  return true;
}

/** The text under `p` (going into groups), if it can be edited. */
function textUnder(doc: VectorDocument, p: Point, ctx: ToolContext): string | null {
  const tol = HIT_PX / ctx.viewport.pxPerMm();
  let hit = hitTest(doc, p, tol, ctx.measureText);
  for (;;) {
    const node = hit === null ? null : findNode(doc, hit)?.node;
    if (!node) return null;
    if (node.type === "text") return isEditable(doc, node.id) ? node.id : null;
    if (node.type !== "group") return null;
    hit = hitTest(doc, p, tol, ctx.measureText, { scope: node.id });
  }
}

/** (-180, 180] */
const normalize = (deg: number) => {
  const r = ((deg % 360) + 360) % 360;
  return r > 180 ? r - 360 : r;
};

/** The page-aligned bounds of a frame. */
function frameBounds(sel: { box: Box; matrix: Matrix }): Box {
  const { box, matrix } = sel;
  const xs: number[] = [];
  const ys: number[] = [];
  for (const [u, v] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) {
    const p = applyToPoint(matrix, { x: box.x + u * box.width, y: box.y + v * box.height });
    xs.push(p.x);
    ys.push(p.y);
  }
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

/** Measures `editedId` using its live content as shown (variables replaced by their values), falling back to `ctx.measureText` for others. */
function rawMeasureFor(editedId: string, content: string, ctx: ToolContext): (n: TextNode) => Box {
  return (n) => {
    if (n.id !== editedId) return ctx.measureText(n);
    if (n.mode === "box") return { x: 0, y: 0, width: n.width, height: n.height };
    const fonts = ctx.text?.fonts;
    if (fonts) {
      try {
        return layoutText(n, content, fonts).bounds;
      } catch {
        // fall through to ctx.measureText
      }
    }
    return ctx.measureText({ ...n, content });
  };
}

/** Minimal document containing a not-yet-created text node so core resize/rotate commands apply identically. */
function virtualDocForNew(doc: VectorDocument, node: TextNode): VectorDocument {
  const layer = createLayer("temp");
  layer.children = [node];
  return { ...doc, layers: [layer] };
}

/** Extracts the geometry fields (width, height, transform) from a single resize/rotate command list. */
function extractGeometryPatch(commands: Command[]): TextGeometryPatch | null {
  const cmd = commands[0];
  if (!cmd || cmd.type !== "updateNode") return null;
  const raw = cmd.patch as Record<string, unknown>;
  const patch: TextGeometryPatch = {};
  if (typeof raw.width === "number") patch.width = raw.width;
  if (typeof raw.height === "number") patch.height = raw.height;
  if (raw.transform && typeof raw.transform === "object") {
    patch.transform = raw.transform as Partial<TextNode["transform"]>;
  }
  return Object.keys(patch).length > 0 ? patch : null;
}

type HandlePress =
  | {
      kind: "resize";
      id: string;
      isNew: boolean;
      handle: Handle;
      anchor: Point;
      from: Point;
      startScreen: Point;
      snapper: ReturnType<ToolContext["snapper"]>;
      baseNode: TextNode;
    }
  | {
      kind: "rotate";
      id: string;
      isNew: boolean;
      center: Point;
      rotation: number;
      from: Point;
      startScreen: Point;
      baseNode: TextNode;
    };

type Press =
  | { kind: "caret"; anchor: number }
  | { kind: "new"; from: Point; rawScreen: Point; snapper: ReturnType<ToolContext["snapper"]> }
  | HandlePress;

/** Computes the commands, geometry patch, measure label and guides for a handle drag while editing. */
function computeHandleDrag(
  doc: VectorDocument,
  p: HandlePress,
  e: ToolPointer,
  ctx: ToolContext,
): { commands: Command[]; patch: TextGeometryPatch | null; label: string | null; guides: Guide[] } {
  const targetDoc = p.isNew ? virtualDocForNew(doc, p.baseNode) : doc;
  const measure = rawMeasureFor(p.id, displayOf(p.baseNode.content, doc.variables).text, ctx);
  if (p.kind === "resize") {
    const opts = { keepRatio: e.shift, fromCenter: e.alt, measureText: measure, scaleBoxText: e.ctrl };
    let to = e.page;
    let guides: Guide[] = [];
    const h = { x: p.anchor.x + e.page.x - p.from.x, y: p.anchor.y + e.page.y - p.from.y };
    const s = p.snapper.point(h, e);
    to = { x: e.page.x + s.p.x - h.x, y: e.page.y + s.p.y - h.y };
    guides = s.guides;
    const commands = resizeCommands(targetDoc, [p.id], p.handle, p.from, to, opts);
    const after = applyCommand(targetDoc, { type: "batch", commands }).doc;
    const sel = selectionBox(after, [p.id], measure);
    if (guides.length > 0) guides = sel ? landedGuides(guides, frameBounds(sel)) : [];
    return {
      commands,
      patch: extractGeometryPatch(commands),
      label: sel ? sizeLabel(sel) : null,
      guides,
    };
  }
  const angle = (pt: Point) => (Math.atan2(pt.y - p.center.y, pt.x - p.center.x) * 180) / Math.PI;
  let deg = normalize(angle(e.page) - angle(p.from));
  if (e.shift) deg = Math.round((p.rotation + deg) / ROTATE_STEP) * ROTATE_STEP - p.rotation;
  const commands = deg === 0 ? [] : rotateCommands(targetDoc, [p.id], p.center, deg);
  return {
    commands,
    patch: extractGeometryPatch(commands),
    label: degrees(normalize(p.rotation + deg)),
    guides: [],
  };
}

/**
 * Texto (T). A click on empty space makes a point text with its top-left corner there; a drag
 * makes a box text of that size; a click on a text edits it. While editing, the text's own frame
 * and handles stay interactive (resize/rotate without leaving edit mode), and clicks/drags inside
 * the text move the caret and select; typing goes to the `TextEditor` field. Esc cancels an active
 * handle drag or ends the editing (one edit, "Texto") and leaves the text selected.
 */
export function textTool(editing: TextEditing): Tool {
  let press: Press | null = null;
  let dragging = false;
  let held: string | null = null;

  const reset = () => {
    press = null;
    dragging = false;
    held = null;
    editing.setEscapeHandler(null);
  };

  /** Cancels an active resize/rotate handle drag without ending the text editing session. */
  const cancelHandleDrag = (ctx: ToolContext): boolean => {
    if (press === null || (press.kind !== "resize" && press.kind !== "rotate")) return false;
    const wasDragging = dragging;
    reset();
    if (wasDragging) editing.session?.setGeometryPreview(null);
    ctx.setOverlay(null);
    return true;
  };

  const reportLost = (ctx: ToolContext, doc: VectorDocument | null, id: string) => {
    const gone = doc === null || findNode(doc, id) === null;
    ctx.store.report({
      kind: "error",
      code: "NODE_GONE",
      message: gone ? "El objeto ya no existe" : "El objeto se bloqueó",
    });
  };

  const boxOf = (a: Point, b: Point): Box => ({
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(b.x - a.x),
    height: Math.abs(b.y - a.y),
  });

  return {
    id: "text",
    get cursor() {
      return held ?? "text";
    },
    // While editing, `overlay()` paints the edited text's own synchronized frame instead of CanvasView's.
    get frameless() {
      return editing.session !== null;
    },

    cursorAt(h, ctx) {
      if (held !== null) return held;
      if (h.screen === null || editing.session === null) return "text";
      const g = editing.geometry(ctx.store.displayDocument);
      if (g === null || g.frame === null) return "text";
      const handle = handleAt(frameGeometry({ box: g.frame, matrix: g.matrix, padPx: EDIT_FRAME_PAD_PX }, ctx.viewport), h.screen);
      if (handle === "rotate") return ROTATE_CURSOR;
      if (handle !== null) return handleCursor(handle, g.matrix);
      return "text";
    },

    overlay(ctx) {
      const g = editing.geometry(ctx.store.displayDocument);
      const s = editing.session;
      if (g === null || s === null) return null;
      const on = Math.floor((Date.now() - s.activity) / BLINK_MS) % 2 === 0;
      const o: Overlay = {
        text: {
          matrix: g.matrix,
          caret: s.selStart === s.selEnd && on ? g.caret : null,
          selection: g.selection,
          chips: g.chips,
          ...(g.node.mode === "box" ? { clip: { x: 0, y: 0, width: g.node.width, height: g.node.height } } : {}),
        },
        ...(g.frame !== null ? { selection: { box: g.frame, matrix: g.matrix, padPx: EDIT_FRAME_PAD_PX } } : {}),
      };
      return o;
    },

    onPointerDown(e, ctx) {
      reset();
      const doc = ctx.store.getSnapshot().document;
      if (doc === null) return;
      const s = editing.session;
      if (s !== null) {
        const g = editing.geometry(ctx.store.displayDocument);
        if (g !== null && g.frame !== null) {
          const fg = frameGeometry({ box: g.frame, matrix: g.matrix, padPx: EDIT_FRAME_PAD_PX }, ctx.viewport);
          const handle = handleAt(fg, e.screen);
          if (handle !== null) {
            const baseNode = s.node;
            if (handle === "rotate") {
              const center = applyToPoint(g.matrix, { x: g.frame.x + g.frame.width / 2, y: g.frame.y + g.frame.height / 2 });
              const rotation = normalize((Math.atan2(g.matrix[1], g.matrix[0]) * 180) / Math.PI);
              press = { kind: "rotate", id: s.id, isNew: s.isNew, center, rotation, from: e.page, startScreen: e.screen, baseNode };
              held = ROTATE_CURSOR;
            } else {
              // Snap anchor sits on the real (unpadded) edge so guides align with the actual text frame.
              const realFg = frameGeometry({ box: g.frame, matrix: g.matrix }, ctx.viewport);
              const at = realFg.handles.find((h) => h.handle === handle)!.at;
              press = {
                kind: "resize",
                id: s.id,
                isNew: s.isNew,
                handle,
                anchor: ctx.viewport.toPage(at),
                from: e.page,
                startScreen: e.screen,
                snapper: ctx.snapper([s.id]),
                baseNode,
              };
              held = handleCursor(handle, g.matrix);
            }
            editing.setEscapeHandler(() => cancelHandleDrag(ctx));
            return;
          }
        }
        const local = g && toLocal(g, e.page);
        if (g && local && inside(g.box, local)) {
          const anchor = indexAt(g, s.content, local, ctx);
          s.setSelection(anchor, anchor);
          press = { kind: "caret", anchor };
        } else {
          // The click that ends the editing does nothing else.
          void editing.finish();
        }
        return;
      }
      const id = textUnder(doc, e.page, ctx);
      if (id !== null) {
        const session = editExisting(editing, id, ctx, null);
        if (session === null) return;
        const g = editing.geometry(ctx.store.displayDocument);
        const local = g && toLocal(g, e.page);
        if (g && local) {
          const anchor = indexAt(g, session.content, local, ctx);
          session.setSelection(anchor, anchor);
          press = { kind: "caret", anchor };
        }
        return;
      }
      const snapper = ctx.snapper([]);
      press = { kind: "new", from: snapper.point(e.page, e).p, rawScreen: e.screen, snapper };
    },

    onPointerMove(e, ctx) {
      if (press === null) return;
      if (press.kind === "caret") {
        const s = editing.session;
        const g = editing.geometry(ctx.store.displayDocument);
        const local = g && toLocal(g, e.page);
        if (s && g && local) s.setSelection(press.anchor, indexAt(g, s.content, local, ctx));
        return;
      }
      if (press.kind === "resize" || press.kind === "rotate") {
        const s = editing.session;
        if (s === null || s.id !== press.id) {
          cancelHandleDrag(ctx);
          return;
        }
        if (!dragging) {
          if (Math.abs(e.screen.x - press.startScreen.x) < HANDLE_CLICK_PX && Math.abs(e.screen.y - press.startScreen.y) < HANDLE_CLICK_PX) return;
          dragging = true;
        }
        const doc = ctx.store.getSnapshot().document;
        if (doc === null) return;
        const { patch, label, guides } = computeHandleDrag(doc, press, e, ctx);
        s.setGeometryPreview(patch);
        ctx.setOverlay({ ...(label === null ? {} : { label }), ...(guides.length > 0 ? { guides } : {}) });
        return;
      }
      if (!dragging && Math.abs(e.screen.x - press.rawScreen.x) < NEW_BOX_PX && Math.abs(e.screen.y - press.rawScreen.y) < NEW_BOX_PX) return;
      dragging = true;
      ctx.setOverlay({ marquee: boxOf(press.from, press.snapper.point(e.page, e).p) });
    },

    onPointerUp(e, ctx) {
      const p = press;
      const wasDragging = dragging;
      reset();
      if (p === null) return;
      if (p.kind === "resize" || p.kind === "rotate") {
        ctx.setOverlay(null);
        const s = editing.session;
        if (!wasDragging || s === null || s.id !== p.id) return;
        const doc = ctx.store.getSnapshot().document;
        if (doc === null) {
          s.setGeometryPreview(null);
          return;
        }
        if (p.isNew) {
          const { patch } = computeHandleDrag(doc, p, e, ctx);
          if (patch !== null) s.applyGeometry(patch);
          else s.setGeometryPreview(null);
          return;
        }
        const label = p.kind === "resize" ? "Escalar" : "Rotar";
        void execEdit(
          ctx.store,
          (now) => {
            if (!isEditable(now, p.id)) {
              reportLost(ctx, now, p.id);
              return [];
            }
            return computeHandleDrag(now, p, e, ctx).commands;
          },
          label,
        ).finally(() => {
          if (editing.session === s) s.setGeometryPreview(null);
        });
        return;
      }
      if (p.kind !== "new") return;
      ctx.setOverlay(null);
      const doc = ctx.store.getSnapshot().document;
      if (doc === null) return;
      const end = p.snapper.point(e.page, e).p;
      const dragged = wasDragging ? boxOf(p.from, end) : null;
      const box = dragged ?? { x: p.from.x, y: p.from.y, width: 0, height: 0 };
      // A drag with a zero-length axis would make an empty box: a point text.
      const isBox = wasDragging && box.width > 0 && box.height > 0;
      const node = createText(
        {
          id: newId(),
          transform: { x: box.x, y: box.y, rotation: 0, scaleX: 1, scaleY: 1 },
          content: "",
          font: lastFont ?? DEFAULT_FONT,
          ...(isBox ? { mode: "box" as const, width: box.width, height: box.height } : {}),
        },
        doc.colorMode,
      );
      editNew(editing, node, ctx);
    },

    onPointerCancel(ctx) {
      if (cancelHandleDrag(ctx)) return;
      reset();
      ctx.setOverlay(null);
    },

    onKey(e, ctx) {
      if (e.key !== "Escape") return false;
      if (cancelHandleDrag(ctx)) return true;
      if (editing.session === null) return false;
      void editing.finish();
      return true;
    },

    onDeactivate(ctx) {
      cancelHandleDrag(ctx);
      reset();
      ctx.setOverlay(null);
      void editing.finish(true);
    },
  };
}
