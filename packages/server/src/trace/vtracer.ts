import { createHash } from "node:crypto";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import * as vtracer from "@visioncortex/vtracer";
import {
  buildTracedGroup,
  parseTracedSvg,
  resolveTraceOptions,
  type BuiltTrace,
  type ColorMode,
  type ImageNode,
  type ParsedSvg,
  type ResolvedTraceOptions,
  type TraceOptions,
} from "@vector/core";
import { VectorError } from "../protocol";

type CacheEntry = {
  parsed: ParsedSvg;
  durationMs: number;
};

const MAX_CACHE = 8;
const traceCache = new Map<string, CacheEntry>();

function cacheKey(bytes: Uint8Array, opts: ResolvedTraceOptions): string {
  const hash = createHash("sha1").update(bytes).digest("hex");
  const { sourceAction: _sa, groupByColor: _g, ignoreWhite: _iw, ignoreWhiteThreshold: _iwt, ...engineOpts } = opts;
  return `${hash}:${JSON.stringify(engineOpts)}`;
}

function cachePut(key: string, entry: CacheEntry): void {
  if (traceCache.has(key)) traceCache.delete(key);
  else if (traceCache.size >= MAX_CACHE) {
    const oldest = traceCache.keys().next().value;
    if (oldest !== undefined) traceCache.delete(oldest);
  }
  traceCache.set(key, entry);
}

/** Composites RGBA onto opaque white in-place (for B&N / opaque thresholding). */
function compositeOnWhite(rgba: Uint8Array): void {
  for (let i = 0; i < rgba.length; i += 4) {
    const a = rgba[i + 3]! / 255;
    if (a >= 1) continue;
    const inv = 1 - a;
    rgba[i] = Math.round(rgba[i]! * a + 255 * inv);
    rgba[i + 1] = Math.round(rgba[i + 1]! * a + 255 * inv);
    rgba[i + 2] = Math.round(rgba[i + 2]! * a + 255 * inv);
    rgba[i + 3] = 255;
  }
}

/** Converts RGB channels to Rec.601 luminance while keeping alpha untouched. */
function toGrayscaleInPlace(rgba: Uint8Array): void {
  for (let i = 0; i < rgba.length; i += 4) {
    const y = Math.round(0.299 * rgba[i]! + 0.587 * rgba[i + 1]! + 0.114 * rgba[i + 2]!);
    rgba[i] = y;
    rgba[i + 1] = y;
    rgba[i + 2] = y;
  }
}

/** Checks whether the image has meaningful transparency and converts alpha to black/white silhouette if so. */
function tryAlphaSilhouette(rgba: Uint8Array): boolean {
  const total = rgba.length / 4;
  let transparent = 0;
  let opaque = 0;
  for (let i = 3; i < rgba.length; i += 4) {
    if (rgba[i]! < 128) transparent++;
    else opaque++;
  }
  if (transparent < Math.max(1, total * 0.005) || opaque === 0) return false;
  for (let i = 0; i < rgba.length; i += 4) {
    const v = rgba[i + 3]! >= 128 ? 0 : 255;
    rgba[i] = v;
    rgba[i + 1] = v;
    rgba[i + 2] = v;
    rgba[i + 3] = 255;
  }
  return true;
}

