import { convertColor, type ColorMode } from "../color";
import { createGroup } from "../model/factory";
import { findNode, walkNodes, type Found } from "../model/tree";
import type { VectorDocument } from "../model/types";
import { CommandError, type Command } from "./types";

/** Wraps `ids` (siblings) in a new group placed where the first of them sits in document order. */
export function groupCommands(doc: VectorDocument, ids: string[], opts: { clip?: boolean } = {}): Command {
  const unique = [...new Set(ids)];
  if (unique.length === 0) throw new CommandError("INVALID_VALUE", "groupCommands needs at least one id");
  const found: Found[] = unique.map((id) => {
    const f = findNode(doc, id);
    if (!f) throw new CommandError("NODE_NOT_FOUND", id);
    return f;
  });
  const parentId = found[0]!.parent.id;
  if (found.some((f) => f.parent.id !== parentId)) {
    throw new CommandError("INVALID_PARENT", "nodes to group must share a parent");
  }
  found.sort((a, b) => a.index - b.index);
  const group = createGroup([], { clip: opts.clip ?? false });
  return {
    type: "batch",
    label: "group",
    commands: [
      { type: "createNode", parentId, index: found[0]!.index, node: group },
      ...found.map((f, i): Command => ({ type: "moveNode", id: f.node.id, parentId: group.id, index: i })),
    ],
  };
}

/** Moves a group's children to its place in the parent (baking in offset and opacity) and deletes it. */
export function ungroupCommands(doc: VectorDocument, groupId: string): Command {
  const f = findNode(doc, groupId);
  if (!f) throw new CommandError("NODE_NOT_FOUND", groupId);
  const g = f.node;
  if (g.type !== "group") throw new CommandError("INVALID_VALUE", `${groupId} is not a group`);
  const t = g.transform;
  if (t.rotation !== 0 || t.scaleX !== 1 || t.scaleY !== 1) {
    throw new CommandError("INVALID_VALUE", "ungroup of rotated or scaled group not supported yet");
  }
  const commands: Command[] = [];
  g.children.forEach((child, i) => {
    const patch: Record<string, unknown> = {};
    if (t.x !== 0 || t.y !== 0) {
      patch.transform = { x: child.transform.x + t.x, y: child.transform.y + t.y };
    }
    if (g.opacity !== 1) patch.opacity = child.opacity * g.opacity;
    if (Object.keys(patch).length > 0) commands.push({ type: "updateNode", id: child.id, patch });
    commands.push({ type: "moveNode", id: child.id, parentId: f.parent.id, index: f.index + i });
  });
  commands.push({ type: "deleteNode", id: groupId });
  return { type: "batch", label: "ungroup", commands };
}

/** Converts every node fill/stroke and color variable to `mode`, and sets the document's color mode. */
export function colorModeCommands(doc: VectorDocument, mode: ColorMode): Command {
  const commands: Command[] = [];
  walkNodes(doc, (node) => {
    const { fill, stroke } = node.style;
    const style: Record<string, unknown> = {};
    if (fill) {
      const next = convertColor(fill, mode);
      if (next !== fill) style.fill = next;
    }
    if (stroke) {
      const next = convertColor(stroke.color, mode);
      if (next !== stroke.color) style.stroke = { ...stroke, color: next };
    }
    if (Object.keys(style).length > 0) commands.push({ type: "updateNode", id: node.id, patch: { style } });
  });
  for (const v of doc.variables) {
    if (v.type !== "color") continue;
    const next = convertColor(v.value, mode);
    if (next !== v.value) commands.push({ type: "setVariable", name: v.name, value: next });
  }
  commands.push({ type: "updateDocument", patch: { colorMode: mode } });
  return { type: "batch", label: "colorMode", commands };
}
