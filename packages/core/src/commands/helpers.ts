import { convertColor, type ColorMode } from "../color";
import { convertGradientColorMode } from "../render/gradient";
import { applyToPoint, fromTransform, multiply, type Matrix } from "../geometry/matrix";
import { createGroup } from "../model/factory";
import { findNode, walkNodes, type Found } from "../model/tree";
import type { GroupNode, LineNode, PathNode, Point, SceneNode, Transform, VectorDocument } from "../model/types";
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

const EPS = 1e-9;
const IDENTITY_TRANSFORM: Transform = { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 };
const DEG = 180 / Math.PI;

/** `v` rounded when it is within 1e-9 of a whole number (float noise of the decompositions), never -0. */
function snap(v: number): number {
  const r = Math.round(v);
  const out = Math.abs(v - r) < EPS ? r : v;
  return out === 0 ? 0 : out;
}

const snapped = (t: Transform): Transform => ({
  ...t,
  rotation: snap(t.rotation),
  scaleX: snap(t.scaleX),
  scaleY: snap(t.scaleY),
});

/**
 * The transform whose matrix is `m`, when there is one: its axes must stay perpendicular (no
 * skew). A transform is rotate·scale, so a stretch along axes the child is rotated against (other
 * than by a multiple of 90°) has none. `negativeX`: a mirrored child keeps a negative scaleX (and
 * its rotation) instead of turning 180° with a negative scaleY.
 */
function toTransform(m: Matrix, negativeX = false): Transform | null {
  const [a, b, c, d, x, y] = m;
  const sx = (negativeX ? -1 : 1) * Math.hypot(a, b);
  const sy = Math.hypot(c, d);
  if (Math.abs(a * c + b * d) > EPS * Math.max(1, Math.abs(sx) * sy)) return null;
  if (sx === 0) return snapped({ x, y, rotation: Math.atan2(-c, d) * DEG, scaleX: 0, scaleY: sy });
  return snapped({ x, y, rotation: Math.atan2(b / sx, a / sx) * DEG, scaleX: sx, scaleY: (a * d - b * c) / sx });
}

/** `child` placed in the group's parent: exact sums and products when the group's scale is uniform. */
function composed(group: Transform | null, groupMatrix: Matrix, child: Transform): Transform | null {
  if (group !== null && group.scaleX === group.scaleY) {
    const o = applyToPoint(groupMatrix, { x: child.x, y: child.y });
    return {
      x: o.x,
      y: o.y,
      rotation: group.rotation + child.rotation,
      scaleX: group.scaleX * child.scaleX,
      scaleY: group.scaleY * child.scaleY,
    };
  }
  return toTransform(multiply(groupMatrix, fromTransform(child)), child.scaleX < 0);
}

/**
 * A path or line under a skewed matrix `m`: the transform takes m's rotation and axis scales
 * (m = R·D·K, K a shear along x) and the shear K goes into the points.
 */
function bakeShear(node: PathNode | LineNode, m: Matrix): SceneNode {
  const [a, b, c, d, x, y] = m;
  const sx = Math.hypot(a, b);
  let transform: Transform;
  let k: Matrix;
  if (sx === 0) {
    transform = IDENTITY_TRANSFORM;
    k = m;
  } else {
    const cos = a / sx;
    const sin = b / sx;
    const u12 = c * cos + d * sin;
    const sy = -c * sin + d * cos;
    transform = snapped({ x, y, rotation: Math.atan2(b, a) * DEG, scaleX: sx, scaleY: sy });
    k = [1, 0, u12 / sx, 1, 0, 0];
  }
  const map = (p: Point): Point => applyToPoint(k, p);
  if (node.type === "line") return { ...node, transform, points: [map(node.points[0]), map(node.points[1])] };
  return {
    ...node,
    transform,
    subpaths: node.subpaths.map((s) => ({
      ...s,
      points: s.points.map((p) => ({ ...p, ...map(p), in: p.in && map(p.in), out: p.out && map(p.out) })),
    })),
  };
}

/**
 * `node` as it must be to stay where it is once taken out of a group whose matrix is `parent`
 * (`parentT`: that group's own transform, for exact arithmetic). Null when it cannot.
 */
export function placedOutside(node: SceneNode, parent: Matrix, parentT: Transform | null): SceneNode | null {
  const t = composed(parentT, parent, node.transform);
  if (t !== null) return { ...node, transform: t };
  const m = multiply(parent, fromTransform(node.transform));
  if (node.type === "path" || node.type === "line") return bakeShear(node, m);
  if (node.type === "group") {
    // The nested group cannot carry it: it keeps an identity transform and its children take it.
    const children: SceneNode[] = [];
    for (const child of node.children) {
      const placed = placedOutside(child, m, null);
      if (placed === null) return null;
      children.push(placed);
    }
    return { ...node, transform: IDENTITY_TRANSFORM, children };
  }
  return null;
}

/** The updateNode commands that turn `before` (and its descendants) into `after`. */
function diffCommands(before: SceneNode, after: SceneNode, extra: Record<string, unknown>, out: Command[]): void {
  const patch: Record<string, unknown> = { ...extra };
  if (JSON.stringify(before.transform) !== JSON.stringify(after.transform)) patch.transform = after.transform;
  if (before.type === "line" && after.type === "line" && before.points !== after.points) patch.points = after.points;
  if (before.type === "path" && after.type === "path" && before.subpaths !== after.subpaths) patch.subpaths = after.subpaths;
  if (Object.keys(patch).length > 0) out.push({ type: "updateNode", id: before.id, patch });
  if (before.type === "group" && after.type === "group" && before.children !== after.children) {
    before.children.forEach((c, i) => diffCommands(c, after.children[i]!, {}, out));
  }
}