function buildVtracerOptions(opts: ResolvedTraceOptions, usedAlphaSilhouette: boolean): vtracer.Options {
  const common: vtracer.Options = {
    mode: opts.curveMode,
    filterSpeckle: opts.filterSpeckle,
    cornerThreshold: opts.cornerThreshold,
    lengthThreshold: opts.lengthThreshold,
    spliceThreshold: opts.spliceThreshold,
    pathPrecision: 2,
    optimize: 0,
    ...(opts.simplify > 0 ? { simplify: opts.simplify } : {}),
  };

  if (opts.mode === "bw" || opts.mode === "silhouette") {
    return {
      ...common,
      clustering: "bw",
      binaryThreshold: usedAlphaSilhouette ? 128 : opts.binaryThreshold,
      ...(opts.mode === "bw" && opts.adaptive ? { adaptive: true } : {}),
    };
  }

  if (opts.mode === "grayscale") {
    return {
      ...common,
      clustering: "color-cluster",
      hierarchical: opts.hierarchical,
      colorPrecision: opts.colorPrecision,
      layerDifference: opts.layerDifference,
      ...(opts.maxColors !== null ? { maxColors: opts.maxColors } : { maxColors: 8 }),
    };
  }

  // Full color mode
  return {
    ...common,
    clustering: opts.clustering,
    hierarchical: opts.hierarchical,
    colorPrecision: opts.colorPrecision,
    layerDifference: opts.layerDifference,
    ...(opts.clustering === "watershed" ? { watershedDetail: opts.watershedDetail } : {}),
    ...(opts.palette && opts.palette.length > 0
      ? { palette: opts.palette }
      : opts.maxColors !== null
        ? { maxColors: opts.maxColors }
        : {}),
  };
}

/**
 * Decodes raster image bytes, runs VTracer (WASM) with mode-aware preprocessing, and builds
 * a Vector `GroupNode` aligned to `image` along with stats and a 1:1 preview SVG.
 */
export async function traceImageBytes(
  bytes: Uint8Array,
  image: Pick<ImageNode, "width" | "height" | "transform" | "opacity" | "name">,
  colorMode: ColorMode,
  rawOptions?: TraceOptions,
  extra?: { baseName?: string },
): Promise<BuiltTrace> {
  const options = resolveTraceOptions(rawOptions);
  const key = cacheKey(bytes, options);
  let entry = traceCache.get(key);

  if (!entry) {
    const t0 = performance.now();
    let decoded;
    try {
      decoded = await loadImage(Buffer.from(bytes));
    } catch (e) {
      throw new VectorError("INVALID_IMAGE", `No se pudo decodificar la imagen para calcar: ${e instanceof Error ? e.message : String(e)}`);
    }

    const srcW = decoded.width;
    const srcH = decoded.height;
    if (srcW <= 0 || srcH <= 0) {
      throw new VectorError("INVALID_IMAGE", "La imagen tiene dimensiones inválidas");
    }

    const longest = Math.max(srcW, srcH);
    const scale = longest > options.maxDimension ? options.maxDimension / longest : 1;
    const w = Math.max(1, Math.round(srcW * scale));
    const h = Math.max(1, Math.round(srcH * scale));

    const canvas = createCanvas(w, h);
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(decoded, 0, 0, w, h);

    const imgData = ctx.getImageData(0, 0, w, h);
    const rgba = new Uint8Array(imgData.data.buffer, imgData.data.byteOffset, imgData.data.byteLength);

    let usedAlphaSilhouette = false;
    if (options.mode === "bw") {
      compositeOnWhite(rgba);
    } else if (options.mode === "silhouette") {
      usedAlphaSilhouette = tryAlphaSilhouette(rgba);
      if (!usedAlphaSilhouette) compositeOnWhite(rgba);
    } else if (options.mode === "grayscale") {
      toGrayscaleInPlace(rgba);
    }

    const vtOpts = buildVtracerOptions(options, usedAlphaSilhouette);
    let svg: string;
    try {
      svg = vtracer.convertPixels(rgba, w, h, vtOpts);
    } catch (e) {
      throw new VectorError("INVALID_OPERATION", `VTracer falló: ${e instanceof Error ? e.message : String(e)}`);
    }

    const parsed = parseTracedSvg(svg, { straightEps: 0.05 });
    const durationMs = Math.round(performance.now() - t0);
    entry = { parsed, durationMs };
    cachePut(key, entry);
  }

  return buildTracedGroup(entry.parsed, image, colorMode, options, {
    ...(extra?.baseName !== undefined ? { baseName: extra.baseName } : {}),
    durationMs: entry.durationMs,
  });
}
