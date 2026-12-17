import { computeSignedDistanceField } from "../render/effects";

export type RgbSample = { r: number; g: number; b: number };

export type ColorBgRemoveOptions = {
  /** Target background color to remove (defaults to auto-detected corner color). */
  targetColor?: RgbSample;
  /** "contiguous": BFS flood-fill from image borders (and optional seeds); "global": all matching pixels. */
  mode: "contiguous" | "global";
  /** Color distance tolerance in [0, 100]. */
  tolerance: number;
  /** Optional extra seed points (pixel coords) for contiguous mode. */
  seeds?: readonly { x: number; y: number }[];
};

export type RefineAlphaOptions = {
  /** Edge feathering radius in px (0..10). */
  feather: number;
  /** Expand (+) or contract/erode (-) mask edge in px (-5..5). Negative values trim white/colored halos. */
  choke: number;
  /** Attempt to remove background color bleed on semi-transparent edge pixels. */
  decontaminate: boolean;
  /** Background color used for edge color decontamination (defaults to corner average). */
  bgColor?: RgbSample;
};

export type PixelBounds = { x: number; y: number; width: number; height: number };

/** Perceptual weighted RGB distance normalized to [0, 100]. */
function colorDistancePct(r1: number, g1: number, b1: number, r2: number, g2: number, b2: number): number {
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  const rMean = (r1 + r2) * 0.5;
  const wr = 2 + rMean / 256;
  const wg = 4;
  const wb = 2 + (255 - rMean) / 256;
  // Max possible weighted squared distance is 9 * 255^2 ≈ 585225 (sqrt ≈ 765)
  const dist = Math.sqrt(wr * dr * dr + wg * dg * dg + wb * db * db);
  return (dist / 765) * 100;
}

/**
 * Samples the image corners and border perimeter to estimate the dominant background color.
 * Ignores mostly-transparent pixels; falls back to white when all border pixels are transparent.
 */
export function detectBackgroundColor(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
): RgbSample {
  if (width <= 0 || height <= 0) return { r: 255, g: 255, b: 255 };
  const samples: RgbSample[] = [];
  const stepX = Math.max(1, Math.floor(width / 24));
  const stepY = Math.max(1, Math.floor(height / 24));

  const push = (x: number, y: number) => {
    const idx = (y * width + x) * 4;
    if (rgba[idx + 3]! < 128) return;
    samples.push({ r: rgba[idx]!, g: rgba[idx + 1]!, b: rgba[idx + 2]! });
  };

  // Weight corners higher by sampling a small 3x3 neighborhood at each corner
  const corners = [
    [0, 0],
    [width - 1, 0],
    [0, height - 1],
    [width - 1, height - 1],
  ] as const;
  for (const [cx, cy] of corners) {
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const x = Math.max(0, Math.min(width - 1, cx + dx));
        const y = Math.max(0, Math.min(height - 1, cy + dy));
        push(x, y);
      }
    }
  }
  for (let x = 0; x < width; x += stepX) {
    push(x, 0);
    push(x, height - 1);
  }
  for (let y = 0; y < height; y += stepY) {
    push(0, y);
    push(width - 1, y);
  }

  if (samples.length === 0) return { r: 255, g: 255, b: 255 };

  // Cluster by quantized 16-level bucket to pick the modal color (robust against foreground touching one edge).
  const buckets = new Map<number, { count: number; r: number; g: number; b: number }>();
  for (const s of samples) {
    const key = ((s.r >> 4) << 8) | ((s.g >> 4) << 4) | (s.b >> 4);
    const b = buckets.get(key);
    if (b) {
      b.count++;
      b.r += s.r;
      b.g += s.g;
      b.b += s.b;
    } else {
      buckets.set(key, { count: 1, r: s.r, g: s.g, b: s.b });
    }
  }
  let best = { count: -1, r: 255, g: 255, b: 255 };
  for (const b of buckets.values()) {
    if (b.count > best.count) best = b;
  }
  return {
    r: Math.round(best.r / best.count),
    g: Math.round(best.g / best.count),
    b: Math.round(best.b / best.count),
  };
}

/**
 * Computes a foreground alpha mask (Uint8ClampedArray of length `width * height`, 0 = removed bg, 255 = kept fg)
 * by matching pixels against `targetColor` within `tolerance`.
 */
