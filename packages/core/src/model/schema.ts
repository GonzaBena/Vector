import { z } from "zod";

const unit = z.number().min(0).max(1);
const nonNeg = z.number().min(0);
const pct = z.number().min(0).max(100);
const byte = z.number().min(0).max(255);

export const RgbColorSchema = z.object({
  space: z.literal("rgb"),
  r: byte,
  g: byte,
  b: byte,
  a: unit,
});
export const CmykColorSchema = z.object({
  space: z.literal("cmyk"),
  c: pct,
  m: pct,
  y: pct,
  k: pct,
  a: unit,
});
export const ColorSchema = z.discriminatedUnion("space", [RgbColorSchema, CmykColorSchema]);
export const ColorModeSchema = z.enum(["rgb", "cmyk"]);

export const BLEND_MODES = [
  "normal",
  "multiply",
  "screen",
  "overlay",
  "darken",
  "lighten",
  "color-dodge",
  "color-burn",
  "hard-light",
  "soft-light",
  "difference",
  "exclusion",
  "hue",
  "saturation",
  "color",
  "luminosity",
] as const;

export const BlendModeSchema = z.enum(BLEND_MODES);

export const PointSchema = z.object({ x: z.number(), y: z.number() });

export const TransformSchema = z.object({
  x: z.number(),
  y: z.number(),
  rotation: z.number(),
  scaleX: z.number(),
  scaleY: z.number(),
});

export const GradientStopSchema = z.object({
  offset: unit,
  color: ColorSchema,
});

export const LinearGradientSchema = z.object({
  type: z.literal("linear"),
  /** Direction angle in degrees (0 = left→right, 90 = top→bottom). */
  angle: z.number(),
  stops: z.array(GradientStopSchema).min(2),
});

export const RadialGradientSchema = z.object({
  type: z.literal("radial"),
  /** Center X in object bounding box coordinates (0..1). */
  cx: unit,
  /** Center Y in object bounding box coordinates (0..1). */
  cy: unit,
  /** Radius in object bounding box coordinates (>0, typically 0.5). */
  r: z.number().positive(),
  stops: z.array(GradientStopSchema).min(2),
});

export const GradientSchema = z.discriminatedUnion("type", [LinearGradientSchema, RadialGradientSchema]);

export const StrokeSchema = z.object({
  color: ColorSchema,
  width: nonNeg,
  cap: z.enum(["butt", "round", "square"]),
  join: z.enum(["miter", "round", "bevel"]),
  dash: z.array(nonNeg),
  /** Optional dash phase offset in mm (default 0). */
  dashOffset: z.number().optional(),
  /** Optional miter limit for miter joins (default 10). */
  miterLimit: z.number().positive().optional(),
});

export const StyleSchema = z.object({
  fill: ColorSchema.nullable(),
  fillGradient: GradientSchema.nullable().optional(),
  stroke: StrokeSchema.nullable(),
});

export const OutlineEffectSchema = z.object({
  enabled: z.boolean(),
  /** Border thickness in mm. */
  width: nonNeg,
  /** Border color (RGB or CMYK, with alpha). */
  color: ColorSchema,
  /** Distance (gap) from the object/silhouette edge to the border inner edge, in mm. */
  distance: nonNeg,
  /** Optional fill color for the space between the object/silhouette and the border (null = transparent). */
  fill: ColorSchema.nullable(),
});

export const BlurEffectSchema = z.object({
  enabled: z.boolean(),
  /** Gaussian blur radius in mm. */
  radius: nonNeg,
});

export const DropShadowEffectSchema = z.object({
  enabled: z.boolean(),
  offsetX: z.number(),
  offsetY: z.number(),
  /** Blur radius in mm. */
  blur: nonNeg,
  /** Shadow color (alpha controls shadow opacity). */
  color: ColorSchema,
});

export const OuterGlowEffectSchema = z.object({
  enabled: z.boolean(),
  /** Glow blur radius in mm. */
  blur: nonNeg,
  /** Solid expansion before blur in mm. */
  spread: nonNeg,
  /** Glow color (alpha controls glow intensity). */
  color: ColorSchema,
});

export const ColorAdjustEffectSchema = z.object({
  enabled: z.boolean(),
  /** Brightness adjustment (-100 to 100, 0 = unchanged). */
  brightness: z.number().min(-100).max(100),
  /** Contrast adjustment (-100 to 100, 0 = unchanged). */
  contrast: z.number().min(-100).max(100),
  /** Saturation adjustment (-100 to 100, 0 = unchanged). */
  saturation: z.number().min(-100).max(100),
  /** Grayscale amount (0 to 100, 0 = unchanged). */
  grayscale: pct,
});

