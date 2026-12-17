import { createCanvas, loadImage } from "@napi-rs/canvas";
import {
  FontLibrary,
  hasActiveEffects,
  isOutlineActive,
  maxEffectMarginMm,
  renderToContext,
  resolveDocument,
  summarizeDocument,
  walkVisibleNodes,
  type Box,
  type EffectRaster,
  type RenderLayer,
  type SceneNode,
  type SummaryNode,
  type VctFile,
  type VectorDocument,
} from "@vector/core";

const MM_PER_INCH = 25.4;

function makeNapiLayer(width: number, height: number): RenderLayer {
  const surface = createCanvas(width, height);
  const g = surface.getContext("2d");
  const clear = () => {
    g.save();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, width, height);
    g.restore();
  };
  return { ctx: g, image: surface, width, height, clear };
}

function maxHalfStroke(node: SceneNode): number {
  let max = node.style.stroke && node.style.stroke.width > 0 ? node.style.stroke.width / 2 : 0;
  if (node.type === "group") {
    for (const c of node.children) max = Math.max(max, maxHalfStroke(c));
  }
  return max;
}

function findSummary(nodes: SummaryNode[], id: string): SummaryNode | undefined {
  for (const n of nodes) {
    if (n.id === id) return n;
    const hit = n.children && findSummary(n.children, id);
    if (hit) return hit;
  }
  return undefined;
}

function collectEffectedNodes(
  nodes: readonly SceneNode[],
  match: (n: SceneNode) => boolean,
  out: SceneNode[],
): void {
  for (const n of nodes) {
    if (!n.visible) continue;
    if (match(n)) {
      out.push(n);
      continue; // Don't double-rasterize children inside a rasterized group.
    }
    if (n.type === "group") {
      collectEffectedNodes(n.clip ? n.children.slice(1) : n.children, match, out);
    }
  }
}

/**
 * Pre-rasterizes visible nodes that carry active live effects into transparent PNGs
 * (in each node's parent coordinate space) for exporters such as PDF (where CSS filters
 * and drop shadows do not exist natively) and SVG (for exact Euclidean contour borders).
 */
export async function buildEffectRasters(
  file: VctFile,
  opts: { dpi?: number; maxPx?: number; includeReferences?: boolean; mode?: "all" | "outline-only" } = {},
): Promise<Map<string, EffectRaster> | undefined> {
  const dpi = opts.dpi ?? 300;
  const maxPx = opts.maxPx ?? 4096;
  const includeReferences = opts.includeReferences ?? false;
  const mode = opts.mode ?? "all";

  const fonts = new FontLibrary();
  for (const asset of Object.values(file.document.assets)) {
    const bytes = file.assets.get(asset.id);
    if (asset.kind === "font" && bytes) fonts.add(asset.id, bytes);
  }

  const { doc: resolved } = resolveDocument(file.document, fonts);
  const targets: SceneNode[] = [];
  const matcher =
    mode === "outline-only"
      ? (n: SceneNode) => isOutlineActive(n.effects?.outline)
      : (n: SceneNode) => hasActiveEffects(n);

  for (const layer of resolved.layers) {
    if (!layer.visible) continue;
    collectEffectedNodes(layer.children, matcher, targets);
  }
  if (targets.length === 0) return undefined;

  // Decode all image assets referenced by any targeted subtree once.
  const usedAssets = new Set<string>();
  const synthAll: VectorDocument = {
    ...resolved,
    layers: [{ id: "__fx_all", name: "", visible: true, locked: false, children: targets }],
  };
  walkVisibleNodes(
    synthAll,
    (n) => {
      if (n.type === "image") usedAssets.add(n.asset);
    },
    { skipClipMasks: true },
  );
  const images = new Map<string, unknown>();
  for (const id of usedAssets) {
    const bytes = file.assets.get(id);
    if (bytes) images.set(id, await loadImage(Buffer.from(bytes)));
  }

  const out = new Map<string, EffectRaster>();
  for (const node of targets) {
    // Render at opacity 1 because the PDF/SVG exporter applies node.opacity (and ancestor opacities) on draw.
    const opaqueNode: SceneNode = { ...node, opacity: 1 };
    const singleDoc: VectorDocument = {
      ...resolved,
      layers: [{ id: "__fx_single", name: "", visible: true, locked: false, children: [opaqueNode] }],
    };
    const sum = findSummary(summarizeDocument(singleDoc, fonts).layers, node.id);
    if (!sum?.bounds || sum.bounds.width <= 0 || sum.bounds.height <= 0) continue;

    const margin = maxHalfStroke(node) + maxEffectMarginMm(node) + 0.5;
    const bounds: Box = {
      x: sum.bounds.x - margin,
      y: sum.bounds.y - margin,
      width: sum.bounds.width + margin * 2,
      height: sum.bounds.height + margin * 2,
    };

    let effDpi = dpi;
    const largest = (Math.max(bounds.width, bounds.height) * effDpi) / MM_PER_INCH;
    if (largest > maxPx) effDpi = (effDpi * maxPx) / largest;
    const scale = effDpi / MM_PER_INCH;
    const pxW = Math.max(1, Math.round(bounds.width * scale));
    const pxH = Math.max(1, Math.round(bounds.height * scale));

    const canvas = createCanvas(pxW, pxH);
    const ctx = canvas.getContext("2d");
    ctx.transform(scale, 0, 0, scale, -bounds.x * scale, -bounds.y * scale);
    renderToContext(ctx, singleDoc, {
      fonts,
      images,
      includeReferences,
      background: null,
      maxEffectPx: maxPx,
      layer: () => makeNapiLayer(pxW, pxH),
      scratchLayer: (w, h) => makeNapiLayer(w, h),
    });

    const png = new Uint8Array(await canvas.encode("png"));
    out.set(node.id, { png, bounds });
  }

  return out.size > 0 ? out : undefined;
}
