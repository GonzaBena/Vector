import { z } from "zod";

export const TracePresetIdSchema = z.enum([
  "logo_bw",
  "silhouette",
  "colors_3",
  "colors_6",
  "colors_16",
  "grayscale",
  "illustration",
  "high_fidelity",
]);
export type TracePresetId = z.infer<typeof TracePresetIdSchema>;

export const TraceModeSchema = z.enum(["color", "grayscale", "bw", "silhouette"]);
export type TraceMode = z.infer<typeof TraceModeSchema>;

export const TraceClusteringSchema = z.enum(["color-cluster", "watershed"]);
export type TraceClustering = z.infer<typeof TraceClusteringSchema>;

export const TraceHierarchicalSchema = z.enum(["stacked", "cutout"]);
export type TraceHierarchical = z.infer<typeof TraceHierarchicalSchema>;

export const TraceCurveModeSchema = z.enum(["spline", "polygon", "pixel"]);
export type TraceCurveMode = z.infer<typeof TraceCurveModeSchema>;

export const TraceSourceActionSchema = z.enum(["hide", "keep", "delete"]);
export type TraceSourceAction = z.infer<typeof TraceSourceActionSchema>;

const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, "Expected #rrggbb hex color");

export const TraceOptionsSchema = z.strictObject({
  preset: TracePresetIdSchema.optional(),
  mode: TraceModeSchema.optional(),
  clustering: TraceClusteringSchema.optional(),
  hierarchical: TraceHierarchicalSchema.optional(),
  curveMode: TraceCurveModeSchema.optional(),
  /** Target color count (2–256). Null/omitted = automatic (guided by colorPrecision / layerDifference). */
  maxColors: z.number().int().min(2).max(256).nullable().optional(),
  /** Optional fixed palette of `#rrggbb` colors (great for brand/box colors). */
  palette: z.array(hexColor).min(1).max(64).optional(),
  /** Significant bits per channel (1–8, higher = more subtle shades). */
  colorPrecision: z.number().int().min(1).max(8).optional(),
  /** Minimum perceptual color delta between stacked layers (0–128). */
  layerDifference: z.number().int().min(0).max(128).optional(),
  /** Watershed hierarchy cut level (16–512, used when clustering === "watershed"). */
  watershedDetail: z.number().int().min(16).max(512).optional(),
  /** Luminance cutoff (0–255) for B&N and opaque silhouette modes. */
  binaryThreshold: z.number().int().min(0).max(255).optional(),
  /** Bradley–Roth adaptive thresholding for B&N mode (handles uneven lighting/scans). */
  adaptive: z.boolean().optional(),
  /** Discards noisy patches smaller than this area in px² (0–128). */
  filterSpeckle: z.number().int().min(0).max(128).optional(),
  /** Minimum angle (deg, 0–180) to keep a sharp corner instead of smoothing into a curve. */
  cornerThreshold: z.number().int().min(0).max(180).optional(),
  /** Minimum segment length before subdividing curves (0.5–20). */
  lengthThreshold: z.number().min(0.5).max(20).optional(),
  /** Minimum angle (deg, 0–180) to splice neighboring splines. */
  spliceThreshold: z.number().int().min(0).max(180).optional(),
  /** Curve simplification tolerance in px (0 = off, 0.5–6 = cleaner fewer-node curves). */
  simplify: z.number().min(0).max(10).optional(),
  /** Drops near-white background paths from the traced output. */
  ignoreWhite: z.boolean().optional(),
  /** RGB channel minimum (200–255) treated as white when ignoreWhite is enabled. */
  ignoreWhiteThreshold: z.number().int().min(200).max(255).optional(),
  /** Organizes paths into subgroups by fill color (easier recoloring on complex art). */
  groupByColor: z.boolean().optional(),
  /** Downscales images larger than this on the longest side before tracing (256–3000 px). */
  maxDimension: z.number().int().min(256).max(3000).optional(),
  /** What happens to the source ImageNode when committing the trace. */
  sourceAction: TraceSourceActionSchema.optional(),
});

