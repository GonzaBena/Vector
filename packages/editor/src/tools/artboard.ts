import {
  addArtboardCommands,
  artboardAt,
  artboardBox,
  fitPageToContentCommands,
  IDENTITY,
  MIN_PAGE_MM,
  moveArtboardCommands,
  newId,
  removeArtboardCommands,
  resizePageAnchorCommands,
  resizePageRectCommands,
  type Artboard,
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
  kind: "resize";
  artboard: Artboard;
  handle: Handle;
  from: Point;
  anchor: Point;
  startPage: { width: number; height: number };
  snapper: Snapper;
};
type Drag = { kind: "move"; artboard: Artboard; from: Point; snapper: Snapper };

/** The artboard the tool works on: the active one, or the first. */
const activeOf = (doc: VectorDocument, ctx: Pick<ToolContext, "activeArtboard">): Artboard =>
  doc.artboards.find((a) => a.id === ctx.activeArtboard?.()) ?? doc.artboards[0]!;

const titleOf = (doc: VectorDocument, a: Artboard, w = a.width, h = a.height): string =>
  `${doc.artboards.length > 1 ? a.name : "Hoja"} · ${pageLabel(w, h)}`;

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
  /** Where the artboard sits (mm): `startPage` and `anchor` are relative to it, the result is not. */
  origin: Point = { x: 0, y: 0 },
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
  const snappedAbs = snapper ? snapper.point({ x: raw.x + origin.x, y: raw.y + origin.y }, e) : null;
  const snapped = snappedAbs
    ? { p: { x: snappedAbs.p.x - origin.x, y: snappedAbs.p.y - origin.y }, guides: snappedAbs.guides }
    : { p: raw, guides: [] as Guide[] };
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

  const box: Box = { x: left + origin.x, y: top + origin.y, width: right - left, height: bottom - top };
  const guides = landedGuides(snapped.guides, box);
  return { box, guides };
}

/**
 * Artboard tool (Shift+O): shows the active artboard with 8 resize handles (no rotation). A click
 * inside another artboard makes it the active one; dragging an artboard moves it together with the
 * artwork centered on it (Alt: the artboard alone). The first artboard is the page, fixed at the
 * origin: dragging its left or top edge shifts the top-level objects (and the other artboards) in
 * the same undo step and compensates the viewport pan so the artwork stays put on screen.
 */
