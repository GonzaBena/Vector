import type { Command } from "../commands/types";
import { nodeBounds, type Box } from "../geometry/bounds";
import type { TextNode, VectorDocument } from "../model/types";
import { topmost } from "./common";
import { isSelectable } from "./hit";
import { moveCommands } from "./transform";

export type AlignMode = "left" | "hcenter" | "right" | "top" | "vcenter" | "bottom";
export type DistributeMode = "hspace" | "vspace";
/** What `alignCommands` lines the objects up against. */
export type AlignTo = "selection" | "page";

type Measure = (n: TextNode) => Box;
type Item = { id: string; box: Box };

const EPS = 1e-9;

/** The objects an alignment may move, with their page bounds: topmost, not hidden, not locked. */
function movable(doc: VectorDocument, ids: readonly string[], measureText?: Measure): Item[] {
  const out: Item[] = [];
  for (const f of topmost(doc, [...ids])) {
    if (!isSelectable(doc, f.node.id)) continue;
    const box = nodeBounds(doc, f.node.id, measureText);
    if (box) out.push({ id: f.node.id, box });
  }
  return out;
}

/** The ids `alignCommands` and `distributeCommands` would act on (a UI enables its buttons by their count). */
export function alignTargets(doc: VectorDocument, ids: readonly string[], measureText?: Measure): string[] {
  return movable(doc, ids, measureText).map((i) => i.id);
}

function unionBox(items: readonly Item[]): Box {
  const x = Math.min(...items.map((i) => i.box.x));
  const y = Math.min(...items.map((i) => i.box.y));
  const right = Math.max(...items.map((i) => i.box.x + i.box.width));
  const bottom = Math.max(...items.map((i) => i.box.y + i.box.height));
  return { x, y, width: right - x, height: bottom - y };
}

/** One move per object that has to go anywhere (page-space displacement, converted per parent frame). */
function moves(doc: VectorDocument, deltas: readonly { id: string; dx: number; dy: number }[]): Command[] {
  return deltas.flatMap(({ id, dx, dy }) => (Math.abs(dx) < EPS && Math.abs(dy) < EPS ? [] : moveCommands(doc, [id], dx, dy)));
}

/**
 * Moves the objects so that their `mode` edge or center coincides with the one of the reference:
 * the union of the objects (needs two or more) or the page. A group moves as one piece; locked and
 * hidden objects stay where they are. Nothing to do gives `[]`.
 */
export function alignCommands(
  doc: VectorDocument,
  ids: readonly string[],
  mode: AlignMode,
  to: AlignTo,
  measureText?: Measure,
): Command[] {
  const items = movable(doc, ids, measureText);
  if (items.length === 0 || (to === "selection" && items.length < 2)) return [];
  const ref: Box = to === "page" ? { x: 0, y: 0, width: doc.page.width, height: doc.page.height } : unionBox(items);
  return moves(
    doc,
    items.map(({ id, box }) => {
      switch (mode) {
        case "left":
          return { id, dx: ref.x - box.x, dy: 0 };
        case "hcenter":
          return { id, dx: ref.x + ref.width / 2 - (box.x + box.width / 2), dy: 0 };
        case "right":
          return { id, dx: ref.x + ref.width - (box.x + box.width), dy: 0 };
        case "top":
          return { id, dx: 0, dy: ref.y - box.y };
        case "vcenter":
          return { id, dx: 0, dy: ref.y + ref.height / 2 - (box.y + box.height / 2) };
        case "bottom":
          return { id, dx: 0, dy: ref.y + ref.height - (box.y + box.height) };
      }
    }),
  );
}

/**
 * Spaces objects evenly along the horizontal or vertical axis:
 * - `to = "selection"` (default): needs three or more objects; keeps the first and the last one
 *   (by position) in place and makes the gaps between neighbors equal.
 * - `to = "page"`: distributes one or more objects evenly across the page (`doc.page`) with equal
 *   margins and inter-object gaps.
 * Locked and hidden objects are left out.
 */
export function distributeCommands(
  doc: VectorDocument,
  ids: readonly string[],
  mode: DistributeMode,
  toOrMeasure?: AlignTo | Measure,
  measureArg?: Measure,
): Command[] {
  const to: AlignTo = typeof toOrMeasure === "string" ? toOrMeasure : "selection";
  const measureText = typeof toOrMeasure === "function" ? toOrMeasure : measureArg;
  const items = movable(doc, ids, measureText);
  if (items.length === 0) return [];
  const h = mode === "hspace";
  const start = (i: Item) => (h ? i.box.x : i.box.y);
  const size = (i: Item) => (h ? i.box.width : i.box.height);
  const sorted = [...items].sort((a, b) => start(a) - start(b));

  if (to === "page") {
    const pageSpan = h ? doc.page.width : doc.page.height;
    const total = sorted.reduce((sum, i) => sum + size(i), 0);
    const gap = (pageSpan - total) / (sorted.length + 1);
    let at = gap;
    const deltas: { id: string; dx: number; dy: number }[] = [];
    for (const item of sorted) {
      const d = at - start(item);
      deltas.push(h ? { id: item.id, dx: d, dy: 0 } : { id: item.id, dx: 0, dy: d });
      at += size(item) + gap;
    }
    return moves(doc, deltas);
  }

  if (sorted.length < 3) return [];
  const first = sorted[0]!;
  const last = sorted[sorted.length - 1]!;
  const span = start(last) + size(last) - start(first);
  const gap = (span - sorted.reduce((sum, i) => sum + size(i), 0)) / (sorted.length - 1);
  let at = start(first) + size(first) + gap;
  const deltas: { id: string; dx: number; dy: number }[] = [];
  for (const item of sorted.slice(1, -1)) {
    const d = at - start(item);
    deltas.push(h ? { id: item.id, dx: d, dy: 0 } : { id: item.id, dx: 0, dy: d });
    at += size(item) + gap;
  }
  return moves(doc, deltas);
}