export const NodeEffectsSchema = z.object({
  outline: OutlineEffectSchema.optional(),
  blur: BlurEffectSchema.optional(),
  dropShadow: DropShadowEffectSchema.optional(),
  outerGlow: OuterGlowEffectSchema.optional(),
  colorAdjust: ColorAdjustEffectSchema.optional(),
});

export const EffectPresetSchema = z.object({
  id: z.string().min(1),
  name: z.string().trim().min(1).max(80),
  effects: NodeEffectsSchema,
  createdAt: z.number(),
  updatedAt: z.number(),
});

export const EffectPresetLibrarySchema = z.object({
  version: z.literal(1),
  presets: z.array(EffectPresetSchema),
  /** Tombstones for deleted preset ids (`id -> deletedAt` ms) to reconcile offline/multi-PC sync. */
  deleted: z.record(z.string(), z.number()).optional(),
});

export const BindingPropertySchema = z.enum([
  "style.fill",
  "style.stroke.color",
  "asset",
  "width",
  "height",
  "radius",
  "opacity",
  "transform.x",
  "transform.y",
  "transform.rotation",
  "extrude.height",
  "extrude.base",
]);

export const VARIABLE_NAME_RE = /^[a-z][a-z0-9_]*$/;
const VariableNameSchema = z.string().regex(VARIABLE_NAME_RE);

export const BindingSchema = z.object({
  property: BindingPropertySchema,
  variable: VariableNameSchema,
});

const nodeBase = {
  id: z.string().min(1),
  name: z.string().optional(),
  transform: TransformSchema,
  opacity: unit,
  blendMode: BlendModeSchema.optional(),
  visible: z.boolean(),
  locked: z.boolean(),
  style: StyleSchema,
  effects: NodeEffectsSchema.optional(),
  bindings: z.array(BindingSchema),
};

/** A shape's volume in the linked isometric views, in mm: how tall it is and how high above the ground it starts. */
export const ExtrudeSchema = z.object({ height: nonNeg, base: nonNeg });

/** Makes a group the linked isometric view of `sourceIds`: its children are redrawn when they change. */
export const IsoViewSchema = z.object({
  sourceIds: z.array(z.string().min(1)),
  /** The plan's corner nearest to the viewer (north = top of the page). */
  corner: z.enum(["se", "sw", "nw", "ne"]),
  /** Size of the view: 1 = lengths along the axes at their real size. */
  scale: z.number().min(0.01).max(100),
  shading: z.enum(["soft", "strong", "none"]),
});

export const DimensionAnchorSchema = z.object({
  nodeId: z.string().min(1),
  mode: z.enum(["ratio", "pathPoint", "linePoint", "local"]),
  x: z.number(),
  y: z.number(),
  subpath: z.number().int().min(0).optional(),
  point: z.number().int().min(0).optional(),
});

export const DimensionMetaSchema = z.object({
  from: PointSchema,
  to: PointSchema,
  offsetMm: z.number(),
  anchorA: DimensionAnchorSchema.optional(),
  anchorB: DimensionAnchorSchema.optional(),
});

export const BlendMetaSchema = z.object({
  mode: z.enum(["smooth", "steps", "distance"]),
  steps: z.number().int().min(1).max(200),
  distanceMm: z.number().positive(),
  orientation: z.enum(["page", "path"]).optional(),
  reverse: z.boolean().optional(),
  easingType: z.enum(["linear", "easeIn", "easeOut", "easeInOut", "custom"]).optional(),
  easingCenter: z.number().min(1).max(99).optional(),
  easingStrength: z.number().min(0).max(100).optional(),
  appearanceShift: z.number().min(1).max(99).optional(),
  startFractionA: z.number().min(0).max(1).optional(),
  startFractionB: z.number().min(0).max(1).optional(),
});

// Explicit annotation: TypeScript cannot infer a recursive discriminated union by itself.
type GroupNodeShape = z.infer<typeof nodeBaseObj> & {
  type: "group";
  clip: boolean;
  labelColor?: string | undefined;
  dimension?: z.infer<typeof DimensionMetaSchema> | undefined;
  blend?: z.infer<typeof BlendMetaSchema> | undefined;
  isoView?: z.infer<typeof IsoViewSchema> | undefined;
  children: SceneNodeShape[];
};
type SceneNodeShape =
  | GroupNodeShape
  | z.infer<typeof RectNodeSchema>
  | z.infer<typeof EllipseNodeSchema>
  | z.infer<typeof LineNodeSchema>
  | z.infer<typeof PathNodeSchema>
  | z.infer<typeof TextNodeSchema>
  | z.infer<typeof ImageNodeSchema>
  | z.infer<typeof ReferenceNodeSchema>;

