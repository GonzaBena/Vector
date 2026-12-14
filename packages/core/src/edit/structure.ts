import type { Command } from "../commands/types";
import { newId } from "../model/id";
import type { Found } from "../model/tree";
import type { SceneNode, VectorDocument } from "../model/types";
import { isEditable } from "./hit";
import { pageDeltaIn, parentMatrix, topmost } from "./common";

const DUPLICATE_OFFSET = 5; // mm, right and down in page space

/** Deep copy with a new id on the node and every descendant. */
export function cloneWithNewIds(node: SceneNode): SceneNode {
  const copy = JSON.parse(JSON.stringify(node)) as SceneNode;
  const renew = (n: SceneNode) => {
    n.id = newId();
    if (n.type === "group") n.children.forEach(renew);
  };
  renew(copy);
  return copy;
}

/** Copies each object just above its original, shifted 5 mm right and 5 mm down on the page. */
export function duplicateCommands(doc: VectorDocument, ids: string[]): { commands: Command[]; newIds: string[] } {
  const found = topmost(doc, ids);
  const copies = found.map((f) => {
    const copy = cloneWithNewIds(f.node);
    const d = pageDeltaIn(parentMatrix(doc, f), DUPLICATE_OFFSET, DUPLICATE_OFFSET) ?? { x: 0, y: 0 };
    copy.transform = { ...copy.transform, x: copy.transform.x + d.x, y: copy.transform.y + d.y };
    return { f, copy };
  });
  // Highest index first, so an insertion never shifts a sibling that still has to be copied.
  const commands = [...copies]
    .sort((a, b) => b.f.index - a.f.index)
    .map(({ f, copy }): Command => ({ type: "createNode", parentId: f.parent.id, index: f.index + 1, node: copy }));
  return { commands, newIds: copies.map((c) => c.copy.id) };
}

/** Deletes the editable objects among `ids` (locked ones, or inside a locked group or layer, are kept). */
export function deleteCommands(doc: VectorDocument, ids: string[]): Command[] {
  return topmost(doc, ids.filter((id) => isEditable(doc, id))).map((f) => ({ type: "deleteNode", id: f.node.id }));
}

type Order = "forward" | "backward" | "front" | "back";

function reorder(siblings: string[], sel: Set<string>, where: Order): string[] {
  const out = siblings.slice();
  switch (where) {
    case "front":
      return [...out.filter((id) => !sel.has(id)), ...out.filter((id) => sel.has(id))];
    case "back":
      return [...out.filter((id) => sel.has(id)), ...out.filter((id) => !sel.has(id))];
    case "forward":
      for (let i = out.length - 2; i >= 0; i--) {
        if (sel.has(out[i]!) && !sel.has(out[i + 1]!)) [out[i], out[i + 1]] = [out[i + 1]!, out[i]!];
      }
      return out;
    case "backward":
      for (let i = 1; i < out.length; i++) {
        if (sel.has(out[i]!) && !sel.has(out[i - 1]!)) [out[i], out[i - 1]] = [out[i - 1]!, out[i]!];
      }
      return out;
  }
}

/**
 * Changes stacking order within each object's own parent (never across layers or groups).
 * Only selected objects are moved: they travel up for forward/front, down for backward/back.
 */
export function orderCommands(doc: VectorDocument, ids: string[], where: Order): Command[] {
  const byParent = new Map<string, Found[]>();
  for (const f of topmost(doc, ids)) byParent.set(f.parent.id, [...(byParent.get(f.parent.id) ?? []), f]);
  const out: Command[] = [];
  const up = where === "forward" || where === "front";
  for (const [parentId, group] of byParent) {
    const cur = group[0]!.parent.children.map((n) => n.id);
    const target = reorder(cur, new Set(group.map((f) => f.node.id)), where);
    // Fill positions from the side the selection moves towards; the node needed there always sits
    // on the other side, so positions already settled are never disturbed.
    for (let step = 0; step < cur.length; step++) {
      const k = up ? cur.length - 1 - step : step;
      const id = target[k]!;
      if (cur[k] === id) continue;
      cur.splice(cur.indexOf(id), 1);
      cur.splice(k, 0, id);
      out.push({ type: "moveNode", id, parentId, index: k });
    }
  }
  return out;
}