/** The group's children placed in its parent, or null when one of them cannot keep its place. */
function ungrouped(g: GroupNode): SceneNode[] | null {
  const m = fromTransform(g.transform);
  const out: SceneNode[] = [];
  for (const child of g.children) {
    const placed = placedOutside(child, m, g.transform);
    if (placed === null) return null;
    out.push(placed);
  }
  return out;
}

/**
 * Whether `id` is a group whose children can keep their place without it: false only when the
 * group is stretched and a rect, ellipse, text, image or reference inside is rotated against the
 * stretch (other than by a multiple of 90°), which a transform cannot express.
 */
export function canUngroup(doc: VectorDocument, id: string): boolean {
  const n = findNode(doc, id)?.node;
  return n?.type === "group" && ungrouped(n) !== null;
}

/**
 * Moves a group's children to its place in the parent and deletes it. The group's transform goes
 * into each child (rotations add, scales multiply; a stretched group's shear goes into the points
 * of paths and lines, and a nested group that cannot carry it passes it to its own children) and
 * its opacity multiplies theirs. A hidden group's children come out hidden and a locked group's come
 * out locked, as they were shown and editable before (visibility and lock apply down the tree).
 *
 * Known limitation: a group with opacity < 1 renders as a transparency group (its overlaps do not
 * show through); its children, each with the multiplied opacity, do show their overlaps.
 */
export function ungroupCommands(doc: VectorDocument, groupId: string): Command {
  const f = findNode(doc, groupId);
  if (!f) throw new CommandError("NODE_NOT_FOUND", groupId);
  const g = f.node;
  if (g.type !== "group") throw new CommandError("INVALID_VALUE", `${groupId} is not a group`);
  const placed = ungrouped(g);
  if (placed === null) {
    throw new CommandError("INVALID_VALUE", "the group is stretched and its content rotated against it (skew)");
  }
  const commands: Command[] = [];
  g.children.forEach((child, i) => {
    const extra: Record<string, unknown> = {};
    if (g.opacity !== 1) extra.opacity = child.opacity * g.opacity;
    if (!g.visible && child.visible) extra.visible = false;
    if (g.locked && !child.locked) extra.locked = true;
    diffCommands(child, placed[i]!, extra, commands);
    commands.push({ type: "moveNode", id: child.id, parentId: f.parent.id, index: f.index + i });
  });
  commands.push({ type: "deleteNode", id: groupId });
  return { type: "batch", label: "ungroup", commands };
}

/** Converts every node fill/stroke, effect color and color variable to `mode`, and sets the document's color mode. */
export function colorModeCommands(doc: VectorDocument, mode: ColorMode): Command {
  const commands: Command[] = [];
  walkNodes(doc, (node) => {
    const patch: Record<string, unknown> = {};
    const { fill, fillGradient, stroke } = node.style;
    const style: Record<string, unknown> = {};
    if (fill) {
      const next = convertColor(fill, mode);
      if (next !== fill) style.fill = next;
    }
    if (fillGradient) {
      const nextGrad = convertGradientColorMode(fillGradient, mode);
      if (JSON.stringify(nextGrad) !== JSON.stringify(fillGradient)) style.fillGradient = nextGrad;
    }
    if (stroke) {
      const next = convertColor(stroke.color, mode);
      if (next !== stroke.color) style.stroke = { ...stroke, color: next };
    }
    if (Object.keys(style).length > 0) patch.style = style;
    if (node.effects) {
      let changed = false;
      const fx = { ...node.effects };
      if (fx.outline) {
        const nextColor = convertColor(fx.outline.color, mode);
        const nextFill = fx.outline.fill ? convertColor(fx.outline.fill, mode) : null;
        if (nextColor !== fx.outline.color || nextFill !== fx.outline.fill) {
          fx.outline = { ...fx.outline, color: nextColor, fill: nextFill };
          changed = true;
        }
      }
      if (fx.dropShadow) {
        const nextColor = convertColor(fx.dropShadow.color, mode);
        if (nextColor !== fx.dropShadow.color) {
          fx.dropShadow = { ...fx.dropShadow, color: nextColor };
          changed = true;
        }
      }
      if (fx.outerGlow) {
        const nextColor = convertColor(fx.outerGlow.color, mode);
        if (nextColor !== fx.outerGlow.color) {
          fx.outerGlow = { ...fx.outerGlow, color: nextColor };
          changed = true;
        }
      }
      if (changed) patch.effects = fx;
    }
    if (Object.keys(patch).length > 0) commands.push({ type: "updateNode", id: node.id, patch });
  });
  for (const v of doc.variables) {
    if (v.type !== "color") continue;
    const next = convertColor(v.value, mode);
    if (next !== v.value) commands.push({ type: "setVariable", name: v.name, value: next });
  }
  commands.push({ type: "updateDocument", patch: { colorMode: mode } });
  return { type: "batch", label: "colorMode", commands };
}