/** The color a layer or a group is tagged with in the layers panel (#rrggbb). */
export const LabelColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/);

const nodeBaseObj = z.object(nodeBase);

export const GroupNodeSchema = z.object({
  ...nodeBase,
  type: z.literal("group"),
  clip: z.boolean(),
  labelColor: LabelColorSchema.optional(),
  dimension: DimensionMetaSchema.optional(),
  blend: BlendMetaSchema.optional(),
  isoView: IsoViewSchema.optional(),
  get children(): z.ZodArray<z.ZodType<SceneNodeShape>> {
    return z.array(SceneNodeSchema);
  },
});

export const RectNodeSchema = z.object({
  ...nodeBase,
  type: z.literal("rect"),
  extrude: ExtrudeSchema.optional(),
  width: nonNeg,
  height: nonNeg,
  radius: z.tuple([nonNeg, nonNeg, nonNeg, nonNeg]),
});

export const EllipseNodeSchema = z.object({
  ...nodeBase,
  type: z.literal("ellipse"),
  extrude: ExtrudeSchema.optional(),
  width: nonNeg,
  height: nonNeg,
});

export const LineNodeSchema = z.object({
  ...nodeBase,
  type: z.literal("line"),
  points: z.tuple([PointSchema, PointSchema]),
});

export const PathPointSchema = z.object({
  x: z.number(),
  y: z.number(),
  in: PointSchema.nullable(),
  out: PointSchema.nullable(),
  kind: z.enum(["corner", "smooth", "symmetric"]),
});

export const PathNodeSchema = z.object({
  ...nodeBase,
  type: z.literal("path"),
  extrude: ExtrudeSchema.optional(),
  subpaths: z.array(z.object({ closed: z.boolean(), points: z.array(PathPointSchema) })),
});

export const TextAlignSchema = z.enum(["left", "center", "right", "justify"]);
export const TextVerticalAlignSchema = z.enum(["top", "middle", "bottom"]);
export const TextTransformSchema = z.enum(["none", "uppercase", "lowercase", "capitalize"]);

export const TextNodeSchema = z.object({
  ...nodeBase,
  type: z.literal("text"),
  content: z.string(),
  mode: z.enum(["point", "box"]),
  width: nonNeg,
  height: nonNeg,
  font: z.object({
    family: z.string().min(1),
    weight: z.number().positive(),
    style: z.enum(["normal", "italic"]),
    size: z.number().positive(),
  }),
  lineHeight: z.number().positive(),
  align: TextAlignSchema,
  /** Vertical alignment inside a text box (or vertical anchor in point mode). Default "top". */
  verticalAlign: TextVerticalAlignSchema.optional(),
  /** Extra space between characters, as a fraction of the font size (em). Default 0. */
  letterSpacing: z.number().finite().min(-2).max(10).optional(),
  /** Extra space added to spaces between words, as a fraction of the font size (em). Default 0. */
  wordSpacing: z.number().finite().min(-2).max(10).optional(),
  /** Extra vertical space between paragraphs (`\n`), as a fraction of the font size (em). Default 0. */
  paragraphSpacing: z.number().finite().min(0).max(20).optional(),
  /** Standard OpenType ligatures (`liga` / `rlig`). Default true. */
  ligatures: z.boolean().optional(),
  /** OpenType / table kerning (`kern`). Default true. */
  kerning: z.boolean().optional(),
  /** Non-destructive text case transformation. Default "none". */
  textTransform: TextTransformSchema.optional(),
  /** Draw an underline under each non-empty line. Default false. */
  underline: z.boolean().optional(),
  /** Draw a strikethrough across each non-empty line. Default false. */
  strikethrough: z.boolean().optional(),
  overflow: z.enum(["shrink", "visible"]),
});

export const ImageNodeSchema = z.object({
  ...nodeBase,
  type: z.literal("image"),
  asset: z.string(),
  width: nonNeg,
  height: nonNeg,
  fit: z.enum(["fill", "fit", "keep"]),
});

export const ReferenceNodeSchema = z.object({
  ...nodeBase,
  type: z.literal("reference"),
  asset: z.string(),
  page: z.number().int().min(1),
  width: nonNeg,
  height: nonNeg,
});