export function removeBackgroundByColor(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  opts: ColorBgRemoveOptions,
): Uint8ClampedArray {
  const size = width * height;
  const alpha = new Uint8ClampedArray(size);
  if (size === 0) return alpha;

  const target = opts.targetColor ?? detectBackgroundColor(rgba, width, height);
  const tol = Math.max(0, Math.min(100, opts.tolerance));
  // Soft transition band around the tolerance cutoff for cleaner anti-aliased edges.
  const softBand = Math.max(2, tol * 0.25);
  const outerTol = tol + softBand;

  if (opts.mode === "global") {
    for (let i = 0; i < size; i++) {
      const p = i * 4;
      const srcA = rgba[p + 3]!;
      if (srcA === 0) {
        alpha[i] = 0;
        continue;
      }
      const d = colorDistancePct(rgba[p]!, rgba[p + 1]!, rgba[p + 2]!, target.r, target.g, target.b);
      if (d <= tol) {
        alpha[i] = 0;
      } else if (d < outerTol) {
        const keep = (d - tol) / softBand;
        alpha[i] = Math.round(srcA * keep);
      } else {
        alpha[i] = srcA;
      }
    }
    return alpha;
  }

  // Contiguous mode: start with original alpha, BFS flood-fill from borders + optional seeds.
  for (let i = 0; i < size; i++) alpha[i] = rgba[i * 4 + 3]!;

  const visited = new Uint8Array(size);
  const queue = new Int32Array(size);
  let head = 0;
  let tail = 0;

  const trySeed = (x: number, y: number) => {
    if (x < 0 || x >= width || y < 0 || y >= height) return;
    const idx = y * width + x;
    if (visited[idx]) return;
    const p = idx * 4;
    const srcA = rgba[p + 3]!;
    if (srcA === 0 || colorDistancePct(rgba[p]!, rgba[p + 1]!, rgba[p + 2]!, target.r, target.g, target.b) <= tol) {
      visited[idx] = 1;
      queue[tail++] = idx;
    }
  };

  if (opts.seeds && opts.seeds.length > 0) {
    for (const s of opts.seeds) trySeed(Math.round(s.x), Math.round(s.y));
  } else {
    for (let x = 0; x < width; x++) {
      trySeed(x, 0);
      trySeed(x, height - 1);
    }
    for (let y = 1; y < height - 1; y++) {
      trySeed(0, y);
      trySeed(width - 1, y);
    }
  }

  while (head < tail) {
    const idx = queue[head++]!;
    alpha[idx] = 0;
    const x = idx % width;
    const y = (idx - x) / width;

    const visitNeighbor = (nx: number, ny: number) => {
      const nIdx = ny * width + nx;
      if (visited[nIdx]) return;
      const p = nIdx * 4;
      const srcA = rgba[p + 3]!;
      if (srcA === 0) {
        visited[nIdx] = 1;
        queue[tail++] = nIdx;
        return;
      }
      const d = colorDistancePct(rgba[p]!, rgba[p + 1]!, rgba[p + 2]!, target.r, target.g, target.b);
      if (d <= tol) {
        visited[nIdx] = 1;
        queue[tail++] = nIdx;
      } else if (d < outerTol) {
        // Soft fringe pixel adjacent to removed background: partially attenuate without flooding through it.
        const keep = (d - tol) / softBand;
        alpha[nIdx] = Math.min(alpha[nIdx]!, Math.round(srcA * keep));
      }
    };

    if (x > 0) visitNeighbor(x - 1, y);
    if (x + 1 < width) visitNeighbor(x + 1, y);
    if (y > 0) visitNeighbor(x, y - 1);
    if (y + 1 < height) visitNeighbor(x, y + 1);
  }

  return alpha;
}

