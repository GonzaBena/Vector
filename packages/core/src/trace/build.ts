import { convertColor, toCssColor, type ColorMode, type RgbColor } from "../color";
import { nodeToSubpaths } from "../geometry/shapes";
import { toSvgPathData } from "../geometry/svgpath";
import type { ParsedSvg, PathSubpath } from "../geometry/svgparse";
import { createGroup, createPath } from "../model/factory";
import { newId } from "../model/id";
import type { GroupNode, ImageNode, PathNode, Point, SceneNode } from "../model/types";
import type { ResolvedTraceOptions, TraceStats } from "./types";

const round4 = (n: number): number => {
  const r = Math.round(n * 1e4) / 1e4;
  return r === 0 ? 0 : r;
};

const hex2 = (n: number): string => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");

export function rgbToHex(c: RgbColor): string {
  return `#${hex2(c.r)}${hex2(c.g)}${hex2(c.b)}`;
}

/** True when all RGB channels are at or above `threshold` (near-white background). */
export function isNearWhite(c: RgbColor, threshold: number): boolean {
  return c.r >= threshold && c.g >= threshold && c.b >= threshold;
}

function scalePoint(p: Point, sx: number, sy: number): Point {
  return { x: round4(p.x * sx), y: round4(p.y * sy) };
}

function scaleSubpaths(subpaths: PathSubpath[], sx: number, sy: number): PathSubpath[] {
  return subpaths.map((sp) => ({
    closed: sp.closed,
    points: sp.points.map((pt) => ({
      x: round4(pt.x * sx),
      y: round4(pt.y * sy),
      in: pt.in ? scalePoint(pt.in, sx, sy) : null,
      out: pt.out ? scalePoint(pt.out, sx, sy) : null,
      kind: pt.kind,
    })),
  }));
}

export type BuildTraceOptions = {
  baseName?: string;
  durationMs?: number;
  nextId?: (prefix: string) => string;
};

export type BuiltTrace = {
  group: GroupNode;
  stats: TraceStats;
  /** Preview SVG rendered directly from `group` (exact 1:1 match with committed paths). */
  previewSvg: string;
};

function renderPreviewSvgFromNodes(children: SceneNode[], width: number, height: number): string {
  const parts: string[] = [];
  const walk = (nodes: SceneNode[]) => {
    for (const n of nodes) {
      if (n.type === "group") {
        walk(n.children);
      } else if (n.type === "path") {
        const d = toSvgPathData(nodeToSubpaths(n));
        if (!d) continue;
        const fill = n.style.fill ? toCssColor(n.style.fill) : "none";
        const op = n.opacity < 1 ? ` opacity="${round4(n.opacity)}"` : "";
        parts.push(`<path d="${d}" fill="${fill}"${op}/>`);
      }
    }
  };
  walk(children);
  const w = round4(width);
  const h = round4(height);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">${parts.join("")}</svg>`;
}

/**
 * Converts parsed VTracer SVG paths into a Vector `GroupNode` aligned with `image`,
 * scaling from traced pixel coordinates into the image node's local mm space.
 */
export function buildTracedGroup(
  parsed: ParsedSvg,
  image: Pick<ImageNode, "width" | "height" | "transform" | "opacity" | "name">,
  colorMode: ColorMode,
  options: ResolvedTraceOptions,
  extra?: BuildTraceOptions,
): BuiltTrace {
  const genId = extra?.nextId ?? newId;
  const srcW = parsed.width > 0 ? parsed.width : 1;
  const srcH = parsed.height > 0 ? parsed.height : 1;
  const sx = image.width / srcW;
  const sy = image.height / srcH;

  const keptPaths: { node: PathNode; hex: string }[] = [];
  let subpathCount = 0;
  let pointCount = 0;
  const colorCounts = new Map<string, number>();

  let idx = 1;
  for (const item of parsed.paths) {
    if (options.ignoreWhite && isNearWhite(item.fill, options.ignoreWhiteThreshold)) {
      continue;
    }
    const scaled = scaleSubpaths(item.subpaths, sx, sy);
    if (scaled.length === 0) continue;

    const hex = rgbToHex(item.fill);
    const fill = convertColor(item.fill, colorMode);
    const pathNode = createPath(
      {
        id: genId("p"),
        name: `Trazado ${idx++}`,
        subpaths: scaled,
        opacity: round4(Math.max(0, Math.min(1, item.opacity))),
        style: { fill, stroke: null },
      },
      colorMode,
    );

    for (const sp of scaled) {
      subpathCount++;
      pointCount += sp.points.length;
    }
    colorCounts.set(hex, (colorCounts.get(hex) ?? 0) + 1);
    keptPaths.push({ node: pathNode, hex });
  }

  let children: SceneNode[];
  if (options.groupByColor && keptPaths.length > 0) {
    const byColor = new Map<string, PathNode[]>();
    const order: string[] = [];
    for (const entry of keptPaths) {
      let bucket = byColor.get(entry.hex);
      if (!bucket) {
        bucket = [];
        byColor.set(entry.hex, bucket);
        order.push(entry.hex);
      }
      bucket.push(entry.node);
    }
    children = order.map((hex) =>
      createGroup(byColor.get(hex)!, {
        id: genId("g"),
        name: `Color ${hex.toUpperCase()}`,
      }),
    );
  } else {
    children = keptPaths.map((e) => e.node);
  }

  const label = (extra?.baseName ?? image.name ?? "Imagen").trim() || "Imagen";
  const group = createGroup(children, {
    id: genId("g"),
    name: `${label} (calco)`,
    transform: { ...image.transform },
    opacity: image.opacity,
  });

  // Sort unique colors by descending path count so the dominant palette shows first.
  const colors = [...colorCounts.entries()].sort((a, b) => b[1] - a[1]).map(([hex]) => hex);

  const stats: TraceStats = {
    pathCount: keptPaths.length,
    subpathCount,
    pointCount,
    colors,
    traceWidth: parsed.width,
    traceHeight: parsed.height,
    durationMs: extra?.durationMs ?? 0,
  };

  const previewSvg = renderPreviewSvgFromNodes(children, image.width, image.height);
  return { group, stats, previewSvg };
}