export const SceneNodeSchema = z.discriminatedUnion("type", [
  GroupNodeSchema,
  RectNodeSchema,
  EllipseNodeSchema,
  LineNodeSchema,
  PathNodeSchema,
  TextNodeSchema,
  ImageNodeSchema,
  ReferenceNodeSchema,
]);

export const LayerSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  visible: z.boolean(),
  locked: z.boolean(),
  labelColor: LabelColorSchema.optional(),
  blendMode: BlendModeSchema.optional(),
  children: z.array(SceneNodeSchema),
});

export const VariableSchema = z.discriminatedUnion("type", [
  z.object({ name: VariableNameSchema, type: z.literal("text"), value: z.string() }),
  z.object({ name: VariableNameSchema, type: z.literal("number"), value: z.number() }),
  z.object({ name: VariableNameSchema, type: z.literal("color"), value: ColorSchema }),
  z.object({ name: VariableNameSchema, type: z.literal("image"), value: z.string() }),
]);

export const AssetSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(["image", "pdf", "font"]),
  mime: z.string(),
  path: z.string().min(1),
  name: z.string(),
  width: nonNeg.optional(),
  height: nonNeg.optional(),
  family: z.string().optional(),
  weight: z.number().positive().optional(),
  style: z.enum(["normal", "italic"]).optional(),
});

const finite = z.number().finite();
const pos = z.number().finite().positive();

/** A ruler guide: the vertical line `x = at` or the horizontal line `y = at` (mm of page), saved with the document. */
export const GuideLineSchema = z.object({
  id: z.string().min(1),
  axis: z.enum(["x", "y"]),
  at: z.number().finite(),
});

/** Bleed in mm beyond each side of the page (the trim size): artwork that must reach the cut edge extends into it. */
export const BleedSchema = z.object({ top: nonNeg, right: nonNeg, bottom: nonNeg, left: nonNeg });

/**
 * An artboard: a rectangle of the one shared canvas (mm, same coordinates as the nodes) that exports
 * as its own page. All artboards share the document's single layer tree.
 */
export const ArtboardSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  x: finite,
  y: finite,
  width: pos,
  height: pos,
});

export const DocumentBaseSchema = z.object({
  formatVersion: z.literal(2),
  id: z.string().min(1),
  name: z.string(),
  /** The first artboard's size (`artboards[0]`, always at 0,0): what the rest of the app calls "the page". */
  page: z.object({ width: pos, height: pos }),
  /** At least one. `artboards[0]` sits at (0, 0) and matches `page`. */
  artboards: z.array(ArtboardSchema).min(1),
  /** Absent: no bleed (all sides 0). */
  bleed: BleedSchema.optional(),
  colorMode: ColorModeSchema,
  isTemplate: z.boolean(),
  layers: z.array(LayerSchema),
  guides: z.array(GuideLineSchema).optional(),
  variables: z.array(VariableSchema),
  assets: z.record(z.string(), AssetSchema),
  metadata: z.record(z.string(), z.string()),
});

export const DocumentSchema = DocumentBaseSchema.superRefine((doc, ctx) => {
  for (const [key, asset] of Object.entries(doc.assets)) {
    if (asset.id !== key) {
      ctx.addIssue({
        code: "custom",
        path: ["assets", key, "id"],
        message: `asset id "${asset.id}" does not match key "${key}"`,
      });
    }
  }
  const seen = new Set<string>();
  const checkId = (id: string, path: (string | number)[]) => {
    if (seen.has(id)) {
      ctx.addIssue({ code: "custom", path, message: `duplicate id "${id}"` });
    } else {
      seen.add(id);
    }
  };
  const first = doc.artboards[0];
  if (first && (first.x !== 0 || first.y !== 0 || first.width !== doc.page.width || first.height !== doc.page.height)) {
    ctx.addIssue({
      code: "custom",
      path: ["artboards", 0],
      message: "the first artboard must sit at (0, 0) and match the page size",
    });
  }
  doc.artboards.forEach((a, i) => checkId(a.id, ["artboards", i, "id"]));
  const visit = (nodes: z.infer<typeof SceneNodeSchema>[], path: (string | number)[]) => {
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i]!;
      checkId(n.id, [...path, i, "id"]);
      if (n.type === "group") visit(n.children, [...path, i, "children"]);
    }
  };
  for (let i = 0; i < doc.layers.length; i++) {
    const l = doc.layers[i]!;
    checkId(l.id, ["layers", i, "id"]);
    visit(l.children, ["layers", i, "children"]);
  }
});