export type TraceOptions = z.infer<typeof TraceOptionsSchema>;

export type ResolvedTraceOptions = {
  preset: TracePresetId;
  mode: TraceMode;
  clustering: TraceClustering;
  hierarchical: TraceHierarchical;
  curveMode: TraceCurveMode;
  maxColors: number | null;
  palette: string[] | null;
  colorPrecision: number;
  layerDifference: number;
  watershedDetail: number;
  binaryThreshold: number;
  adaptive: boolean;
  filterSpeckle: number;
  cornerThreshold: number;
  lengthThreshold: number;
  spliceThreshold: number;
  simplify: number;
  ignoreWhite: boolean;
  ignoreWhiteThreshold: number;
  groupByColor: boolean;
  maxDimension: number;
  sourceAction: TraceSourceAction;
};

export type TracePresetMeta = {
  id: TracePresetId;
  label: string;
  description: string;
  category: "logos" | "illustrations";
  defaults: Omit<ResolvedTraceOptions, "preset">;
};

const BASE_DEFAULTS: Omit<ResolvedTraceOptions, "preset"> = {
  mode: "color",
  clustering: "color-cluster",
  hierarchical: "stacked",
  curveMode: "spline",
  maxColors: 6,
  palette: null,
  colorPrecision: 6,
  layerDifference: 16,
  watershedDetail: 128,
  binaryThreshold: 128,
  adaptive: false,
  filterSpeckle: 4,
  cornerThreshold: 60,
  lengthThreshold: 4,
  spliceThreshold: 45,
  simplify: 1.0,
  ignoreWhite: true,
  ignoreWhiteThreshold: 245,
  groupByColor: false,
  maxDimension: 1600,
  sourceAction: "hide",
};

export const TRACE_PRESETS: readonly TracePresetMeta[] = [
  {
    id: "colors_6",
    label: "Logo 6 colores",
    description: "Ideal para logos y gráficos de cajas con paleta acotada",
    category: "logos",
    defaults: {
      ...BASE_DEFAULTS,
      mode: "color",
      maxColors: 6,
      colorPrecision: 6,
      layerDifference: 24,
      filterSpeckle: 6,
      cornerThreshold: 60,
      simplify: 1.2,
      ignoreWhite: true,
    },
  },
  {
    id: "colors_3",
    label: "Logo 3 colores",
    description: "Gráficos planos, íconos y etiquetas de pocos colores",
    category: "logos",
    defaults: {
      ...BASE_DEFAULTS,
      mode: "color",
      maxColors: 3,
      colorPrecision: 5,
      layerDifference: 32,
      filterSpeckle: 8,
      cornerThreshold: 60,
      simplify: 1.4,
      ignoreWhite: true,
    },
  },
  {
    id: "logo_bw",
    label: "Logo blanco y negro",
    description: "Alto contraste, tipografía y dibujos lineales limpios",
    category: "logos",
    defaults: {
      ...BASE_DEFAULTS,
      mode: "bw",
      maxColors: null,
      binaryThreshold: 128,
      adaptive: false,
      filterSpeckle: 6,
      cornerThreshold: 60,
      simplify: 1.0,
      ignoreWhite: true,
    },
  },
  {
    id: "silhouette",
    label: "Silueta",
    description: "Contorno sólido en un color (respeta transparencia PNG)",
    category: "logos",
    defaults: {
      ...BASE_DEFAULTS,
      mode: "silhouette",
      maxColors: null,
      binaryThreshold: 140,
      filterSpeckle: 8,
      cornerThreshold: 60,
      simplify: 1.2,
      ignoreWhite: true,
    },
  },
  {
    id: "colors_16",
    label: "16 colores",
    description: "Ilustraciones estilizadas, personajes y arte plano detallado",
    category: "illustrations",
    defaults: {
      ...BASE_DEFAULTS,
      mode: "color",
      maxColors: 16,
      colorPrecision: 6,
      layerDifference: 16,
      filterSpeckle: 4,
      cornerThreshold: 55,
      simplify: 0.9,
      ignoreWhite: false,
    },
  },
  {
    id: "grayscale",
    label: "Escala de grises",
    description: "Sombreado monocromático en tonos de gris",
    category: "illustrations",
    defaults: {
      ...BASE_DEFAULTS,
      mode: "grayscale",
      maxColors: 8,
      colorPrecision: 6,
      layerDifference: 16,
      filterSpeckle: 4,
      cornerThreshold: 60,
      simplify: 1.0,
      ignoreWhite: false,
    },
  },
  {
    id: "illustration",
    label: "Ilustración compleja",
    description: "Segmentación fina para arte con sombras y degradados suaves",
    category: "illustrations",
    defaults: {
      ...BASE_DEFAULTS,
      mode: "color",
      clustering: "color-cluster",
      hierarchical: "stacked",
      maxColors: 32,
      colorPrecision: 7,
      layerDifference: 12,
      filterSpeckle: 3,
      cornerThreshold: 55,
      lengthThreshold: 3.5,
      simplify: 0.7,
      ignoreWhite: false,
      groupByColor: true,
    },
  },
  {
    id: "high_fidelity",
    label: "Alta fidelidad",
    description: "Máximo detalle de color y curvas para ilustraciones o fotos",
    category: "illustrations",
    defaults: {
      ...BASE_DEFAULTS,
      mode: "color",
      clustering: "color-cluster",
      hierarchical: "stacked",
      maxColors: null,
      colorPrecision: 7,
      layerDifference: 10,
      filterSpeckle: 2,
      cornerThreshold: 50,
      lengthThreshold: 3.5,
      simplify: 0.4,
      ignoreWhite: false,
      maxDimension: 1800,
    },
  },
];

