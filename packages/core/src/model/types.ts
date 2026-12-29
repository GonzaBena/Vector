import type { z } from "zod";
import type * as S from "./schema";

export type Point = z.infer<typeof S.PointSchema>;
export type BlendMode = z.infer<typeof S.BlendModeSchema>;
export type Transform = z.infer<typeof S.TransformSchema>;
export type GradientStop = z.infer<typeof S.GradientStopSchema>;
export type LinearGradient = z.infer<typeof S.LinearGradientSchema>;
export type RadialGradient = z.infer<typeof S.RadialGradientSchema>;
export type Gradient = z.infer<typeof S.GradientSchema>;
export type Stroke = z.infer<typeof S.StrokeSchema>;
export type Style = z.infer<typeof S.StyleSchema>;
export type OutlineEffect = z.infer<typeof S.OutlineEffectSchema>;
export type BlurEffect = z.infer<typeof S.BlurEffectSchema>;
export type DropShadowEffect = z.infer<typeof S.DropShadowEffectSchema>;
export type OuterGlowEffect = z.infer<typeof S.OuterGlowEffectSchema>;
export type ColorAdjustEffect = z.infer<typeof S.ColorAdjustEffectSchema>;
export type NodeEffects = z.infer<typeof S.NodeEffectsSchema>;
export type EffectKind = keyof NodeEffects;
export type EffectPreset = z.infer<typeof S.EffectPresetSchema>;
export type EffectPresetLibrary = z.infer<typeof S.EffectPresetLibrarySchema>;
export type BindingProperty = z.infer<typeof S.BindingPropertySchema>;
export type Binding = z.infer<typeof S.BindingSchema>;
export type DimensionAnchor = z.infer<typeof S.DimensionAnchorSchema>;
export type DimensionMeta = z.infer<typeof S.DimensionMetaSchema>;
export type GroupNode = z.infer<typeof S.GroupNodeSchema>;
export type RectNode = z.infer<typeof S.RectNodeSchema>;
export type EllipseNode = z.infer<typeof S.EllipseNodeSchema>;
export type LineNode = z.infer<typeof S.LineNodeSchema>;
export type PathPoint = z.infer<typeof S.PathPointSchema>;
export type PathNode = z.infer<typeof S.PathNodeSchema>;
export type TextAlign = z.infer<typeof S.TextAlignSchema>;
export type TextVerticalAlign = z.infer<typeof S.TextVerticalAlignSchema>;
export type TextTransform = z.infer<typeof S.TextTransformSchema>;
export type TextNode = z.infer<typeof S.TextNodeSchema>;
export type ImageNode = z.infer<typeof S.ImageNodeSchema>;
export type ReferenceNode = z.infer<typeof S.ReferenceNodeSchema>;
export type SceneNode = z.infer<typeof S.SceneNodeSchema>;
export type NodeBase = Pick<
  SceneNode,
  "id" | "name" | "transform" | "opacity" | "blendMode" | "visible" | "locked" | "style" | "effects" | "bindings"
>;
export type Layer = z.infer<typeof S.LayerSchema>;
export type GuideLine = z.infer<typeof S.GuideLineSchema>;
export type Bleed = z.infer<typeof S.BleedSchema>;
export type Artboard = z.infer<typeof S.ArtboardSchema>;
export type Variable = z.infer<typeof S.VariableSchema>;
export type Asset = z.infer<typeof S.AssetSchema>;
export type VectorDocument = z.infer<typeof S.DocumentSchema>;
