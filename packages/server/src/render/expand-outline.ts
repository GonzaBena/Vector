import { createCanvas, loadImage } from "@napi-rs/canvas";
import * as vtracer from "@visioncortex/vtracer";
import {
  computeSquaredDistanceField,
  convertColor,
  createPath,
  findNode,
  FontLibrary,
  isNearWhite,
  isOutlineActive,
  newId,
  parseTracedSvg,
  renderToContext,
  resolveDocument,
  summarizeDocument,
  walkVisibleNodes,
  type Box,
  type OutlineEffect,
  type PathNode,
  type PathSubpath,
  type RenderLayer,
  type SceneNode,
  type SummaryNode,
  type VctFile,
  type VectorDocument,
} from "@vector/core";
import { VectorError } from "../protocol";

const round4 = (n: number): number => {
  const r = Math.round(n * 1e4) / 1e4;
  return r === 0 ? 0 : r;
};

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

function subpathMinOrigin(subpaths: readonly PathSubpath[]): { minX: number; minY: number } {
  let minX = Infinity;
  let minY = Infinity;
  const check = (x: number, y: number) => {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
  };
  for (const sp of subpaths) {
    for (const pt of sp.points) {
      check(pt.x, pt.y);
      if (pt.in) check(pt.in.x, pt.in.y);
      if (pt.out) check(pt.out.x, pt.out.y);
    }
  }
  return minX === Infinity ? { minX: 0, minY: 0 } : { minX, minY };
}

/**
 * Traces the exact Euclidean distance contour of `nodeId` (using its alpha silhouette for images
 * or rendered geometry for shapes/text/groups) into a smooth, editable cubic-Bezier `PathNode`
 * aligned in the node's parent coordinate space.
 *
 * When `outline.width > 0`, the path runs along `distance + width / 2` with a centered stroke of
 * `outline.width` (so the inner edge sits at `distance` and the outer edge at `distance + width`,
 * and `outline.fill` seamlessly fills the interior gap behind the object).
 */
