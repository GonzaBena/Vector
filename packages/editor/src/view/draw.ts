import { applyToPoint, artboardsBounds, findNode, IDENTITY, multiply, renderToContext, type IsoProjection, type Box, type FontLibrary, type Guide, type Matrix, type Point, type RenderLayer, type SnapCenterMark, type SnapMarker, type SnapSegmentGuide, type SnapSpacingGuide, type SnapVisuals, type Subpath, type VectorDocument } from "@vector/core";
import type { Overlay } from "../tools/types";
import { mmShort } from "./format";
import { frameGeometry, HANDLE_PX, ROTATE_RADIUS_PX, type Frame, type FrameGeometry } from "./handles";
import type { Viewport } from "./viewport";

/** Colors and sizes of the design (Main.dc.html). */
export const CANVAS_BG = "#141518";
export const RULER_BG = "#202125";
export const RULER_BORDER = "#2e3036";
export const RULER_TEXT = "#8b8f99";
export const RULER_TICK = "#5d616b";
export const ACCENT = "#4c8dff";
export const RULER_SIZE = 20;
const PAGE_SHADOW = { color: "rgba(0, 0, 0, 0.5)", blur: 24, offsetY: 4 };

/** What drawScene needs besides the document (an AssetCache, or a stand-in in tests). */
export type SceneAssets = {
  images: ReadonlyMap<string, unknown>;
  references: ReadonlyMap<string, unknown>;
  fonts: FontLibrary;
  /** Optional fallback font library used when a text's family is missing. */
  fallbackFonts?: FontLibrary;
  /** Drawn for an image whose bytes are not there (yet). */
  missingImage: unknown;
};

type Surface = { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D };

/** Offscreen surfaces per scene context, one per nesting depth, kept across frames. */
const layerPools = new WeakMap<CanvasRenderingContext2D, Surface[]>();
const scratchPools = new WeakMap<CanvasRenderingContext2D, Surface[]>();

/**
 * The layer factory for renderToContext: hidden canvases the size of `ctx`'s backing store. Core
 * asks once per nesting depth per render, so the n-th call is depth n and reuses that depth's
 * canvas from earlier frames (resized only when the backing store changed).
 */
function layerFactory(ctx: CanvasRenderingContext2D): () => RenderLayer {
  let pool = layerPools.get(ctx);
  if (!pool) layerPools.set(ctx, (pool = []));
  const surfaces = pool;
  const { width, height } = ctx.canvas;
  let depth = 0;
  return () => {
    let s = surfaces[depth];
    if (!s) {
      const canvas = document.createElement("canvas");
      const g = canvas.getContext("2d");
      if (!g) throw new Error("no 2D context for an offscreen layer");
      s = surfaces[depth] = { canvas, ctx: g };
    }
    depth++;
    if (s.canvas.width !== width) s.canvas.width = width;
    if (s.canvas.height !== height) s.canvas.height = height;
    const g = s.ctx;
    const clear = () => {
      g.save();
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, width, height);
      g.restore();
    };
    return { ctx: g, image: s.canvas, width, height, clear };
  };
}

/** Sized offscreen scratch layer factory for live node effects (reused per frame via a pool). */
function scratchLayerFactory(ctx: CanvasRenderingContext2D): (width: number, height: number) => RenderLayer {
  let pool = scratchPools.get(ctx);
  if (!pool) scratchPools.set(ctx, (pool = []));
  const surfaces = pool;
  let next = 0;
  return (width: number, height: number) => {
    let s = surfaces[next];
    if (!s) {
      const canvas = document.createElement("canvas");
      const g = canvas.getContext("2d", { willReadFrequently: true });
      if (!g) throw new Error("no 2D context for an effect scratch layer");
      s = surfaces[next] = { canvas, ctx: g };
    }
    next++;
    if (s.canvas.width !== width) s.canvas.width = width;
    if (s.canvas.height !== height) s.canvas.height = height;
    const g = s.ctx;
    const clear = () => {
      g.save();
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, width, height);
      g.restore();
    };
    return { ctx: g, image: s.canvas, width, height, clear };
  };
}

const ARTBOARD_NAME_FONT = "500 11px Inter, sans-serif";
const ARTBOARD_NAME_COLOR = "#9a9ea8";

/** Each artboard's name above its top-left corner, only when there is more than one. */
function drawArtboardNames(ctx: CanvasRenderingContext2D, doc: VectorDocument, viewport: Viewport): void {
  if (doc.artboards.length < 2) return;
  ctx.save();
  ctx.font = ARTBOARD_NAME_FONT;
  ctx.fillStyle = ARTBOARD_NAME_COLOR;
  ctx.textAlign = "left";
  ctx.textBaseline = "bottom";
  for (const a of doc.artboards) {
    const at = viewport.toScreen({ x: a.x, y: a.y });
    if (at.y < 14 || at.y > viewport.height + 14) continue;
    ctx.fillText(a.name, Math.round(at.x), Math.round(at.y) - 6);
  }
  ctx.restore();
}

const BLEED_COLOR = "rgba(229, 96, 77, 0.9)";

/** The bleed as a thin red rectangle around an artboard (screen space, behind the artwork). Nothing without a bleed. */
function drawBleedOutline(
  ctx: CanvasRenderingContext2D,
  doc: VectorDocument,
  a: { width: number; height: number },
  origin: { x: number; y: number },
  k: number,
): void {
  const b = doc.bleed;
  if (!b || (b.top <= 0 && b.right <= 0 && b.bottom <= 0 && b.left <= 0)) return;
  ctx.save();
  ctx.strokeStyle = BLEED_COLOR;
  ctx.lineWidth = 1;
  ctx.setLineDash([]);
  // +0.5 so the 1 px line is crisp.
  const x = Math.round(origin.x - b.left * k) + 0.5;
  const y = Math.round(origin.y - b.top * k) + 0.5;
  ctx.strokeRect(x, y, Math.round((a.width + b.left + b.right) * k), Math.round((a.height + b.top + b.bottom) * k));
  ctx.restore();
}

/**
 * Paints the canvas: the #141518 surround, the page with its shadow, white, and the document
 * (references included) under the viewport transform. `dpr` is the canvas' devicePixelRatio: the
 * backing store is `viewport.width·dpr` × `viewport.height·dpr`.
 *
 * Returns the error that kept the document from being drawn (a font that is not there, for
 * instance), with the empty page painted; never throws.
 */
export function drawScene(
  ctx: CanvasRenderingContext2D,
  doc: VectorDocument,
  viewport: Viewport,
  assets: SceneAssets,
  dpr = 1,
): Error | null {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = CANVAS_BG;
  ctx.fillRect(0, 0, viewport.width, viewport.height);

  const k = viewport.pxPerMm();
  ctx.save();
  ctx.shadowColor = PAGE_SHADOW.color;
  // Shadows ignore the transform: they are in backing-store pixels.
  ctx.shadowBlur = PAGE_SHADOW.blur * dpr;
  ctx.shadowOffsetY = PAGE_SHADOW.offsetY * dpr;
  ctx.fillStyle = "#ffffff";
  for (const a of doc.artboards) {
    const at = viewport.toScreen({ x: a.x, y: a.y });
    ctx.fillRect(at.x, at.y, a.width * k, a.height * k);
  }
  ctx.restore();
  for (const a of doc.artboards) drawBleedOutline(ctx, doc, a, viewport.toScreen({ x: a.x, y: a.y }), k);
  drawArtboardNames(ctx, doc, viewport);

  return paintDocs(ctx, doc, [{ doc, matrix: IDENTITY }], viewport, assets, dpr);
}

/** A document under its own matrix, or something painted between two of them. */
type Part = { doc: VectorDocument; matrix: Matrix; /** Only what is inside (view mm). */ clip?: Subpath[] } | { paint(): void };

