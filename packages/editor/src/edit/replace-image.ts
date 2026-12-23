import { applyToPoint, findNode, fromTransform, type ImageNode, type SceneNode, type VectorDocument } from "@vector/core";

/** Whether `image` sits in a clipping group and is not its mask (the first child). */
export function maskedByGroup(doc: VectorDocument, image: ImageNode): boolean {
  const parent = findNode(doc, image.id)?.parent;
  return parent !== undefined && "type" in parent && parent.type === "group" && parent.clip && parent.children[0]?.id !== image.id;
}

/**
 * Patch that swaps `node`'s image asset to `assetId`. Unbinds `asset` if it was bound to a
 * variable, and (when not auto-fitted by a clipping mask) adjusts `width`/`height` to preserve the
 * new image's aspect ratio centered inside the old image's frame.
 */
export function replaceImagePatch(node: SceneNode, doc: VectorDocument, assetId: string): Record<string, unknown> | null {
  if (node.type !== "image") return null;
  const bindings = node.bindings.filter((b) => b.property !== "asset");
  const patch: Record<string, unknown> = { asset: assetId };
  if (bindings.length !== node.bindings.length) patch.bindings = bindings;

  if (maskedByGroup(doc, node) && node.fit !== "keep") return patch;

  const asset = doc.assets[assetId];
  const aw = asset?.width;
  const ah = asset?.height;
  if (aw && ah && node.width > 0 && node.height > 0) {
    const s = Math.min(node.width / aw, node.height / ah);
    const width = aw * s;
    const height = ah * s;
    const origin = applyToPoint(fromTransform(node.transform), {
      x: (node.width - width) / 2,
      y: (node.height - height) / 2,
    });
    patch.width = width;
    patch.height = height;
    patch.transform = { x: origin.x, y: origin.y };
  }
  return patch;
}
