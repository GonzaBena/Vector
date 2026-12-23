import { defaultStyle, type Color, type SceneNode, type Stroke } from "@vector/core";
import type { ColorUpdate } from "../ui/ColorField";
import type { PatchFor } from "./node-edits";

export const FILLED = new Set<SceneNode["type"]>(["rect", "ellipse", "path", "text"]);
export const STROKED = new Set<SceneNode["type"]>(["rect", "ellipse", "line", "path", "text"]);

const sameColor = (a: Color | null, b: Color | null) => JSON.stringify(a) === JSON.stringify(b);

/** A solid fill (it replaces a gradient). */
export function fillPatch(update: ColorUpdate): PatchFor {
  return (node) => {
    if (!FILLED.has(node.type)) return null;
    const next = update(node.style.fill);
    if (sameColor(next, node.style.fill) && !node.style.fillGradient) return null;
    return { style: node.style.fillGradient ? { fill: next, fillGradient: null } : { fill: next } };
  };
}

/** A stroke edit: objects without a stroke get the default one first (unless `change` removes it). */
export function strokePatch(change: (s: Stroke) => Stroke | null): PatchFor {
  return (node, doc) => {
    if (!STROKED.has(node.type)) return null;
    const cur = node.style.stroke;
    const next = change(cur ?? defaultStyle("line", doc.colorMode).stroke!);
    if (next === null) return cur === null ? null : { style: { stroke: null } };
    return JSON.stringify(next) === JSON.stringify(cur) ? null : { style: { stroke: next } };
  };
}

/** The stroke's color; null takes the stroke out. */
export function colorStroke(update: ColorUpdate): PatchFor {
  return (node, doc) => {
    const had = node.style.stroke?.color ?? null;
    const color = update(had);
    if (color === null) return strokePatch(() => null)(node, doc);
    return strokePatch((s) => ({ ...s, color }))(node, doc);
  };
}
