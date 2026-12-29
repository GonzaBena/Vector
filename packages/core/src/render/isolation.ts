import type { BlendMode, SceneNode, Style } from "../model/types";
import { hasActiveEffects } from "./effects";

/** True when `blendMode` is set to something other than `"normal"`. */
export const isBlended = (bm: BlendMode | undefined): bm is Exclude<BlendMode, "normal"> =>
  bm !== undefined && bm !== "normal";

/** A fill and a stroke that both show: they overlap along the inner half of the stroke. */
const hasVisibleFill = (style: Style): boolean =>
  (!!style.fillGradient && style.fillGradient.stops.some((s) => s.color.a > 0)) ||
  (!!style.fill && style.fill.a > 0);

const paintsTwice = (style: Style): boolean =>
  hasVisibleFill(style) && !!style.stroke && style.stroke.width > 0 && style.stroke.color.a > 0;

const drawn = (node: SceneNode, includeReferences: boolean): boolean =>
  node.visible && (node.type !== "reference" || includeReferences);

/**
 * Whether drawing the node puts more than one paint on the same pixels, so that an opacity applied
 * to each paint differs from the same opacity applied to the node as a whole. Images and
 * references are one paint; a group is several when more than one child is drawn (the clip mask
 * is not), or when its only drawn child is.
 */
function overlapsItself(node: SceneNode, includeReferences: boolean): boolean {
  if (hasActiveEffects(node)) return true;
  if (node.type === "group") {
    const kids = (node.clip ? node.children.slice(1) : node.children).filter((k) => drawn(k, includeReferences));
    return kids.length > 1 || (kids.length === 1 && overlapsItself(kids[0]!, includeReferences));
  }
  if (node.type === "image" || node.type === "reference") return false;
  return paintsTwice(node.style);
}

/**
 * True when the node's opacity or blend mode must be applied to it rendered as one piece (a
 * transparency group). Otherwise multiplying opacity into each paint's alpha is exact, and cheaper.
 */
export const needsIsolation = (node: SceneNode, includeReferences: boolean): boolean => {
  if (isBlended(node.blendMode) && (node.type === "group" || overlapsItself(node, includeReferences))) {
    return true;
  }
  return node.opacity < 1 && overlapsItself(node, includeReferences);
};