/** Paints parts of `whole`, each under its own matrix (its mm → view mm) and the viewport. Returns what stopped it. */
function paintDocs(
  ctx: CanvasRenderingContext2D,
  whole: VectorDocument,
  parts: readonly Part[],
  viewport: Viewport,
  assets: SceneAssets,
  dpr: number,
): Error | null {
  const images = new Map<string, unknown>(assets.images);
  for (const a of Object.values(whole.assets)) {
    if (a.kind === "image" && !images.has(a.id)) images.set(a.id, assets.missingImage);
  }
  const k = dpr * viewport.pxPerMm();
  const view: Matrix = [k, 0, 0, k, dpr * viewport.panX, dpr * viewport.panY];
  ctx.save();
  try {
    for (const part of parts) {
      if ("paint" in part) {
        part.paint();
        continue;
      }
      ctx.save();
      if (part.clip) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.beginPath();
        traceSubpaths(ctx, part.clip, viewport);
        ctx.clip();
      }
      ctx.setTransform(...multiply(view, part.matrix));
      renderToContext(ctx, part.doc, {
        fonts: assets.fonts,
        images,
        references: new Map(assets.references),
        includeReferences: true,
        background: null,
        allowMissingFonts: true,
        reuseResolved: true,
        ...(assets.fallbackFonts ? { fallbackFont: assets.fallbackFonts } : {}),
        layer: layerFactory(ctx),
        scratchLayer: scratchLayerFactory(ctx),
        maxEffectPx: 1024,
      });
      ctx.restore();
    }
    return null;
  } catch (e) {
    return e instanceof Error ? e : new Error(String(e));
  } finally {
    ctx.restore();
  }
}

/**
 * Paints the document in 3D: the sheets lying on the ground with everything flat drawn on them, then
 * the standing shapes from back to front, and `outlines` (view mm) on top. Same result as drawScene.
 */