const PRESET_MAP = new Map<TracePresetId, TracePresetMeta>(TRACE_PRESETS.map((p) => [p.id, p]));

export function getTracePreset(id: TracePresetId): TracePresetMeta {
  return PRESET_MAP.get(id) ?? TRACE_PRESETS[0]!;
}

/** Merges partial trace options on top of the chosen preset's defaults. */
export function resolveTraceOptions(input?: TraceOptions): ResolvedTraceOptions {
  const presetId: TracePresetId = input?.preset ?? "colors_6";
  const base = getTracePreset(presetId).defaults;
  return {
    preset: presetId,
    mode: input?.mode ?? base.mode,
    clustering: input?.clustering ?? base.clustering,
    hierarchical: input?.hierarchical ?? base.hierarchical,
    curveMode: input?.curveMode ?? base.curveMode,
    maxColors: input?.maxColors !== undefined ? input.maxColors : base.maxColors,
    palette: input?.palette !== undefined ? input.palette : base.palette,
    colorPrecision: input?.colorPrecision ?? base.colorPrecision,
    layerDifference: input?.layerDifference ?? base.layerDifference,
    watershedDetail: input?.watershedDetail ?? base.watershedDetail,
    binaryThreshold: input?.binaryThreshold ?? base.binaryThreshold,
    adaptive: input?.adaptive ?? base.adaptive,
    filterSpeckle: input?.filterSpeckle ?? base.filterSpeckle,
    cornerThreshold: input?.cornerThreshold ?? base.cornerThreshold,
    lengthThreshold: input?.lengthThreshold ?? base.lengthThreshold,
    spliceThreshold: input?.spliceThreshold ?? base.spliceThreshold,
    simplify: input?.simplify ?? base.simplify,
    ignoreWhite: input?.ignoreWhite ?? base.ignoreWhite,
    ignoreWhiteThreshold: input?.ignoreWhiteThreshold ?? base.ignoreWhiteThreshold,
    groupByColor: input?.groupByColor ?? base.groupByColor,
    maxDimension: input?.maxDimension ?? base.maxDimension,
    sourceAction: input?.sourceAction ?? base.sourceAction,
  };
}

export type TraceStats = {
  pathCount: number;
  subpathCount: number;
  pointCount: number;
  colors: string[];
  traceWidth: number;
  traceHeight: number;
  durationMs: number;
};

export type TracePreviewResult = {
  svg: string;
  width: number;
  height: number;
  stats: TraceStats;
};
