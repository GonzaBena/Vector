import { groupCommands, placedOutside, ungroupCommands } from "../commands/helpers";
import { CommandError, type Command } from "../commands/types";
import { nodeWorldMatrix } from "../geometry/bounds";
import { fromTransform, IDENTITY, multiply, type Matrix } from "../geometry/matrix";
import { newId } from "../model/id";
import { findContainer, findNode, walkNodes } from "../model/tree";
import type { Found } from "../model/tree";
import type { GroupNode, SceneNode, VectorDocument } from "../model/types";
import { isEditable } from "./hit";
import { pageDeltaIn, parentMatrix, safeInvert, topmost } from "./common";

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

/**
 * Groups sibling `ids` (at least 2) into a clipping group. The one highest in drawing order becomes
 * the mask (index 0 of the group, `clip: true`).
 */
export function clipCommands(doc: VectorDocument, ids: string[]): { command: Command; groupId: string } {
  const unique = [...new Set(ids)];
  if (unique.length < 2) throw new CommandError("INVALID_VALUE", "a clipping mask needs at least 2 objects");
  const grouped = groupCommands(doc, unique, { clip: true });
  if (grouped.type !== "batch") throw new CommandError("INVALID_VALUE", "unexpected group command");
  const create = grouped.commands[0];
  if (create?.type !== "createNode") throw new CommandError("INVALID_VALUE", "unexpected group command");
  const groupId = create.node.id;
  const top = unique
    .map((id) => findNode(doc, id)!)
    .reduce((a, b) => (b.index > a.index ? b : a));
  return {
    command: { ...grouped, label: "clip", commands: [...grouped.commands, { type: "moveNode", id: top.node.id, parentId: groupId, index: 0 }] },
    groupId,
  };
}

/** Releases a clipping group: its children go to the parent and the group is deleted. */
export function releaseClipCommands(doc: VectorDocument, groupId: string): Command {
  const n = findNode(doc, groupId)?.node;
  if (!n) throw new CommandError("NODE_NOT_FOUND", groupId);
  if (n.type !== "group" || !n.clip) throw new CommandError("INVALID_VALUE", `${groupId} is not a clipping group`);
  return ungroupCommands(doc, groupId);
}

/**
 * A copy of the node as it must be to look the same as a direct child of a layer: the transforms of
 * all the groups above it are passed down, as when ungrouping (opacity is not baked in). Null when
 * a transform cannot express it, or the node does not exist.
 */
export function nodeInPage(doc: VectorDocument, id: string): SceneNode | null {
  let f = findNode(doc, id);
  if (!f) return null;
  let node: SceneNode | null = JSON.parse(JSON.stringify(f.node)) as SceneNode;
  while (f && "type" in f.parent && f.parent.type === "group") {
    const g: GroupNode = f.parent;
    node = placedOutside(node, fromTransform(g.transform), g.transform);
    if (node === null) return null;
    f = findNode(doc, g.id);
  }
  return node;
}

const isIdentityMatrix = (m: Matrix) => m.every((v, i) => Math.abs(v - IDENTITY[i]!) < 1e-12);

/** Emits updateNode commands that turn `before` (and its descendants) into `after`. */
function diffPlaced(before: SceneNode, after: SceneNode, out: Command[]): void {
  const patch: Record<string, unknown> = {};
  if (JSON.stringify(before.transform) !== JSON.stringify(after.transform)) patch.transform = after.transform;
  if (before.type === "line" && after.type === "line" && before.points !== after.points) patch.points = after.points;
  if (before.type === "path" && after.type === "path" && before.subpaths !== after.subpaths) patch.subpaths = after.subpaths;
  if (Object.keys(patch).length > 0) out.push({ type: "updateNode", id: before.id, patch });
  if (before.type === "group" && after.type === "group" && before.children !== after.children) {
    before.children.forEach((c, i) => diffPlaced(c, after.children[i]!, out));
  }
}

function containsId(node: SceneNode, id: string): boolean {
  if (node.id === id) return true;
  return node.type === "group" && node.children.some((c) => containsId(c, id));
}

/**
 * Moves editable `ids` (deduplicated with `topmost`, preserving document order) into
 * `targetParentId` at pre-move insertion slot `targetIndex` (0..children.length).
 * When a node changes parent, its transform (and sheared path/line points) is adjusted so it stays
 * at the same place on the page. Rejects cycles, locked targets, and unexpressible skew.
 */
export function reparentCommands(
  doc: VectorDocument,
  ids: string[],
  targetParentId: string,
  targetIndex: number,
): Command[] {
  const target = findContainer(doc, targetParentId);
  if (!target) {
    throw new CommandError(findNode(doc, targetParentId) ? "INVALID_PARENT" : "NODE_NOT_FOUND", targetParentId);
  }
  const targetLocked = "transform" in target ? !isEditable(doc, targetParentId) : target.locked;
  if (targetLocked) throw new CommandError("INVALID_PARENT", `target "${targetParentId}" is locked`);

  const found = topmost(doc, ids).filter((f) => isEditable(doc, f.node.id));
  if (found.length === 0) return [];

  for (const f of found) {
    if (containsId(f.node, targetParentId)) {
      throw new CommandError("INVALID_PARENT", "cannot move a node into itself or a descendant");
    }
  }

  // Keep moved items in document stacking order (bottom to top).
  const rank = new Map<string, number>();
  let r = 0;
  walkNodes(doc, (n) => rank.set(n.id, r++));
  found.sort((a, b) => (rank.get(a.node.id) ?? 0) - (rank.get(b.node.id) ?? 0));

  const targetWorld = "transform" in target ? nodeWorldMatrix(doc, targetParentId) : IDENTITY;
  const invTarget = safeInvert(targetWorld);
  if (invTarget === null) throw new CommandError("INVALID_VALUE", "target group has a singular transform");

  const cur = target.children.map((c) => c.id);
  const slot = Math.max(0, Math.min(Math.trunc(targetIndex), cur.length));
  const movedSet = new Set(found.map((f) => f.node.id));
  const beforeCount = found.filter((f) => f.parent.id === targetParentId && f.index < slot).length;
  const kept = cur.filter((id) => !movedSet.has(id));
  const base = slot - beforeCount;
  const anchor = kept[base];

  const desired = [...kept.slice(0, base), ...found.map((f) => f.node.id), ...kept.slice(base)];
  if (found.every((f) => f.parent.id === targetParentId) && desired.every((id, i) => cur[i] === id)) {
    return [];
  }

  const out: Command[] = [];
  for (const f of found) {
    if (f.parent.id !== targetParentId) {
      const rel = multiply(invTarget, parentMatrix(doc, f));
      if (!isIdentityMatrix(rel)) {
        const placed = placedOutside(f.node, rel, null);
        if (placed === null) {
          throw new CommandError("INVALID_VALUE", "cannot reparent skewed node into target parent");
        }
        diffPlaced(f.node, placed, out);
      }
    }
    const existing = cur.indexOf(f.node.id);
    if (existing >= 0) cur.splice(existing, 1);
    const idx = anchor === undefined ? cur.length : cur.indexOf(anchor);
    cur.splice(idx, 0, f.node.id);
    out.push({ type: "moveNode", id: f.node.id, parentId: targetParentId, index: idx });
  }
  return out;
}
