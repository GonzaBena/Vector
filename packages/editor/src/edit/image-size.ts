import { applyToPoint, resizeCommands, selectionBox, type Command, type VectorDocument } from "@vector/core";

const EPS = 1e-9;

/** The visible size of the object `id` in mm of page (its box times its scale); null when it has none. */
export function visibleSize(doc: VectorDocument, id: string): { width: number; height: number } | null {
  const sel = selectionBox(doc, [id]);
  if (!sel) return null;
  return { width: sel.box.width * Math.hypot(sel.matrix[0], sel.matrix[1]), height: sel.box.height * Math.hypot(sel.matrix[2], sel.matrix[3]) };
}

/**
 * Commands to give the object `id` a visible size of `width × height` mm, its top-left corner (in
 * its own frame) staying where it is. The same resize as dragging the bottom-right handle, so its
 * rotation, bindings and the rest of its properties are untouched. Nothing to do gives `[]`.
 */
export function imageSizeCommands(doc: VectorDocument, id: string, width: number, height: number): Command[] {
  const sel = selectionBox(doc, [id]);
  if (!sel || !(width > 0) || !(height > 0)) return [];
  const m = sel.matrix;
  const sx = Math.hypot(m[0], m[1]);
  const sy = Math.hypot(m[2], m[3]);
  if (sx === 0 || sy === 0) return [];
  if (Math.abs(sel.box.width * sx - width) < EPS && Math.abs(sel.box.height * sy - height) < EPS) return [];
  const from = applyToPoint(m, { x: sel.box.x + sel.box.width, y: sel.box.y + sel.box.height });
  const to = applyToPoint(m, { x: sel.box.x + width / sx, y: sel.box.y + height / sy });
  return resizeCommands(doc, [id], "se", from, to);
}
