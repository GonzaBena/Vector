import {
  fitPageToContentCommands,
  IDENTITY,
  MIN_PAGE_MM,
  resizePageAnchorCommands,
  resizePageRectCommands,
  type Box,
  type Guide,
  type Handle,
  type Point,
  type VectorDocument,
} from "@vector/core";
import { execEdit } from "../edit/run-edit";
import { landedGuides, type Snapper } from "../edit/snapper";
import { handleCursor } from "../view/cursors";
import { mmShort } from "../view/format";
import { frameGeometry, handleAt } from "../view/handles";
import type { ContextMenuEntry } from "../ui/ContextMenu";
import type { Hover, Overlay, Tool, ToolContext, ToolPointer } from "./types";

const EPS = 1e-9;

type Grab = {
  handle: Handle;
  from: Point;
  anchor: Point;
  startPage: { width: number; height: number };
  snapper: Snapper;
};

const pageBox = (doc: VectorDocument): Box => ({ x: 0, y: 0, width: doc.page.width, height: doc.page.height });

const pageLabel = (w: number, h: number): string => `${mmShort(w)} × ${mmShort(h)} mm`;

function handleAnchor(page: { width: number; height: number }, handle: Handle): Point {
  const x = handle.endsWith("w") ? 0 : handle.endsWith("e") ? page.width : page.width / 2;
  const y = handle.startsWith("n") ? 0 : handle.startsWith("s") ? page.height : page.height / 2;
  return { x, y };
}

/**
 * Computes the dragged artboard rectangle (in original page mm) for `handle` moved from `from` to `e`.
 * - `Shift` preserves the original aspect ratio.
 * - `Alt` resizes symmetrically from the center of the page.
 * - `Ctrl` suspends snapping (handled by `snapper`).
 */
export function computeArtboardRect(
  startPage: { width: number; height: number },
  handle: Handle,
  from: Point,
  e: Pick<ToolPointer, "page" | "shift" | "alt" | "ctrl">,
  anchor: Point,
  snapper: Snapper | null,
): { box: Box; guides: Guide[] } {
  const W = startPage.width;
  const H = startPage.height;
  const w = handle.endsWith("w");
  const eEdge = handle.endsWith("e");
  const n = handle.startsWith("n");
  const s = handle.startsWith("s");

  const dx = e.page.x - from.x;
  const dy = e.page.y - from.y;
  const raw = { x: anchor.x + dx, y: anchor.y + dy };
  const snapped = snapper ? snapper.point(raw, e) : { p: raw, guides: [] as Guide[] };
  const sdx = w || eEdge ? snapped.p.x - anchor.x : 0;
  const sdy = n || s ? snapped.p.y - anchor.y : 0;

  let left = 0;
  let right = W;
  let top = 0;
  let bottom = H;

  if (e.alt) {
    if (eEdge) {
      right = W + sdx;
      left = -sdx;
    } else if (w) {
      left = sdx;
      right = W - sdx;
    }
    if (s) {
      bottom = H + sdy;
      top = -sdy;
    } else if (n) {
      top = sdy;
      bottom = H - sdy;
    }
    const cw = Math.max(MIN_PAGE_MM, right - left);
    const ch = Math.max(MIN_PAGE_MM, bottom - top);
    left = (W - cw) / 2;
    right = left + cw;
    top = (H - ch) / 2;
    bottom = top + ch;
  } else {
    if (eEdge) right = Math.max(MIN_PAGE_MM, W + sdx);
    if (w) left = Math.min(W - MIN_PAGE_MM, sdx);
    if (s) bottom = Math.max(MIN_PAGE_MM, H + sdy);
    if (n) top = Math.min(H - MIN_PAGE_MM, sdy);
  }

  if (e.shift && W > 0 && H > 0) {
    const sx = (right - left) / W;
    const sy = (bottom - top) / H;
    const horiz = eEdge || w;
    const vert = n || s;
    const minFactor = Math.max(MIN_PAGE_MM / W, MIN_PAGE_MM / H);
    const f = Math.max(minFactor, horiz && vert ? Math.max(sx, sy) : horiz ? sx : sy);
    const width = W * f;
    const height = H * f;
    if (e.alt) {
      left = (W - width) / 2;
      top = (H - height) / 2;
    } else {
      left = w ? W - width : eEdge ? 0 : (W - width) / 2;
      top = n ? H - height : s ? 0 : (H - height) / 2;
    }
    right = left + width;
    bottom = top + height;
  }

  const box: Box = { x: left, y: top, width: right - left, height: bottom - top };
  const guides = landedGuides(snapped.guides, box);
  return { box, guides };
}

