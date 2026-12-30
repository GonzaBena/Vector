// Internal helpers shared by edit/transform.ts and edit/structure.ts (not exported from index).
import { nodeWorldMatrix } from "../geometry/bounds";
import { IDENTITY, invert, type Matrix } from "../geometry/matrix";
import { findNode, type Found } from "../model/tree";
import type { Binding, Extrude, Point, SceneNode, VectorDocument } from "../model/types";

/** World matrix of the node's parent (IDENTITY for layer children). */
export function parentMatrix(doc: VectorDocument, f: Found): Matrix {
  return "transform" in f.parent ? nodeWorldMatrix(doc, f.parent.id) : IDENTITY;
}

export function safeInvert(m: Matrix): Matrix | null {
  const det = m[0] * m[3] - m[1] * m[2];
  return det === 0 ? null : invert(m);
}

/** A page-space displacement expressed in the frame `m` maps from; null if `m` is singular. */
export function pageDeltaIn(m: Matrix, dx: number, dy: number): Point | null {
  const inv = safeInvert(m);
  return inv && { x: inv[0] * dx + inv[2] * dy, y: inv[1] * dx + inv[3] * dy };
}

/** Existing ids, deduplicated, without those that have a selected ancestor (acting on both would double up). */
export function topmost(doc: VectorDocument, ids: readonly string[]): Found[] {
  const set = new Set(ids);
  const out: Found[] = [];
  for (const id of set) {
    const f = findNode(doc, id);
    if (!f) continue;
    let up = findNode(doc, f.parent.id);
    while (up && !set.has(up.node.id)) up = findNode(doc, up.parent.id);
    if (!up) out.push(f);
  }
  return out;
}

/** The volume of `node` and its variable links, for a shape that takes its place (a boolean's result, a distortion). */
export function volumeOf(node: SceneNode): { extrude?: Extrude; bindings: Binding[] } {
  return {
    ...("extrude" in node && node.extrude ? { extrude: { ...node.extrude } } : {}),
    bindings: node.bindings.filter((b) => b.property === "extrude.height" || b.property === "extrude.base").map((b) => ({ ...b })),
  };
}