export function drawIsoScene(
  ctx: CanvasRenderingContext2D,
  view: IsoProjection,
  outlines: readonly Subpath[],
  viewport: Viewport,
  assets: SceneAssets,
  dpr = 1,
): Error | null {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = CANVAS_BG;
  ctx.fillRect(0, 0, viewport.width, viewport.height);

  const { doc, ground } = view.scene;
  ctx.save();
  ctx.shadowColor = PAGE_SHADOW.color;
  ctx.shadowBlur = PAGE_SHADOW.blur * dpr;
  ctx.shadowOffsetY = PAGE_SHADOW.offsetY * dpr;
  ctx.fillStyle = "#ffffff";
  for (const a of doc.artboards) {
    const corners = [[a.x, a.y], [a.x + a.width, a.y], [a.x + a.width, a.y + a.height], [a.x, a.y + a.height]] as const;
    ctx.beginPath();
    corners.forEach(([x, y], i) => {
      const p = viewport.toScreen(applyToPoint(view.ground, { x, y }));
      if (i === 0) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
    });
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();

  const hovers = (i: number): Part[] =>
    view.hovers.some((h) => h.before === i || h.drops.some((d) => d.before === i)) ? [{ paint: () => drawHovers(ctx, view, i, viewport, dpr) }] : [];
  const parts: Part[] = [
    { doc: ground, matrix: view.ground },
    ...view.pieces.flatMap((p, i) => [...hovers(i), { doc: p.walls, matrix: IDENTITY }, { doc: p.doc, matrix: p.matrix, ...(p.clip ? { clip: p.clip } : {}) }]),
  ];
  const error = paintDocs(ctx, doc, parts, viewport, assets, dpr);

  if (outlines.length > 0) {
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.strokeStyle = ACCENT;
    ctx.lineWidth = 1.5;
    ctx.lineJoin = "round";
    ctx.beginPath();
    traceSubpaths(ctx, outlines, viewport);
    ctx.stroke();
    ctx.restore();
  }
  return error;
}

/** Seen both on the white sheet and on the dark surround. */
const HOVER = { shadow: "rgba(0, 0, 0, 0.16)", line: "#868b96", dash: [4, 4] };

/** The shadows and dashed lines of the floating shapes that go right before piece `index`. */
function drawHovers(ctx: CanvasRenderingContext2D, view: IsoProjection, index: number, viewport: Viewport, dpr: number): void {
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.globalAlpha = view.tilt;
  ctx.lineWidth = 1;
  ctx.strokeStyle = HOVER.line;
  ctx.fillStyle = HOVER.shadow;
  ctx.setLineDash(HOVER.dash);
  for (const h of view.hovers) {
    if (h.before === index) {
      ctx.beginPath();
      traceSubpaths(ctx, h.shadow, viewport);
      ctx.fill();
      ctx.stroke();
    }
    ctx.beginPath();
    for (const d of h.drops) {
      if (d.before !== index) continue;
      const from = viewport.toScreen(d.from), to = viewport.toScreen(d.to);
      // From the shadow up, so the dashes stay put on it while the height changes.
      ctx.moveTo(to.x, to.y);
      ctx.lineTo(from.x, from.y);
    }
    ctx.stroke();
  }
  ctx.restore();
}

/** The snap guides of a drag, lying on the ground of the 3D view. */
export function drawIsoGuides(ctx: CanvasRenderingContext2D, view: IsoProjection, { guides = [], snapVisuals }: Overlay, viewport: Viewport, dpr = 1): void {
  const sheets = artboardsBounds(view.scene.doc);
  const across = (g: Guide): [Point, Point] =>
    g.axis === "x"
      ? [{ x: g.at, y: sheets.y }, { x: g.at, y: sheets.y + sheets.height }]
      : [{ x: sheets.x, y: g.at }, { x: sheets.x + sheets.width, y: g.at }];
  const lines: [Point, Point][] = snapVisuals
    ? [
        ...snapVisuals.fullGuides.map(across),
        ...snapVisuals.segments.map((s): [Point, Point] => [s.a, s.b]),
        ...snapVisuals.spacings.map((s): [Point, Point] => (s.axis === "x" ? [{ x: s.from, y: s.at }, { x: s.to, y: s.at }] : [{ x: s.at, y: s.from }, { x: s.at, y: s.to }])),
      ]
    : guides.map(across);
  if (lines.length === 0) return;
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.strokeStyle = GUIDE_COLOR;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (const [a, b] of lines) {
    const p = viewport.toScreen(applyToPoint(view.ground, a)), q = viewport.toScreen(applyToPoint(view.ground, b));
    ctx.moveTo(p.x, p.y);
    ctx.lineTo(q.x, q.y);
  }
  ctx.stroke();
  ctx.restore();
}

/** A ruler without marks: in the 3D view the screen has no single scale to show. */
export function drawBlankRuler(ctx: CanvasRenderingContext2D, width: number, height: number, dpr = 1): void {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = RULER_BG;
  ctx.fillRect(0, 0, width, height);
}

/** The grid's lines: every 5 mm light, every 10 mm a little darker. */
const GRID_COLORS = { fine: "rgba(0, 0, 0, 0.06)", coarse: "rgba(0, 0, 0, 0.12)" };
/** 5 mm lines closer than this (px) are not drawn. */
const GRID_MIN_PX = 4;
/** The snap guides' color. */
export const GUIDE_COLOR = "#ff4fa3";
/** The color of the ruler guides saved with the document. */
export const RULER_GUIDE_COLOR = "#2bb7d9";

/** The ruler guides: lines from edge to edge of the view, in the document's own color. */
export function drawDocGuides(ctx: CanvasRenderingContext2D, guides: readonly { axis: "x" | "y"; at: number }[], viewport: Viewport): void {
  if (guides.length === 0) return;
  ctx.save();
  ctx.strokeStyle = RULER_GUIDE_COLOR;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (const g of guides) {
    const p = viewport.toScreen({ x: g.at, y: g.at });
    if (g.axis === "x") {
      const x = Math.round(p.x) + 0.5;
      ctx.moveTo(x, 0);
      ctx.lineTo(x, viewport.height);
    } else {
      const y = Math.round(p.y) + 0.5;
      ctx.moveTo(0, y);
      ctx.lineTo(viewport.width, y);
    }
  }
  ctx.stroke();
  ctx.restore();
}

/**
 * Paints the grid over the page (after drawScene's page, in screen space): a line every `gridMm`
 * (default 5 mm) and a darker one every `majorEvery` cells (default 2 -> every 10 mm), clipped to
 * the page. The fine lines go when they would be under 4 px apart (the major ones stay).
 */
export function drawGrid(
  ctx: CanvasRenderingContext2D,
  viewport: Viewport,
  page: { x?: number; y?: number; width: number; height: number },
  gridMm = 5,
  majorEvery = 2,
): void {
  const step = gridMm > 0 ? gridMm : 5;
  const major = Math.max(2, Math.round(majorEvery));
  const k = viewport.pxPerMm();
  const fine = step * k >= GRID_MIN_PX;
  const o = viewport.toScreen({ x: page.x ?? 0, y: page.y ?? 0 });
  const w = page.width * k;
  const h = page.height * k;
  const lines = (color: string, keep: (i: number) => boolean) => {
    ctx.strokeStyle = color;
    ctx.beginPath();
    for (let i = 0; i * step <= page.width; i++) {
      if (!keep(i)) continue;
      const x = Math.round(o.x + i * step * k) + 0.5;
      ctx.moveTo(x, o.y);
      ctx.lineTo(x, o.y + h);
    }
    for (let i = 0; i * step <= page.height; i++) {
      if (!keep(i)) continue;
      const y = Math.round(o.y + i * step * k) + 0.5;
      ctx.moveTo(o.x, y);
      ctx.lineTo(o.x + w, y);
    }
    ctx.stroke();
  };
  ctx.save();
  ctx.lineWidth = 1;
  if (fine) lines(GRID_COLORS.fine, (i) => i % major !== 0);
  lines(GRID_COLORS.coarse, (i) => i % major === 0);
  ctx.restore();
}

export type Orientation = "horizontal" | "vertical";

export type RulerTick = {
  /** Position along the ruler, CSS px (same axis as the canvas). */
  pos: number;
  mm: number;
  /** "label": a numbered mark; otherwise the 10, 5 or 1 mm mark. */
  kind: "label" | "10" | "5" | "1";
  label?: string;
};

/** Numbered marks at least this far apart (px). */
const LABEL_MIN_PX = 50;
/** Mark levels closer than this (px) are not drawn. */
const TICK_MIN_PX = 3;

/** 1, 2, 5, 10, 20, 50, 100 mm, then on in the same 1-2-5 progression so labels never overlap. */
function labelStep(k: number): number {
  for (let decade = 1; ; decade *= 10) {
    for (const m of [1, 2, 5]) if (m * decade * k >= LABEL_MIN_PX || decade >= 1e9) return m * decade;
  }
}

/** The marks of a ruler over the canvas' visible length, for the viewport's zoom and pan. */
export function rulerTicks(viewport: Viewport, orientation: Orientation): RulerTick[] {
  const k = viewport.pxPerMm();
  const horizontal = orientation === "horizontal";
  const length = horizontal ? viewport.width : viewport.height;
  const pan = horizontal ? viewport.panX : viewport.panY;
  const step = labelStep(k);
  const unit = [1, 5, 10].find((u) => u * k >= TICK_MIN_PX && u < step) ?? step;
  const first = Math.ceil(-pan / k / unit);
  const last = Math.floor((length - pan) / k / unit);
  const ticks: RulerTick[] = [];
  for (let i = first; i <= last; i++) {
    const mm = i * unit;
    const pos = pan + mm * k;
    const a = Math.abs(mm);
    if (a % step === 0) ticks.push({ pos, mm, kind: "label", label: String(mm) });
    else if (a % 10 === 0) ticks.push({ pos, mm, kind: "10" });
    else if (a % 5 === 0) {
      if (5 * k >= TICK_MIN_PX) ticks.push({ pos, mm, kind: "5" });
    } else if (k >= TICK_MIN_PX) ticks.push({ pos, mm, kind: "1" });
  }
  return ticks;
}

const TICK_LENGTH: Record<RulerTick["kind"], number> = { label: RULER_SIZE, "10": 8, "5": 6, "1": 3 };

/**
 * Paints a ruler canvas (20 px deep, as long as the scene canvas): background, marks every 1, 5 and
 * 10 mm, numbers, and the pointer's position (`cursor`, page mm) in the accent color.
 */
export function drawRulers(
  ctx: CanvasRenderingContext2D,
  viewport: Viewport,
  orientation: Orientation,
  cursor: Point | null,
  dpr = 1,
): void {
  const horizontal = orientation === "horizontal";
  const length = horizontal ? viewport.width : viewport.height;
  const s = RULER_SIZE;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = RULER_BG;
  if (horizontal) ctx.fillRect(0, 0, length, s);
  else ctx.fillRect(0, 0, s, length);

  // A segment across the ruler at `pos`, `len` long from the edge next to the canvas.
  const across = (pos: number, len: number) => {
    const p = Math.round(pos) + 0.5;
    if (horizontal) {
      ctx.moveTo(p, s);
      ctx.lineTo(p, s - len);
    } else {
      ctx.moveTo(s, p);
      ctx.lineTo(s - len, p);
    }
  };

  const ticks = rulerTicks(viewport, orientation);
  ctx.lineWidth = 1;
  ctx.strokeStyle = RULER_TICK;
  ctx.beginPath();
  for (const t of ticks) across(t.pos, TICK_LENGTH[t.kind]);
  ctx.stroke();

  ctx.fillStyle = RULER_TEXT;
  ctx.font = "10px Inter, sans-serif";
  ctx.textBaseline = "top";
  for (const t of ticks) {
    if (t.label === undefined) continue;
    if (horizontal) {
      ctx.textAlign = "left";
      ctx.fillText(t.label, Math.round(t.pos) + 3, 2);
    } else {
      // Rotated to read upwards, below its mark.
      ctx.save();
      ctx.translate(2, Math.round(t.pos) + 3);
      ctx.rotate(-Math.PI / 2);
      ctx.textAlign = "right";
      ctx.fillText(t.label, 0, 0);
      ctx.restore();
    }
  }

  ctx.strokeStyle = RULER_BORDER;
  ctx.beginPath();
  if (horizontal) {
    ctx.moveTo(0, s - 0.5);
    ctx.lineTo(length, s - 0.5);
  } else {
    ctx.moveTo(s - 0.5, 0);
    ctx.lineTo(s - 0.5, length);
  }
  ctx.stroke();

  if (cursor !== null) {
    const p = viewport.toScreen(cursor);
    ctx.strokeStyle = ACCENT;
    ctx.beginPath();
    across(horizontal ? p.x : p.y, s);
    ctx.stroke();
  }
}

/** What drawOverlay paints: the tool's overlay plus the selection's frame, if something is selected. */
export type OverlayScene = Overlay & {
  selection?: Frame;
  /** Accent color for the selection frame and size pill (defaults to `ACCENT`). */
  selectionColor?: string;
  /** The group being edited from inside. */
  scope?: Frame;
  /** Accent color for the dashed scope frame (defaults to `ACCENT`). */
  scopeColor?: string;
  /** Vector contour of the active clipping group's mask (drawn dashed when editing a clip group or its children). */
  clipMask?: { subpaths: Subpath[]; color?: string };
};

/**
 * Finds the nearest colored group (including `id` itself) or owning layer for `id`.
 * Returns `{ ownerId, color }`, or `null` if neither the node's group chain nor its layer has a `labelColor`.
 */
function labelOwnerOf(doc: VectorDocument, id: string): { ownerId: string; color: string } | null {
  let found = findNode(doc, id);
  if (!found) return null;
  if (found.node.type === "group" && found.node.labelColor) {
    return { ownerId: found.node.id, color: found.node.labelColor };
  }
  while (found) {
    const parent = found.parent;
    if ("type" in parent) {
      if (parent.labelColor) return { ownerId: parent.id, color: parent.labelColor };
      found = findNode(doc, parent.id);
    } else {
      return parent.labelColor ? { ownerId: parent.id, color: parent.labelColor } : null;
    }
  }
  return null;
}

/**
 * Resolves the canvas selection color for `ids`:
 * - If every selected node belongs to the same colored group (or colored layer), returns that color.
 * - If selected nodes come from different groups/owners or have no label color, returns `undefined` (use default `ACCENT`).
 */
export function selectionAccentColor(doc: VectorDocument, ids: readonly string[]): string | undefined {
  if (ids.length === 0) return undefined;
  let sharedOwner: string | null = null;
  let sharedColor: string | undefined;
  for (const id of ids) {
    const owner = labelOwnerOf(doc, id);
    if (owner === null) return undefined;
    if (sharedOwner === null) {
      sharedOwner = owner.ownerId;
      sharedColor = owner.color;
    } else if (sharedOwner !== owner.ownerId) {
      return undefined;
    }
  }
  return sharedColor;
}

const LABEL_FONT = "11px Inter, sans-serif";
const LABEL_H = 18;
const LABEL_PAD = 6;
/** Gap between the selection's lowest point and its label, px. */
const LABEL_GAP = 10;

/**
 * Paints the overlay over the scene (same canvas, after drawScene), in screen space so that it
 * keeps its size at any zoom: the marquee; the selection's outline, its 8 handles (white 7 px
 * squares) and the rotation circle, turned with the selection; and the measures label under it.
 */
export function drawOverlay(ctx: CanvasRenderingContext2D, overlay: OverlayScene, viewport: Viewport, dpr = 1): void {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const m = overlay.marquee;
  if (m) {
    const a = viewport.toScreen({ x: m.x, y: m.y });
    const k = viewport.pxPerMm();
    const x = Math.round(a.x) + 0.5;
    const y = Math.round(a.y) + 0.5;
    ctx.save();
    ctx.fillStyle = "rgba(76, 141, 255, 0.08)";
    ctx.fillRect(x, y, m.width * k, m.height * k);
    ctx.strokeStyle = ACCENT;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    ctx.strokeRect(x, y, m.width * k, m.height * k);
    ctx.restore();
  }
  if (overlay.scope && !overlay.clipMask) drawScope(ctx, frameGeometry(overlay.scope, viewport), overlay.scopeColor ?? ACCENT);
  if (overlay.clipMask) drawClipMask(ctx, overlay.clipMask, viewport);
  if (overlay.snapVisuals) {
    drawSnapLinesAndSpacings(ctx, overlay.snapVisuals, viewport);
  } else if (overlay.guides && overlay.guides.length > 0) {
    drawGuides(ctx, overlay.guides, viewport);
  }
  if (overlay.overflow) drawOverflow(ctx, overlay.overflow, viewport);
  if (overlay.text) drawTextEditing(ctx, overlay.text, viewport);
  if (overlay.outline) drawOutline(ctx, overlay.outline, viewport);
  if (overlay.nodes) drawNodes(ctx, overlay.nodes, viewport);
  if (overlay.closeTarget) drawCloseTarget(ctx, overlay.closeTarget, viewport);
  if (overlay.corners) drawCorners(ctx, overlay.corners, viewport);
  if (overlay.selection) drawSelection(ctx, frameGeometry(overlay.selection, viewport), overlay.label, overlay.selectionColor ?? ACCENT);
  if (overlay.snapVisuals) drawSnapMarksAndCenters(ctx, overlay.snapVisuals, viewport);
  if (overlay.artboard) drawArtboard(ctx, overlay.artboard, viewport);
  if (overlay.lasso) drawLasso(ctx, overlay.lasso, viewport);
  if (overlay.brushStroke) drawBrushStroke(ctx, overlay.brushStroke, viewport);
  if (overlay.cursorCircle) drawCursorCircle(ctx, overlay.cursorCircle, viewport);
  if (overlay.measure) drawMeasure(ctx, overlay.measure, viewport);
  if (overlay.dimensionPreview) drawDimensionPreview(ctx, overlay.dimensionPreview, viewport);
  if (overlay.dimensionHandle) drawDimensionHandle(ctx, overlay.dimensionHandle, viewport);
  if (overlay.shapeBuilder) drawShapeBuilder(ctx, overlay.shapeBuilder, viewport);
  if (overlay.distortQuad) drawDistortQuad(ctx, overlay.distortQuad, viewport);
  if (overlay.blendHighlight) drawBlendHighlight(ctx, overlay.blendHighlight, viewport);
  if (overlay.hint) drawHint(ctx, overlay.hint, viewport);
}

/** The frame and "+" of a text that does not fit its box. */
export const OVERFLOW_COLOR = "#e05555";
const OVERFLOW_MARK_PX = 12;

/** `box` (local) as four screen points under `matrix`. */
function screenCorners(box: Box, matrix: Matrix, viewport: Viewport): Point[] {
  return [
    { x: box.x, y: box.y },
    { x: box.x + box.width, y: box.y },
    { x: box.x + box.width, y: box.y + box.height },
    { x: box.x, y: box.y + box.height },
  ].map((p) => viewport.toScreen(applyToPoint(matrix, p)));
}

/** A red frame around each text that overflows its box and a "+" at its bottom-right corner. */
function drawOverflow(ctx: CanvasRenderingContext2D, items: NonNullable<Overlay["overflow"]>, viewport: Viewport): void {
  ctx.save();
  for (const { matrix, box } of items) {
    const c = screenCorners(box, matrix, viewport);
    ctx.strokeStyle = OVERFLOW_COLOR;
    ctx.lineWidth = 1;
    ctx.beginPath();
    c.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
    ctx.closePath();
    ctx.stroke();
    const corner = c[2]!;
    const x = Math.round(corner.x);
    const y = Math.round(corner.y);
    ctx.fillStyle = OVERFLOW_COLOR;
    ctx.fillRect(x - OVERFLOW_MARK_PX, y, OVERFLOW_MARK_PX, OVERFLOW_MARK_PX);
    ctx.strokeStyle = "#ffffff";
    ctx.beginPath();
    ctx.moveTo(x - OVERFLOW_MARK_PX + 3, y + OVERFLOW_MARK_PX / 2);
    ctx.lineTo(x - 3, y + OVERFLOW_MARK_PX / 2);
    ctx.moveTo(x - OVERFLOW_MARK_PX / 2, y + 3);
    ctx.lineTo(x - OVERFLOW_MARK_PX / 2, y + OVERFLOW_MARK_PX - 3);
    ctx.stroke();
  }
  ctx.restore();
}

/** The selection of the text being edited (translucent accent) and its caret (1 px accent line). */
function drawTextEditing(ctx: CanvasRenderingContext2D, t: NonNullable<Overlay["text"]>, viewport: Viewport): void {
  ctx.save();
  if (t.clip) {
    const clip = screenCorners(t.clip, t.matrix, viewport);
    ctx.beginPath();
    clip.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
    ctx.closePath();
    ctx.clip();
  }
  // Variables read as one block: a faint tint under their value.
  ctx.fillStyle = "rgba(76, 141, 255, 0.14)";
  for (const r of t.chips ?? []) {
    const c = screenCorners(r, t.matrix, viewport);
    ctx.beginPath();
    c.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
    ctx.closePath();
    ctx.fill();
  }
  ctx.fillStyle = "rgba(76, 141, 255, 0.3)";
  for (const r of t.selection) {
    const c = screenCorners(r, t.matrix, viewport);
    ctx.beginPath();
    c.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
    ctx.closePath();
    ctx.fill();
  }
  if (t.caret) {
    const a = viewport.toScreen(applyToPoint(t.matrix, { x: t.caret.x, y: t.caret.top }));
    const b = viewport.toScreen(applyToPoint(t.matrix, { x: t.caret.x, y: t.caret.top + t.caret.height }));
    ctx.strokeStyle = ACCENT;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(Math.round(a.x) + 0.5, a.y);
    ctx.lineTo(Math.round(b.x) + 0.5, b.y);
    ctx.stroke();
  }
  ctx.restore();
}

/** Node squares and handle circles, CSS px. */
const NODE_PX = 6;
const CORNER_PX = 7;
const NODE_HANDLE_PX = 5;

/** Dashed vector outline of an active clipping mask so its exact boundary stays visible while editing. */
function drawClipMask(ctx: CanvasRenderingContext2D, mask: NonNullable<OverlayScene["clipMask"]>, viewport: Viewport): void {
  ctx.save();
  ctx.strokeStyle = mask.color ?? ACCENT;
  ctx.lineWidth = 1;
  ctx.setLineDash([5, 3]);
  ctx.beginPath();
  const at = (x: number, y: number) => viewport.toScreen({ x, y });
  for (const sub of mask.subpaths) {
    for (const s of sub) {
      if (s.type === "Z") ctx.closePath();
      else if (s.type === "C") {
        const a = at(s.x1, s.y1);
        const b = at(s.x2, s.y2);
        const p = at(s.x, s.y);
        ctx.bezierCurveTo(a.x, a.y, b.x, b.y, p.x, p.y);
      } else {
        const p = at(s.x, s.y);
        if (s.type === "M") ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      }
    }
  }
  ctx.stroke();
  ctx.restore();
}

/** The outline of the objects being edited node by node: 1 px accent line. */
function drawOutline(ctx: CanvasRenderingContext2D, outline: Subpath[], viewport: Viewport): void {
  ctx.save();
  ctx.strokeStyle = ACCENT;
  ctx.lineWidth = 1;
  ctx.beginPath();
  const at = (x: number, y: number) => viewport.toScreen({ x, y });
  for (const sub of outline) {
    for (const s of sub) {
      if (s.type === "Z") ctx.closePath();
      else if (s.type === "C") {
        const a = at(s.x1, s.y1);
        const b = at(s.x2, s.y2);
        const p = at(s.x, s.y);
        ctx.bezierCurveTo(a.x, a.y, b.x, b.y, p.x, p.y);
      } else {
        const p = at(s.x, s.y);
        if (s.type === "M") ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      }
    }
  }
  ctx.stroke();
  ctx.restore();
}

/** Nodes as 6 px squares (filled when selected, white otherwise); handles as 5 px circles joined to their node. */
function drawNodes(ctx: CanvasRenderingContext2D, nodes: NonNullable<Overlay["nodes"]>, viewport: Viewport): void {
  ctx.save();
  ctx.strokeStyle = ACCENT;
  ctx.lineWidth = 1;
  const half = NODE_PX / 2;
  for (const n of nodes) {
    const p = viewport.toScreen(n.p);
    for (const h of n.handles) {
      const q = viewport.toScreen(h);
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(q.x, q.y);
      ctx.stroke();
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.arc(q.x, q.y, NODE_HANDLE_PX / 2, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  }
  for (const n of nodes) {
    const p = viewport.toScreen(n.p);
    ctx.fillStyle = n.selected ? ACCENT : "#ffffff";
    ctx.fillRect(p.x - half, p.y - half, NODE_PX, NODE_PX);
    ctx.strokeRect(p.x - half, p.y - half, NODE_PX, NODE_PX);
  }
  ctx.restore();
}

/** Circular highlight ring around the pen tool's closing target node. */
function drawCloseTarget(ctx: CanvasRenderingContext2D, target: Point, viewport: Viewport): void {
  const p = viewport.toScreen(target);
  ctx.save();
  ctx.strokeStyle = ACCENT;
  ctx.fillStyle = "rgba(76, 141, 255, 0.2)";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(p.x, p.y, 7, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

/** Corner-rounding widgets: hollow 7 px circles. */
function drawCorners(ctx: CanvasRenderingContext2D, corners: Point[], viewport: Viewport): void {
  ctx.save();
  ctx.strokeStyle = ACCENT;
  ctx.fillStyle = "#ffffff";
  ctx.lineWidth = 1;
  for (const c of corners) {
    const p = viewport.toScreen(c);
    ctx.beginPath();
    ctx.arc(p.x, p.y, CORNER_PX / 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();
}

/** A notice pill at the bottom of the canvas. */
function drawHint(ctx: CanvasRenderingContext2D, text: string, viewport: Viewport): void {
  ctx.save();
  ctx.font = LABEL_FONT;
  const w = ctx.measureText(text).width + 2 * LABEL_PAD;
  const x = viewport.width / 2 - w / 2;
  const y = viewport.height - LABEL_H - 16;
  ctx.fillStyle = ACCENT;
  ctx.beginPath();
  ctx.roundRect(x, y, w, LABEL_H, 3);
  ctx.fill();
  ctx.fillStyle = "#ffffff";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, viewport.width / 2, y + LABEL_H / 2);
  ctx.restore();
}

/** The group being edited: a dashed frame. */
function drawScope(ctx: CanvasRenderingContext2D, g: FrameGeometry, color = ACCENT): void {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.setLineDash([5, 4]);
  ctx.beginPath();
  g.corners.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
  ctx.closePath();
  ctx.stroke();
  ctx.restore();
}

/** The snap guides: lines from edge to edge of the view. */
function drawGuides(ctx: CanvasRenderingContext2D, guides: Guide[], viewport: Viewport): void {
  ctx.save();
  ctx.strokeStyle = GUIDE_COLOR;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (const g of guides) {
    const p = viewport.toScreen({ x: g.at, y: g.at });
    if (g.axis === "x") {
      const x = Math.round(p.x) + 0.5;
      ctx.moveTo(x, 0);
      ctx.lineTo(x, viewport.height);
    } else {
      const y = Math.round(p.y) + 0.5;
      ctx.moveTo(0, y);
      ctx.lineTo(viewport.width, y);
    }
  }
  ctx.stroke();
  ctx.restore();
}

const SNAP_TAG_FONT = "500 10px Inter, sans-serif";
const SNAP_TAG_H = 15;
const SNAP_TAG_PAD = 4;
const GUIDE_OVERHANG_PX = 8;
const SPACING_TINT = "rgba(255, 79, 163, 0.09)";

function drawSnapPill(ctx: CanvasRenderingContext2D, x: number, y: number, text: string, color = GUIDE_COLOR): void {
  ctx.save();
  ctx.font = SNAP_TAG_FONT;
  const w = ctx.measureText(text).width + 2 * SNAP_TAG_PAD;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(x - w / 2, y - SNAP_TAG_H / 2, w, SNAP_TAG_H, 3);
  ctx.fill();
  ctx.fillStyle = "#ffffff";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, x, y + 0.5);
  ctx.restore();
}

function drawSegmentGuide(ctx: CanvasRenderingContext2D, seg: SnapSegmentGuide, viewport: Viewport): void {
  const a = viewport.toScreen(seg.a);
  const b = viewport.toScreen(seg.b);
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);

  ctx.save();
  ctx.strokeStyle = GUIDE_COLOR;
  if (seg.kind === "edge") {
    // Highlight the exact snapped edge/contour segment.
    ctx.lineWidth = 1.75;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    ctx.restore();
    return;
  }

  ctx.lineWidth = 1;
  if (seg.kind === "center") ctx.setLineDash([4, 3]);
  const ux = len > 1e-3 ? dx / len : 0;
  const uy = len > 1e-3 ? dy / len : 0;
  const x1 = a.x - ux * GUIDE_OVERHANG_PX;
  const y1 = a.y - uy * GUIDE_OVERHANG_PX;
  const x2 = b.x + ux * GUIDE_OVERHANG_PX;
  const y2 = b.y + uy * GUIDE_OVERHANG_PX;

  ctx.beginPath();
  if (Math.abs(dx) < 0.5) {
    const x = Math.round(a.x) + 0.5;
    ctx.moveTo(x, y1);
    ctx.lineTo(x, y2);
  } else if (Math.abs(dy) < 0.5) {
    const y = Math.round(a.y) + 0.5;
    ctx.moveTo(x1, y);
    ctx.lineTo(x2, y);
  } else {
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
  }
  ctx.stroke();
  ctx.restore();
}

function drawSpacingGuide(ctx: CanvasRenderingContext2D, sp: SnapSpacingGuide, viewport: Viewport): void {
  const p1 = viewport.toScreen(sp.axis === "x" ? { x: sp.from, y: sp.at } : { x: sp.at, y: sp.from });
  const p2 = viewport.toScreen(sp.axis === "x" ? { x: sp.to, y: sp.at } : { x: sp.at, y: sp.to });
  const cap = 4;
  const band = 7;

  ctx.save();
  // Subtle tint bar across the gap.
  ctx.fillStyle = SPACING_TINT;
  if (sp.axis === "x") {
    ctx.fillRect(Math.min(p1.x, p2.x), p1.y - band, Math.abs(p2.x - p1.x), band * 2);
  } else {
    ctx.fillRect(p1.x - band, Math.min(p1.y, p2.y), band * 2, Math.abs(p2.y - p1.y));
  }

  // Measurement line + perpendicular end-caps.
  ctx.strokeStyle = GUIDE_COLOR;
  ctx.lineWidth = 1;
  ctx.beginPath();
  if (sp.axis === "x") {
    const y = Math.round(p1.y) + 0.5;
    const x1 = Math.round(p1.x) + 0.5;
    const x2 = Math.round(p2.x) + 0.5;
    ctx.moveTo(x1, y);
    ctx.lineTo(x2, y);
    ctx.moveTo(x1, y - cap);
    ctx.lineTo(x1, y + cap);
    ctx.moveTo(x2, y - cap);
    ctx.lineTo(x2, y + cap);
  } else {
    const x = Math.round(p1.x) + 0.5;
    const y1 = Math.round(p1.y) + 0.5;
    const y2 = Math.round(p2.y) + 0.5;
    ctx.moveTo(x, y1);
    ctx.lineTo(x, y2);
    ctx.moveTo(x - cap, y1);
    ctx.lineTo(x + cap, y1);
    ctx.moveTo(x - cap, y2);
    ctx.lineTo(x + cap, y2);
  }
  ctx.stroke();

  const spanPx = sp.axis === "x" ? Math.abs(p2.x - p1.x) : Math.abs(p2.y - p1.y);
  if (spanPx >= 18) {
    const mx = (p1.x + p2.x) / 2;
    const my = (p1.y + p2.y) / 2;
    drawSnapPill(ctx, mx, my, `${mmShort(sp.gap)} mm`);
  }
  ctx.restore();
}

/** Smart guides, edge highlights and equal-spacing bands (drawn under the selection frame). */
function drawSnapLinesAndSpacings(ctx: CanvasRenderingContext2D, visuals: SnapVisuals, viewport: Viewport): void {
  if (visuals.fullGuides.length > 0) drawGuides(ctx, visuals.fullGuides, viewport);
  for (const sp of visuals.spacings) drawSpacingGuide(ctx, sp, viewport);
  for (const seg of visuals.segments) drawSegmentGuide(ctx, seg, viewport);
}

function drawCenterCrosshair(ctx: CanvasRenderingContext2D, mark: SnapCenterMark, isPrimaryMoving: boolean, viewport: Viewport): void {
  const p = viewport.toScreen(mark);
  const x = Math.round(p.x) + 0.5;
  const y = Math.round(p.y) + 0.5;
  const arm = mark.active ? 6 : 4.5;
  const ring = mark.active ? 2.5 : 2;
  const color = mark.active ? GUIDE_COLOR : isPrimaryMoving ? ACCENT : "rgba(255, 79, 163, 0.65)";

  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = mark.active ? 1.25 : 1;
  ctx.beginPath();
  ctx.moveTo(x - arm, y);
  ctx.lineTo(x + arm, y);
  ctx.moveTo(x, y - arm);
  ctx.lineTo(x, y + arm);
  ctx.stroke();

  ctx.fillStyle = "#ffffff";
  ctx.beginPath();
  ctx.arc(x, y, ring, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

function drawSnapMarker(ctx: CanvasRenderingContext2D, m: SnapMarker, viewport: Viewport): Point {
  const p = viewport.toScreen(m);
  const x = Math.round(p.x) + 0.5;
  const y = Math.round(p.y) + 0.5;

  ctx.save();
  ctx.strokeStyle = GUIDE_COLOR;
  ctx.fillStyle = "#ffffff";
  ctx.lineWidth = 1.5;

  if (m.kind === "vertex") {
    // Crisp diamond for corners / anchor vertices.
    const r = 4;
    ctx.beginPath();
    ctx.moveTo(x, y - r);
    ctx.lineTo(x + r, y);
    ctx.lineTo(x, y + r);
    ctx.lineTo(x - r, y);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  } else if (m.kind === "midpoint") {
    // Crisp triangle for edge midpoints.
    const r = 4;
    ctx.beginPath();
    ctx.moveTo(x, y - r);
    ctx.lineTo(x + r, y + r * 0.8);
    ctx.lineTo(x - r, y + r * 0.8);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  } else if (m.kind === "center") {
    // Reticle ring + crosshair for center alignment.
    const r = 3.5;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x - 6, y);
    ctx.lineTo(x + 6, y);
    ctx.moveTo(x, y - 6);
    ctx.lineTo(x, y + 6);
    ctx.stroke();
  } else if (m.kind === "edge") {
    // Circle with center dot right on the snapped border/tangent point.
    ctx.beginPath();
    ctx.arc(x, y, 3.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = GUIDE_COLOR;
    ctx.beginPath();
    ctx.arc(x, y, 1.3, 0, Math.PI * 2);
    ctx.fill();
  } else {
    // Cross (×) for guide intersections.
    const r = 3.5;
    ctx.beginPath();
    ctx.moveTo(x - r, y - r);
    ctx.lineTo(x + r, y + r);
    ctx.moveTo(x + r, y - r);
    ctx.lineTo(x - r, y + r);
    ctx.stroke();
  }
  ctx.restore();
  return p;
}

/** Center crosshairs, snap contact markers and concise snap tag (drawn above the selection frame). */
function drawSnapMarksAndCenters(ctx: CanvasRenderingContext2D, visuals: SnapVisuals, viewport: Viewport): void {
  // Draw center crosshairs (index 0 is the moving object's own center when present).
  visuals.centers.forEach((c, idx) => drawCenterCrosshair(ctx, c, idx === 0, viewport));

  // Draw snap contact markers and at most one non-cluttering micro-label on the primary snapped point.
  let tagged = false;
  for (const m of visuals.markers) {
    const sp = drawSnapMarker(ctx, m, viewport);
    if (!tagged && m.label) {
      tagged = true;
      ctx.save();
      ctx.font = SNAP_TAG_FONT;
      const halfW = ctx.measureText(m.label).width / 2 + SNAP_TAG_PAD;
      const tx = Math.max(halfW + 4, Math.min(viewport.width - halfW - 4, sp.x + halfW + 8));
      const ty = Math.max(SNAP_TAG_H / 2 + 4, sp.y - 14);
      ctx.restore();
      drawSnapPill(ctx, tx, ty, m.label);
    }
  }

  // If no marker had a label (e.g. snapped solely to page center), show the active center label.
  if (!tagged) {
    const labeledCenter = visuals.centers.find((c) => c.active && c.label);
    if (labeledCenter && labeledCenter.label) {
      const sp = viewport.toScreen(labeledCenter);
      ctx.save();
      ctx.font = SNAP_TAG_FONT;
      const halfW = ctx.measureText(labeledCenter.label).width / 2 + SNAP_TAG_PAD;
      const tx = Math.max(halfW + 4, Math.min(viewport.width - halfW - 4, sp.x + halfW + 8));
      const ty = Math.max(SNAP_TAG_H / 2 + 4, sp.y - 14);
      ctx.restore();
      drawSnapPill(ctx, tx, ty, labeledCenter.label);
    }
  }
}

function drawSelection(ctx: CanvasRenderingContext2D, g: FrameGeometry, label: string | undefined, color = ACCENT): void {
  ctx.save();
  ctx.lineWidth = 1;
  ctx.strokeStyle = color;
  ctx.beginPath();
  g.corners.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
  ctx.closePath();
  ctx.moveTo(g.top.x, g.top.y);
  ctx.lineTo(g.rotate.x, g.rotate.y);
  ctx.stroke();

  ctx.fillStyle = "#ffffff";
  const half = HANDLE_PX / 2;
  for (const h of g.handles) {
    ctx.save();
    ctx.translate(h.at.x, h.at.y);
    ctx.rotate(g.angle);
    ctx.fillRect(-half, -half, HANDLE_PX, HANDLE_PX);
    ctx.strokeRect(-half, -half, HANDLE_PX, HANDLE_PX);
    ctx.restore();
  }
  ctx.beginPath();
  ctx.arc(g.rotate.x, g.rotate.y, ROTATE_RADIUS_PX, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  if (label !== undefined) {
    drawSizePill(ctx, g, label, color);
  }
  ctx.restore();
}

function drawSizePill(ctx: CanvasRenderingContext2D, g: FrameGeometry, label: string, color = ACCENT): void {
  const xs = g.corners.map((p) => p.x);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
  const top = Math.max(...g.corners.map((p) => p.y)) + LABEL_GAP;
  ctx.font = LABEL_FONT;
  const w = ctx.measureText(label).width + 2 * LABEL_PAD;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(cx - w / 2, top, w, LABEL_H, 3);
  ctx.fill();
  ctx.fillStyle = "#ffffff";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(label, cx, top + LABEL_H / 2);
}

/** Artboard/page frame: dashed accent border, 8 resize handles (no rotation), title tag and optional live measures. */
function drawArtboard(ctx: CanvasRenderingContext2D, ab: NonNullable<Overlay["artboard"]>, viewport: Viewport): void {
  const g = frameGeometry({ box: ab.box, matrix: IDENTITY }, viewport);
  const [nw, ne, se, sw] = g.corners;
  const x = Math.round(nw.x) + 0.5;
  const y = Math.round(nw.y) + 0.5;
  const w = Math.round(se.x) - Math.round(nw.x);
  const h = Math.round(se.y) - Math.round(nw.y);

  ctx.save();
  if (ab.label !== undefined) {
    ctx.fillStyle = "rgba(76, 141, 255, 0.06)";
    ctx.fillRect(nw.x, nw.y, se.x - nw.x, se.y - nw.y);
  }
  ctx.strokeStyle = ACCENT;
  ctx.lineWidth = 1.5;
  ctx.setLineDash([6, 4]);
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.stroke();

  // Corner ticks / handles (solid stroke, white fill, 8 resize points).
  ctx.setLineDash([]);
  ctx.lineWidth = 1.25;
  ctx.fillStyle = "#ffffff";
  const half = HANDLE_PX / 2;
  for (const hnd of g.handles) {
    const hx = Math.round(hnd.at.x) - Math.floor(half);
    const hy = Math.round(hnd.at.y) - Math.floor(half);
    ctx.fillRect(hx, hy, HANDLE_PX, HANDLE_PX);
    ctx.strokeRect(hx + 0.5, hy + 0.5, HANDLE_PX - 1, HANDLE_PX - 1);
  }

  // Title tag above top-left corner (clamped so it stays inside the viewport top edge).
  ctx.font = LABEL_FONT;
  const tw = ctx.measureText(ab.title).width + 2 * LABEL_PAD;
  const tagX = nw.x;
  const tagY = Math.max(4, Math.min(nw.y - LABEL_H - 6, sw.y));
  ctx.fillStyle = ACCENT;
  ctx.beginPath();
  ctx.roundRect(tagX, tagY, tw, LABEL_H, 3);
  ctx.fill();
  ctx.fillStyle = "#ffffff";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(ab.title, tagX + LABEL_PAD, tagY + LABEL_H / 2);

  // Unused ne kept for clarity; draw live size pill under bottom edge while dragging.
  void ne;
  if (ab.label !== undefined) {
    drawSizePill(ctx, g, ab.label);
  }
  ctx.restore();
}

/** Dashed freehand lasso selection loop. */
function drawLasso(ctx: CanvasRenderingContext2D, points: readonly Point[], viewport: Viewport): void {
  if (points.length < 2) return;
  ctx.save();
  ctx.beginPath();
  points.forEach((p, i) => {
    const s = viewport.toScreen(p);
    if (i === 0) ctx.moveTo(s.x, s.y);
    else ctx.lineTo(s.x, s.y);
  });
  ctx.closePath();
  ctx.fillStyle = "rgba(76, 141, 255, 0.12)";
  ctx.fill();
  ctx.strokeStyle = ACCENT;
  ctx.lineWidth = 1.25;
  ctx.setLineDash([5, 4]);
  ctx.stroke();
  ctx.restore();
}

/** Live freehand brush or eraser stroke preview. */
function drawBrushStroke(
  ctx: CanvasRenderingContext2D,
  s: NonNullable<Overlay["brushStroke"]>,
  viewport: Viewport,
): void {
  if (s.points.length === 0) return;
  const pxW = Math.max(1, s.widthMm * viewport.pxPerMm());
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.lineWidth = pxW;
  ctx.strokeStyle = s.kind === "eraser" ? "rgba(255, 92, 118, 0.32)" : (s.color ?? ACCENT);
  ctx.beginPath();
  if (s.points.length === 1) {
    const p = viewport.toScreen(s.points[0]!);
    ctx.moveTo(p.x, p.y);
    ctx.lineTo(p.x + 0.01, p.y);
  } else {
    s.points.forEach((pt, i) => {
      const p = viewport.toScreen(pt);
      if (i === 0) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
    });
  }
  ctx.stroke();
  if (s.kind === "eraser") {
    ctx.lineWidth = 1;
    ctx.strokeStyle = "rgba(255, 92, 118, 0.85)";
    ctx.setLineDash([4, 3]);
    ctx.stroke();
  }
  ctx.restore();
}

/** Circular radius indicator under cursor for Brush/Eraser tools. */
function drawCursorCircle(
  ctx: CanvasRenderingContext2D,
  c: NonNullable<Overlay["cursorCircle"]>,
  viewport: Viewport,
): void {
  const sp = viewport.toScreen(c.center);
  const r = Math.max(3, c.radiusMm * viewport.pxPerMm());
  ctx.save();
  ctx.beginPath();
  ctx.arc(sp.x, sp.y, r, 0, Math.PI * 2);
  ctx.strokeStyle = c.kind === "eraser" ? "rgba(255, 92, 118, 0.9)" : ACCENT;
  ctx.lineWidth = 1.25;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(sp.x, sp.y, Math.max(1.5, r - 1), 0, Math.PI * 2);
  ctx.strokeStyle = "rgba(255, 255, 255, 0.45)";
  ctx.lineWidth = 0.75;
  ctx.stroke();
  ctx.restore();
}

/** Ruler measurement line with perpendicular ticks, endpoint crosshairs, and floating distance/angle pill. */
function drawMeasure(
  ctx: CanvasRenderingContext2D,
  m: NonNullable<Overlay["measure"]>,
  viewport: Viewport,
): void {
  const a = viewport.toScreen(m.from);
  const b = viewport.toScreen(m.to);
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  const color = "#22d3ee";

  ctx.save();
  // Faint right-triangle delta legs when diagonal.
  if (Math.abs(dx) > 4 && Math.abs(dy) > 4) {
    ctx.strokeStyle = "rgba(34, 211, 238, 0.35)";
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }

  // Main line.
  ctx.setLineDash([]);
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x, b.y);
  ctx.stroke();

  // Perpendicular end ticks.
  if (len > 2) {
    const nx = (-dy / len) * 6;
    const ny = (dx / len) * 6;
    ctx.beginPath();
    ctx.moveTo(a.x - nx, a.y - ny);
    ctx.lineTo(a.x + nx, a.y + ny);
    ctx.moveTo(b.x - nx, b.y - ny);
    ctx.lineTo(b.x + nx, b.y + ny);
    ctx.stroke();
  }

  // Endpoint dots.
  ctx.fillStyle = "#ffffff";
  for (const pt of [a, b]) {
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, 3, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }

  // Floating readout pill at midpoint.
  const midX = (a.x + b.x) / 2;
  const midY = (a.y + b.y) / 2 - 14;
  const text = `${mmShort(m.distMm)} mm · ${Math.round(m.angleDeg * 10) / 10}°  (ΔX ${mmShort(m.dxMm)}, ΔY ${mmShort(m.dyMm)})`;
  ctx.font = LABEL_FONT;
  const w = ctx.measureText(text).width + 2 * LABEL_PAD;
  const px = Math.max(4, Math.min(viewport.width - w - 4, midX - w / 2));
  const py = Math.max(4, Math.min(viewport.height - LABEL_H - 4, midY - LABEL_H / 2));
  ctx.fillStyle = "#0e1726";
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(px, py, w, LABEL_H, 4);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = "#e0f7fa";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, px + w / 2, py + LABEL_H / 2);
  ctx.restore();
}

/** Live technical dimension (cota) preview while choosing perpendicular extension offset. */
function drawDimensionPreview(
  ctx: CanvasRenderingContext2D,
  d: NonNullable<Overlay["dimensionPreview"]>,
  viewport: Viewport,
): void {
  const dx = d.to.x - d.from.x;
  const dy = d.to.y - d.from.y;
  const lenMm = Math.hypot(dx, dy);
  if (lenMm < 1e-4) return;
  const ux = dx / lenMm;
  const uy = dy / lenMm;
  // Local +Y unit vector perpendicular to from->to.
  const nx = -uy;
  const ny = ux;
  const off = d.offsetMm;
  const sign = off >= 0 ? 1 : -1;
  const absOff = Math.abs(off);
  const gap = absOff > 2 ? sign * 1.5 : 0;
  const overhang = sign * 2;

  const pA = { x: d.from.x + nx * off, y: d.from.y + ny * off };
  const pB = { x: d.to.x + nx * off, y: d.to.y + ny * off };
  const sA = viewport.toScreen(pA);
  const sB = viewport.toScreen(pB);
  const color = "#22d3ee";

  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 1.25;

  // Extension lines.
  if (absOff > 0.35) {
    const e1a = viewport.toScreen({ x: d.from.x + nx * gap, y: d.from.y + ny * gap });
    const e1b = viewport.toScreen({ x: d.from.x + nx * (off + overhang), y: d.from.y + ny * (off + overhang) });
    const e2a = viewport.toScreen({ x: d.to.x + nx * gap, y: d.to.y + ny * gap });
    const e2b = viewport.toScreen({ x: d.to.x + nx * (off + overhang), y: d.to.y + ny * (off + overhang) });
    ctx.setLineDash([4, 2]);
    ctx.beginPath();
    ctx.moveTo(e1a.x, e1a.y);
    ctx.lineTo(e1b.x, e1b.y);
    ctx.moveTo(e2a.x, e2a.y);
    ctx.lineTo(e2b.x, e2b.y);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // Main dimension line.
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(sA.x, sA.y);
  ctx.lineTo(sB.x, sB.y);
  ctx.stroke();

  // Filled arrowheads.
  const arrowPx = Math.min(10, Math.max(5, Math.hypot(sB.x - sA.x, sB.y - sA.y) * 0.2));
  const halfPx = arrowPx * 0.4;
  const sdx = sB.x - sA.x;
  const sdy = sB.y - sA.y;
  const sLen = Math.hypot(sdx, sdy);
  if (sLen > 4) {
    const sux = sdx / sLen;
    const suy = sdy / sLen;
    const snx = -suy;
    const sny = sux;
    ctx.beginPath();
    ctx.moveTo(sA.x, sA.y);
    ctx.lineTo(sA.x + sux * arrowPx + snx * halfPx, sA.y + suy * arrowPx + sny * halfPx);
    ctx.lineTo(sA.x + sux * arrowPx - snx * halfPx, sA.y + suy * arrowPx - sny * halfPx);
    ctx.closePath();
    ctx.moveTo(sB.x, sB.y);
    ctx.lineTo(sB.x - sux * arrowPx + snx * halfPx, sB.y - suy * arrowPx + sny * halfPx);
    ctx.lineTo(sB.x - sux * arrowPx - snx * halfPx, sB.y - suy * arrowPx - sny * halfPx);
    ctx.closePath();
    ctx.fill();
  }

  // Floating pill showing dimension length + separation distance.
  const midX = (sA.x + sB.x) / 2;
  const midY = (sA.y + sB.y) / 2 - 14;
  const pillText = `${d.label}  ·  sep. ${mmShort(Math.abs(off))} mm`;
  ctx.font = LABEL_FONT;
  const w = ctx.measureText(pillText).width + 2 * LABEL_PAD;
  const px = Math.max(4, Math.min(viewport.width - w - 4, midX - w / 2));
  const py = Math.max(4, Math.min(viewport.height - LABEL_H - 4, midY - LABEL_H / 2));
  ctx.fillStyle = "#0e1726";
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(px, py, w, LABEL_H, 4);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = "#e0f7fa";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(pillText, px + w / 2, py + LABEL_H / 2);
  ctx.restore();
}

/** Interactive offset drag handle at the center of a selected dimension (cota). */
function drawDimensionHandle(
  ctx: CanvasRenderingContext2D,
  h: NonNullable<Overlay["dimensionHandle"]>,
  viewport: Viewport,
): void {
  const sp = viewport.toScreen(h.p);
  const r = h.active ? 5.5 : 4.5;
  ctx.save();
  ctx.fillStyle = h.active ? "#22d3ee" : "#ffffff";
  ctx.strokeStyle = "#0891b2";
  ctx.lineWidth = 1.75;
  ctx.beginPath();
  ctx.moveTo(sp.x, sp.y - r);
  ctx.lineTo(sp.x + r, sp.y);
  ctx.lineTo(sp.x, sp.y + r);
  ctx.lineTo(sp.x - r, sp.y);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

function traceSubpaths(ctx: CanvasRenderingContext2D, subs: readonly Subpath[], viewport: Viewport): void {
  const at = (x: number, y: number) => viewport.toScreen({ x, y });
  for (const sub of subs) {
    for (const s of sub) {
      if (s.type === "Z") ctx.closePath();
      else if (s.type === "C") {
        const c1 = at(s.x1, s.y1);
        const c2 = at(s.x2, s.y2);
        const p = at(s.x, s.y);
        ctx.bezierCurveTo(c1.x, c1.y, c2.x, c2.y, p.x, p.y);
      } else {
        const p = at(s.x, s.y);
        if (s.type === "M") ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      }
    }
  }
}

/** Shape Builder regions overlay: faint region grid, tinted hover/active regions (+ blue / - red), and drag trail. */
function drawShapeBuilder(
  ctx: CanvasRenderingContext2D,
  sb: NonNullable<Overlay["shapeBuilder"]>,
  viewport: Viewport,
): void {
  const activeSet = new Set(sb.activeIndices);
  const isErase = sb.mode === "erase";
  const accent = isErase ? "#ff5c76" : "#4c8dff";
  const activeFill = isErase ? "rgba(255, 92, 118, 0.34)" : "rgba(76, 141, 255, 0.28)";
  const hoverFill = isErase ? "rgba(255, 92, 118, 0.20)" : "rgba(76, 141, 255, 0.16)";

  ctx.save();
  // Subtle boundary lines of every detected region.
  ctx.strokeStyle = "rgba(76, 141, 255, 0.38)";
  ctx.lineWidth = 1;
  ctx.setLineDash([3, 3]);
  for (const subs of sb.regions) {
    ctx.beginPath();
    traceSubpaths(ctx, subs, viewport);
    ctx.stroke();
  }
  ctx.setLineDash([]);

  // Highlight hovered & picked regions.
  for (let i = 0; i < sb.regions.length; i++) {
    const isActive = activeSet.has(i);
    const isHover = i === sb.hoverIndex;
    if (!isActive && !isHover) continue;
    ctx.beginPath();
    traceSubpaths(ctx, sb.regions[i]!, viewport);
    ctx.fillStyle = isActive ? activeFill : hoverFill;
    ctx.fill("evenodd");
    ctx.strokeStyle = accent;
    ctx.lineWidth = isActive ? 2 : 1.5;
    ctx.stroke();
  }

  // Live drag connector trail.
  if (sb.trail && sb.trail.length >= 2) {
    ctx.strokeStyle = accent;
    ctx.lineWidth = 2;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    sb.trail.forEach((pt, idx) => {
      const sp = viewport.toScreen(pt);
      if (idx === 0) ctx.moveTo(sp.x, sp.y);
      else ctx.lineTo(sp.x, sp.y);
    });
    ctx.stroke();
  }
  ctx.restore();
}

/** Free Transform / Perspective / Shear 4-corner distortion quad with corner & edge handles. */
function drawDistortQuad(
  ctx: CanvasRenderingContext2D,
  dq: NonNullable<Overlay["distortQuad"]>,
  viewport: Viewport,
): void {
  const pts = dq.quad.map((p) => viewport.toScreen(p));
  const color = dq.mode === "perspective" ? "#a855f7" : dq.mode === "shear" ? "#f59e0b" : ACCENT;

  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.25;
  ctx.setLineDash([5, 3]);
  ctx.beginPath();
  pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
  ctx.closePath();
  ctx.stroke();
  ctx.setLineDash([]);

  // Edge midpoint diamond handles (shear / edge drag).
  for (let i = 0; i < 4; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % 4]!;
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    const active = dq.activeEdge === i;
    const r = active ? 4.5 : 3.5;
    ctx.fillStyle = active ? color : "#ffffff";
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(mx, my - r);
    ctx.lineTo(mx + r, my);
    ctx.lineTo(mx, my + r);
    ctx.lineTo(mx - r, my);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }

  // 4 corner square handles.
  const half = 4.5;
  for (let i = 0; i < 4; i++) {
    const p = pts[i]!;
    const active = dq.activeCorner === i;
    ctx.fillStyle = active ? color : "#ffffff";
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.fillRect(p.x - half, p.y - half, half * 2, half * 2);
    ctx.strokeRect(p.x - half, p.y - half, half * 2, half * 2);
  }
  ctx.restore();
}

/** Blend tool target highlights, optional picked/hovered vertex targets, and connecting spine preview. */
function drawBlendHighlight(
  ctx: CanvasRenderingContext2D,
  bh: NonNullable<Overlay["blendHighlight"]>,
  viewport: Viewport,
): void {
  ctx.save();
  if (bh.firstOutline) {
    ctx.strokeStyle = "#22c55e";
    ctx.lineWidth = 2;
    ctx.beginPath();
    traceSubpaths(ctx, bh.firstOutline, viewport);
    ctx.stroke();
  }

  if (bh.secondOutline) {
    ctx.strokeStyle = "#4c8dff";
    ctx.lineWidth = 2;
    ctx.beginPath();
    traceSubpaths(ctx, bh.secondOutline, viewport);
    ctx.stroke();
  }

  if (bh.spine) {
    const a = viewport.toScreen(bh.spine[0]);
    const b = viewport.toScreen(bh.spine[1]);
    ctx.strokeStyle = "#22c55e";
    ctx.lineWidth = 1.5;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = "#ffffff";
    for (const p of [a, b]) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, 3.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  }

  // Vertex anchor squares (when hovering/picking specific corners to control blend rotation/twist).
  const drawVertexSquare = (pt: Point, strokeColor: string) => {
    const sp = viewport.toScreen(pt);
    const half = 4.5;
    ctx.fillStyle = "#ffffff";
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = 2;
    ctx.fillRect(sp.x - half, sp.y - half, half * 2, half * 2);
    ctx.strokeRect(sp.x - half, sp.y - half, half * 2, half * 2);
  };
  if (bh.firstVertex) drawVertexSquare(bh.firstVertex, "#22c55e");
  if (bh.secondVertex) drawVertexSquare(bh.secondVertex, "#4c8dff");
  ctx.restore();
}