/**
 * Artboard / page tool (Shift+O): selects the document page with 8 resize handles (no rotation).
 * Dragging the left or top edges shifts top-level objects in the same undo step and compensates
 * the viewport pan so artwork stays anchored in place on screen.
 */
export function artboardTool(): Tool {
  let grab: Grab | null = null;
  let draft: Box | null = null;
  let moved = false;

  const cancel = (ctx: ToolContext) => {
    grab = null;
    draft = null;
    moved = false;
    ctx.setOverlay(null);
  };

  return {
    id: "artboard",
    cursor: "default",
    frameless: true,

    overlay(ctx): Overlay | null {
      const doc = ctx.store.displayDocument;
      if (doc === null) return null;
      return {
        artboard: {
          box: pageBox(doc),
          title: `Hoja · ${pageLabel(doc.page.width, doc.page.height)}`,
        },
      };
    },

    cursorAt(h: Hover, ctx: ToolContext): string {
      if (grab !== null) return handleCursor(grab.handle, IDENTITY);
      const doc = ctx.store.displayDocument;
      if (doc === null || h.screen === null) return "default";
      const g = frameGeometry({ box: pageBox(doc), matrix: IDENTITY }, ctx.viewport);
      const hit = handleAt(g, h.screen);
      return hit !== null && hit !== "rotate" ? handleCursor(hit, IDENTITY) : "default";
    },

    onPointerDown(e: ToolPointer, ctx: ToolContext): void {
      if (e.button !== 0) return;
      const doc = ctx.store.getSnapshot().document;
      if (doc === null) return;
      const g = frameGeometry({ box: pageBox(doc), matrix: IDENTITY }, ctx.viewport);
      const hit = handleAt(g, e.screen);
      if (hit === null || hit === "rotate") return;
      grab = {
        handle: hit,
        from: e.page,
        anchor: handleAnchor(doc.page, hit),
        startPage: { ...doc.page },
        snapper: ctx.snapper([]),
      };
      draft = pageBox(doc);
      moved = false;
    },

    onPointerMove(e: ToolPointer, ctx: ToolContext): void {
      if (grab === null) return;
      const { box, guides } = computeArtboardRect(grab.startPage, grab.handle, grab.from, e, grab.anchor, grab.snapper);
      draft = box;
      moved = true;
      const measure = pageLabel(box.width, box.height);
      ctx.setOverlay({
        artboard: { box, title: `Hoja · ${measure}`, label: measure },
        guides,
      });
    },

    onPointerUp(_e: ToolPointer, ctx: ToolContext): void {
      if (grab === null) return;
      const finalRect = draft;
      const didMove = moved;
      cancel(ctx);
      if (!didMove || finalRect === null) return;
      const k = ctx.viewport.pxPerMm();
      void execEdit(ctx.store, (doc) => resizePageRectCommands(doc, finalRect), "Tamaño de página").then((sent) => {
        if (sent && (Math.abs(finalRect.x) > EPS || Math.abs(finalRect.y) > EPS)) {
          ctx.viewport.panBy(finalRect.x * k, finalRect.y * k);
        }
      });
    },

    onPointerCancel(ctx: ToolContext): void {
      cancel(ctx);
    },

    onDeactivate(ctx: ToolContext): void {
      cancel(ctx);
    },

    onKey(e: KeyboardEvent, ctx: ToolContext): boolean {
      if (e.key !== "Escape") return false;
      if (grab !== null) {
        cancel(ctx);
      } else {
        ctx.setTool?.("select");
      }
      return true;
    },

    contextItems(_p: ToolPointer, ctx: ToolContext): ContextMenuEntry[] | null {
      const doc = ctx.store.getSnapshot().document;
      if (doc === null) return null;
      const canFlip = Math.abs(doc.page.width - doc.page.height) > EPS;
      return [
        {
          id: "artboard.fit",
          label: "Ajustar al contenido",
          run: () => {
            void execEdit(
              ctx.store,
              (d) => fitPageToContentCommands(d, { measureText: ctx.measureText }),
              "Ajustar página al contenido",
            );
          },
        },
        {
          id: "artboard.flip",
          label: "Invertir orientación",
          disabled: !canFlip,
          run: () => {
            void execEdit(
              ctx.store,
              (d) => resizePageAnchorCommands(d, d.page.height, d.page.width, "center"),
              "Orientación de página",
            );
          },
        },
        {
          id: "artboard.exit",
          label: "Salir de mesa de trabajo",
          shortcut: "Esc",
          run: () => ctx.setTool?.("select"),
        },
      ];
    },
  };
}