export async function buildExpandedOutlinePath(
  file: VctFile,
  nodeId: string,
  outline: OutlineEffect,
): Promise<PathNode> {
  if (!isOutlineActive({ ...outline, enabled: true })) {
    throw new VectorError("INVALID_OPERATION", "El borde no tiene grosor ni relleno visible para expandir");
  }

  const fonts = new FontLibrary();
  for (const asset of Object.values(file.document.assets)) {
    const bytes = file.assets.get(asset.id);
    if (asset.kind === "font" && bytes) fonts.add(asset.id, bytes);
  }

  const { doc: resolved } = resolveDocument(file.document, fonts);
  const found = findNode(resolved, nodeId);
  if (!found) throw new VectorError("NODE_NOT_FOUND", nodeId);
  const node = found.node;
  if (node.type === "reference") {
    throw new VectorError("INVALID_OPERATION", "No se puede expandir contorno en una capa de referencia");
  }

  // Strip the node's own effects and render opaque so we get the clean base silhouette in parent space.
  const baseNode: SceneNode = { ...node, opacity: 1, visible: true };
  delete baseNode.effects;

  const singleDoc: VectorDocument = {
    ...resolved,
    layers: [{ id: "__expand_outline", name: "", visible: true, locked: false, children: [baseNode] }],
  };
  const sum = findSummary(summarizeDocument(singleDoc, fonts).layers, node.id);
  if (!sum?.bounds || sum.bounds.width <= 0 || sum.bounds.height <= 0) {
    throw new VectorError("INVALID_OPERATION", "El objeto no tiene geometría visible para expandir");
  }

  const margin = maxHalfStroke(node) + outline.distance + outline.width + 2;
  const bounds: Box = {
    x: sum.bounds.x - margin,
    y: sum.bounds.y - margin,
    width: sum.bounds.width + margin * 2,
    height: sum.bounds.height + margin * 2,
  };

  // High-precision rasterization: up to 12 px/mm, capped at 1600 px on the longest side.
  const maxDim = 1600;
  const longestMm = Math.max(bounds.width, bounds.height, 1);
  const scale = Math.min(12, Math.max(2, maxDim / longestMm));
  const pxW = Math.max(4, Math.ceil(bounds.width * scale));
  const pxH = Math.max(4, Math.ceil(bounds.height * scale));

  // Decode referenced images in this subtree.
  const usedAssets = new Set<string>();
  walkVisibleNodes(
    singleDoc,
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

  const canvas = createCanvas(pxW, pxH);
  const ctx = canvas.getContext("2d");
  ctx.transform(scale, 0, 0, scale, -bounds.x * scale, -bounds.y * scale);
  renderToContext(ctx, singleDoc, {
    fonts,
    images,
    includeReferences: false,
    background: null,
    maxEffectPx: maxDim,
    layer: () => makeNapiLayer(pxW, pxH),
    scratchLayer: (w, h) => makeNapiLayer(w, h),
  });

  const imgData = ctx.getImageData(0, 0, pxW, pxH);
  const distSq = computeSquaredDistanceField(imgData.data, pxW, pxH, { stride: 4, offset: 3, threshold: 128 });

  const hasBorder = outline.width > 0 && outline.color.a > 0;
  const hasFill = outline.fill !== null && outline.fill.a > 0;
  const targetRadiusMm = hasBorder ? outline.distance + outline.width / 2 : outline.distance;
  const targetRadiusPx = Math.max(0, targetRadiusMm * scale);
  const rSq = targetRadiusPx * targetRadiusPx;

  const maskRgba = new Uint8Array(pxW * pxH * 4);
  let fgCount = 0;
  for (let i = 0; i < pxW * pxH; i++) {
    const inside = distSq[i]! <= rSq;
    if (inside) fgCount++;
    const v = inside ? 0 : 255;
    const p = i * 4;
    maskRgba[p] = v;
    maskRgba[p + 1] = v;
    maskRgba[p + 2] = v;
    maskRgba[p + 3] = 255;
  }
  if (fgCount === 0) {
    throw new VectorError("INVALID_OPERATION", "No se detectó ninguna silueta opaca para generar el contorno");
  }

  let svg: string;
  try {
    svg = vtracer.convertPixels(maskRgba, pxW, pxH, {
      clustering: "bw",
      binaryThreshold: 128,
      mode: "spline",
      filterSpeckle: 8,
      cornerThreshold: 60,
      lengthThreshold: 3,
      spliceThreshold: 45,
      simplify: 0.6,
      pathPrecision: 2,
      optimize: 0,
    });
  } catch (e) {
    throw new VectorError("INVALID_OPERATION", `No se pudo vectorizar el contorno: ${e instanceof Error ? e.message : String(e)}`);
  }

  const parsed = parseTracedSvg(svg, { straightEps: 0.05 });
  const invScale = 1 / scale;
  const mmSubpaths: PathSubpath[] = [];
  for (const item of parsed.paths) {
    if (isNearWhite(item.fill, 250)) continue;
    for (const sp of item.subpaths) {
      if (sp.points.length < 2) continue;
      mmSubpaths.push({
        closed: sp.closed,
        points: sp.points.map((pt) => ({
          x: round4(pt.x * invScale),
          y: round4(pt.y * invScale),
          in: pt.in ? { x: round4(pt.in.x * invScale), y: round4(pt.in.y * invScale) } : null,
          out: pt.out ? { x: round4(pt.out.x * invScale), y: round4(pt.out.y * invScale) } : null,
          kind: pt.kind,
        })),
      });
    }
  }
  if (mmSubpaths.length === 0) {
    throw new VectorError("INVALID_OPERATION", "No se pudo extraer un trazado cerrado del contorno");
  }

  // Re-origin subpaths to (0, 0) so the resulting PathNode has clean local coordinates and X/Y.
  const { minX, minY } = subpathMinOrigin(mmSubpaths);
  const localSubpaths: PathSubpath[] = mmSubpaths.map((sp) => ({
    closed: sp.closed,
    points: sp.points.map((pt) => ({
      x: round4(pt.x - minX),
      y: round4(pt.y - minY),
      in: pt.in ? { x: round4(pt.in.x - minX), y: round4(pt.in.y - minY) } : null,
      out: pt.out ? { x: round4(pt.out.x - minX), y: round4(pt.out.y - minY) } : null,
      kind: pt.kind,
    })),
  }));

  const mode = file.document.colorMode;
  const baseLabel = (node.name ?? "Objeto").replace(/\.(png|jpe?g)$/i, "");
  return createPath(
    {
      id: newId(),
      name: `Contorno de ${baseLabel}`,
      subpaths: localSubpaths,
      transform: {
        x: round4(bounds.x + minX),
        y: round4(bounds.y + minY),
        rotation: 0,
        scaleX: 1,
        scaleY: 1,
      },
      opacity: node.opacity,
      style: {
        fill: hasFill ? convertColor(outline.fill!, mode) : null,
        stroke: hasBorder
          ? {
              color: convertColor(outline.color, mode),
              width: round4(outline.width),
              cap: "round",
              join: "round",
              dash: [],
            }
          : null,
      },
    },
    mode,
  );
}
