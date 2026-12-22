import { useEffect, useMemo, useRef } from "react";
import { nodeBounds, toCssColor, type Layer, type SceneNode, type VectorDocument } from "@vector/core";

/** Most objects a thumbnail draws: a layer with thousands of them must not slow the panel down. */
export const MAX_THUMB_BOXES = 200;

const GREY = "#8a8d96";

export type ThumbBox = { x: number; y: number; width: number; height: number; color: string };

/**
 * What a layer's or a group's thumbnail shows: the page bounds of each visible object inside it
 * (groups are walked into), in the color of its fill, else of its stroke, else grey. A schematic of
 * the artwork, not a render: it needs no fonts or images and costs next to nothing.
 */
export function thumbBoxes(doc: VectorDocument, item: Layer | SceneNode): ThumbBox[] {
  const out: ThumbBox[] = [];
  const visit = (nodes: readonly SceneNode[]) => {
    for (const n of nodes) {
      if (out.length >= MAX_THUMB_BOXES) return;
      if (!n.visible) continue;
      if (n.type === "group") {
        visit(n.children);
        continue;
      }
      const b = nodeBounds(doc, n.id, () => ({ x: 0, y: 0, width: 0, height: 0 }));
      if (!b) continue;
      const paint = n.style.fillGradient?.stops[0]?.color ?? n.style.fill ?? n.style.stroke?.color ?? null;
      out.push({ x: b.x, y: b.y, width: b.width, height: b.height, color: paint ? toCssColor(paint) : GREY });
    }
  };
  if (!("type" in item)) visit(item.children);
  else if (item.type === "group") visit(item.children);
  else visit([item]);
  return out;
}

const SIZE = 22;

/** A small preview of a layer or object next to its name (see `thumbBoxes`). */
export function LayerThumb({ doc, item }: { doc: VectorDocument; item: Layer | SceneNode }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const boxes = useMemo(() => thumbBoxes(doc, item), [doc, item]);
  const { width: pageW, height: pageH } = doc.page;

  useEffect(() => {
    const g = ref.current?.getContext("2d");
    if (!g) return;
    g.clearRect(0, 0, SIZE, SIZE);
    const k = Math.min(SIZE / pageW, SIZE / pageH);
    const ox = (SIZE - pageW * k) / 2;
    const oy = (SIZE - pageH * k) / 2;
    g.fillStyle = "#ffffff";
    g.globalAlpha = 0.1;
    g.fillRect(ox, oy, pageW * k, pageH * k);
    g.globalAlpha = 1;
    for (const b of boxes) {
      g.fillStyle = b.color;
      // At least one pixel, so a hairline or a tiny object still shows.
      g.fillRect(ox + b.x * k, oy + b.y * k, Math.max(1, b.width * k), Math.max(1, b.height * k));
    }
  }, [boxes, pageW, pageH]);

  return <canvas ref={ref} className="thumb" width={SIZE} height={SIZE} aria-hidden="true" />;
}