export function artboardTool(): Tool {
  let grab: Grab | null = null;
  let drag: Drag | null = null;
  let draft: Box | null = null;
  let moved = false;
  let altMove = false;

  const cancel = (ctx: ToolContext) => {
    grab = null;
    drag = null;
    draft = null;
    moved = false;
    altMove = false;
    ctx.setOverlay(null);
  };

  return {
    id: "artboard",
    cursor: "default",
    frameless: true,

    overlay(ctx): Overlay | null {
      const doc = ctx.store.displayDocument;
      if (doc === null) return null;
      const a = activeOf(doc, ctx);
      return { artboard: { box: artboardBox(a), title: titleOf(doc, a) } };
    },

    cursorAt(h: Hover, ctx: ToolContext): string {
      if (grab !== null) return handleCursor(grab.handle, IDENTITY);
      if (drag !== null) return "grabbing";
      const doc = ctx.store.displayDocument;
      if (doc === null || h.screen === null) return "default";
      const a = activeOf(doc, ctx);
      const g = frameGeometry({ box: artboardBox(a), matrix: IDENTITY }, ctx.viewport);
      const hit = handleAt(g, h.screen);
      if (hit !== null && hit !== "rotate") return handleCursor(hit, IDENTITY);
      const under = artboardAt(doc, ctx.viewport.toPage(h.screen));
      return under !== null && under.id !== doc.artboards[0]!.id ? "move" : "default";
    },

    onPointerDown(e: ToolPointer, ctx: ToolContext): void {
      if (e.button !== 0) return;
      const doc = ctx.store.getSnapshot().document;
      if (doc === null) return;
      const a = activeOf(doc, ctx);
      const g = frameGeometry({ box: artboardBox(a), matrix: IDENTITY }, ctx.viewport);
      const hit = handleAt(g, e.screen);
      if (hit !== null && hit !== "rotate") {
        const size = { width: a.width, height: a.height };
        grab = {
          kind: "resize",
          artboard: a,
          handle: hit,
          from: e.page,
          anchor: handleAnchor(size, hit),
          startPage: size,
          snapper: ctx.snapper([]),
        };
        draft = artboardBox(a);
        moved = false;
        return;
      }
      const under = artboardAt(doc, e.page);
      if (under === null) return;
      ctx.setActiveArtboard?.(under.id);
      ctx.setOverlay({ artboard: { box: artboardBox(under), title: titleOf(doc, under) } });
      if (under.id !== doc.artboards[0]!.id) {
        drag = { kind: "move", artboard: under, from: e.page, snapper: ctx.snapper([]) };
        draft = artboardBox(under);
        moved = false;
        altMove = e.alt;
      }
    },

    onPointerMove(e: ToolPointer, ctx: ToolContext): void {
      const doc = ctx.store.displayDocument;
      if (grab !== null) {
        const g = grab;
        const a = g.artboard;
        const { box, guides } = computeArtboardRect(g.startPage, g.handle, g.from, e, g.anchor, g.snapper, { x: a.x, y: a.y });
        draft = box;
        moved = true;
        const measure = pageLabel(box.width, box.height);
        ctx.setOverlay({
          artboard: { box, title: doc ? titleOf(doc, a, box.width, box.height) : measure, label: measure },
          guides,
        });
        return;
      }
      if (drag === null) return;
      const d = drag;
      const a = d.artboard;
      const raw: Box = { x: a.x + (e.page.x - d.from.x), y: a.y + (e.page.y - d.from.y), width: a.width, height: a.height };
      const snap = d.snapper.box(raw, e);
      const box: Box = { ...raw, x: raw.x + snap.dx, y: raw.y + snap.dy };
      draft = box;
      moved = true;
      altMove = e.alt;
      ctx.setOverlay({
        artboard: { box, title: doc ? titleOf(doc, a) : a.name, label: `${mmShort(box.x)}, ${mmShort(box.y)} mm` },
        guides: landedGuides(snap.guides, box),
      });
    },

    onPointerUp(_e: ToolPointer, ctx: ToolContext): void {
      const finalRect = draft;
      const didMove = moved;
      const resizing = grab;
      const moving = drag;
      const alone = altMove;
      cancel(ctx);
      if (!didMove || finalRect === null) return;
      if (moving !== null) {
        const id = moving.artboard.id;
        void execEdit(
          ctx.store,
          (doc) => moveArtboardCommands(doc, id, finalRect.x, finalRect.y, { withContent: !alone, measureText: ctx.measureText }),
          "Mover mesa",
        );
        return;
      }
      if (resizing === null) return;
      const a = resizing.artboard;
      const isPage = a.x === 0 && a.y === 0 && a.id === ctx.store.getSnapshot().document?.artboards[0]?.id;
      if (!isPage) {
        void execEdit(
          ctx.store,
          () => [{ type: "updateArtboard", id: a.id, patch: { x: finalRect.x, y: finalRect.y, width: finalRect.width, height: finalRect.height } }],
          "Tamaño de mesa",
        );
        return;
      }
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
      if (grab !== null || drag !== null) {
        cancel(ctx);
      } else {
        ctx.setTool?.("select");
      }
      return true;
    },

    contextItems(_p: ToolPointer, ctx: ToolContext): ContextMenuEntry[] | null {
      const doc = ctx.store.getSnapshot().document;
      if (doc === null) return null;
      const a = activeOf(doc, ctx);
      const isPage = a.id === doc.artboards[0]!.id;
      const canFlip = Math.abs(a.width - a.height) > EPS;
      const items: ContextMenuEntry[] = [
        {
          id: "artboard.add",
          label: "Nueva mesa de trabajo",
          run: () => {
            const id = newId();
            void execEdit(ctx.store, (d) => addArtboardCommands(d, { id }), "Nueva mesa").then((sent) => {
              if (sent) ctx.setActiveArtboard?.(id);
            });
          },
        },
        {
          id: "artboard.remove",
          label: `Eliminar «${a.name}»`,
          disabled: doc.artboards.length < 2,
          run: () => {
            const id = a.id;
            void execEdit(ctx.store, (d) => removeArtboardCommands(d, id), "Eliminar mesa").then((sent) => {
              if (sent) ctx.setActiveArtboard?.(ctx.store.getSnapshot().document?.artboards[0]?.id ?? "");
            });
          },
        },
        {
          id: "artboard.fit",
          label: "Ajustar al contenido",
          disabled: !isPage,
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
            const id = a.id;
            void execEdit(
              ctx.store,
              (d) => {
                if (id === d.artboards[0]!.id) return resizePageAnchorCommands(d, d.page.height, d.page.width, "center");
                const cur = d.artboards.find((x) => x.id === id);
                return cur ? [{ type: "updateArtboard", id, patch: { width: cur.height, height: cur.width } }] : [];
              },
              isPage ? "Orientación de página" : "Orientación de mesa",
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
      return items;
    },
  };
}
