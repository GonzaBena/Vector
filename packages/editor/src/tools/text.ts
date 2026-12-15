import {
  applyToPoint,
  createText,
  findNode,
  hitTest,
  indexAtPoint,
  invert,
  isEditable,
  newId,
  type Box,
  type Point,
  type SceneNode,
  type TextNode,
  type VectorDocument,
} from "@vector/core";
import { BLINK_MS, TextEditSession, type TextEditing, type TextGeometry } from "../edit/text-edit";
import { pickTarget } from "./shape";
import { HIT_PX } from "./select";
import type { Overlay, Tool, ToolContext, ToolId, ToolPointer } from "./types";

/** A drag shorter than this (mm, both axes) is a click: it makes a point text. */
const CLICK_MM = 0.5;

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
    return indexAtPoint(g.node, content, fonts, p);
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

type Press =
  | { kind: "caret"; anchor: number }
  | { kind: "new"; from: Point; raw: Point; snapper: ReturnType<ToolContext["snapper"]> };

/**
 * Texto (T). A click on empty space makes a point text with its top-left corner there; a drag
 * makes a box text of that size; a click on a text edits it. While editing, clicks and drags
 * inside the text move the caret and select; the typing goes to the `TextEditor` field. Esc, a
 * click outside the text or switching tools ends the editing (one edit, "Texto") and leaves the
 * text selected.
 */
export function textTool(editing: TextEditing): Tool {
  let press: Press | null = null;
  let dragging = false;

  const reset = () => {
    press = null;
    dragging = false;
  };

  const boxOf = (a: Point, b: Point): Box => ({
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(b.x - a.x),
    height: Math.abs(b.y - a.y),
  });

  return {
    id: "text",
    cursor: "text",
    // While editing the text has no frame of its own to grab.
    get frameless() {
      return editing.session !== null;
    },

    overlay(ctx) {
      const g = editing.geometry(ctx.store.displayDocument);
      const s = editing.session;
      if (g === null || s === null) return null;
      const on = Math.floor((Date.now() - s.activity) / BLINK_MS) % 2 === 0;
      const o: Overlay = { text: { matrix: g.matrix, caret: s.selStart === s.selEnd && on ? g.caret : null, selection: g.selection } };
      return o;
    },

    onPointerDown(e, ctx) {
      reset();
      const doc = ctx.store.getSnapshot().document;
      if (doc === null) return;
      const s = editing.session;
      if (s !== null) {
        const g = editing.geometry(ctx.store.displayDocument);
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
      press = { kind: "new", from: snapper.point(e.page, e).p, raw: e.page, snapper };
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
      if (!dragging && Math.abs(e.page.x - press.raw.x) < CLICK_MM && Math.abs(e.page.y - press.raw.y) < CLICK_MM) return;
      dragging = true;
      ctx.setOverlay({ marquee: boxOf(press.from, press.snapper.point(e.page, e).p) });
    },

    onPointerUp(e, ctx) {
      const p = press;
      const wasDragging = dragging;
      reset();
      if (p === null || p.kind !== "new") return;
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
      reset();
      ctx.setOverlay(null);
    },

    onKey(e) {
      if (e.key !== "Escape" || editing.session === null) return false;
      void editing.finish();
      return true;
    },

    onDeactivate(ctx) {
      reset();
      ctx.setOverlay(null);
      void editing.finish(true);
    },
  };
}