/** Separable 1D box blur (3 passes approximate Gaussian blur in O(W*H)). */
function blurAlphaInPlace(alpha: Uint8ClampedArray, width: number, height: number, radius: number): void {
  const r = Math.max(1, Math.round(radius));
  const size = width * height;
  const tmp = new Uint8ClampedArray(size);
  const windowSize = r * 2 + 1;

  for (let pass = 0; pass < 2; pass++) {
    // Horizontal
    for (let y = 0; y < height; y++) {
      const row = y * width;
      let sum = alpha[row]! * (r + 1);
      for (let x = 1; x <= r; x++) sum += alpha[row + Math.min(width - 1, x)]!;
      for (let x = 0; x < width; x++) {
        tmp[row + x] = Math.round(sum / windowSize);
        const addX = Math.min(width - 1, x + r + 1);
        const subX = Math.max(0, x - r);
        sum += alpha[row + addX]! - alpha[row + subX]!;
      }
    }
    // Vertical
    for (let x = 0; x < width; x++) {
      let sum = tmp[x]! * (r + 1);
      for (let y = 1; y <= r; y++) sum += tmp[Math.min(height - 1, y) * width + x]!;
      for (let y = 0; y < height; y++) {
        alpha[y * width + x] = Math.round(sum / windowSize);
        const addY = Math.min(height - 1, y + r + 1);
        const subY = Math.max(0, y - r);
        sum += tmp[addY * width + x]! - tmp[subY * width + x]!;
      }
    }
  }
}

/**
 * Applies `alphaMask` onto a copy of `sourceRgba` with optional edge refinement:
 * - `choke`: positive expands the foreground mask, negative contracts/erodes it to trim halos.
 * - `feather`: smooths the alpha edge.
 * - `decontaminate`: removes background color spill from semi-transparent edge pixels.
 */
export function applyRefinedAlphaMask(
  sourceRgba: Uint8ClampedArray | Uint8Array,
  alphaMask: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  opts: RefineAlphaOptions,
): Uint8ClampedArray {
  const size = width * height;
  const out = new Uint8ClampedArray(sourceRgba);
  const refined = new Uint8ClampedArray(alphaMask);

  // 1. Choke (erode / dilate via exact signed Euclidean distance field)
  if (Math.abs(opts.choke) >= 0.05) {
    const sdf = computeSignedDistanceField(refined, width, height, { threshold: 128 });
    const shift = opts.choke; // >0 expands (keeps pixels with sdf <= shift), <0 contracts (only sdf <= shift)
    for (let i = 0; i < size; i++) {
      const d = sdf[i]! - shift;
      // Smooth 1px AA transition across d = 0
      if (d <= -0.5) {
        // Inside shifted boundary: keep original alpha (or 255 if expanding)
        refined[i] = shift > 0 ? Math.max(refined[i]!, 255) : refined[i]!;
      } else if (d >= 0.5) {
        refined[i] = 0;
      } else {
        const cov = 0.5 - d; // [0..1]
        refined[i] = Math.round(cov * (shift > 0 ? 255 : Math.max(refined[i]!, 255)));
      }
    }
  }

  // 2. Feather (smooth alpha edge)
  if (opts.feather >= 0.5) {
    blurAlphaInPlace(refined, width, height, opts.feather);
  }

  // 3. Apply alpha & optional color decontamination on semi-transparent edges
  const bg = opts.decontaminate ? (opts.bgColor ?? detectBackgroundColor(sourceRgba, width, height)) : null;

  for (let i = 0; i < size; i++) {
    const p = i * 4;
    const origA = sourceRgba[p + 3]!;
    const maskA = refined[i]!;
    const finalA = origA === 255 ? maskA : Math.round((origA * maskA) / 255);
    out[p + 3] = finalA;

    if (bg && finalA > 0 && finalA < 250) {
      // Unmix background color from semi-transparent edge: C_obs = a * C_fg + (1 - a) * C_bg
      const a = Math.max(0.15, finalA / 255);
      const inv = 1 - a;
      out[p] = Math.max(0, Math.min(255, Math.round((out[p]! - inv * bg.r) / a)));
      out[p + 1] = Math.max(0, Math.min(255, Math.round((out[p + 1]! - inv * bg.g) / a)));
      out[p + 2] = Math.max(0, Math.min(255, Math.round((out[p + 2]! - inv * bg.b) / a)));
    }
  }

  return out;
}

/** Tight bounding box of pixels with `alpha >= threshold`, or null if completely transparent. */
export function computeOpaqueBounds(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  threshold = 8,
): PixelBounds | null {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      if (rgba[(row + x) * 4 + 3]! >= threshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX || maxY < minY) return null;
  return { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
}
