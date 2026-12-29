import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  DEFAULT_BLEND_OPTIONS,
  defaultLinearGradient,
  defaultRadialGradient,
  expandBlendCommands,
  findNode,
  fitPageToContentCommands,
  isBlendGroup,
  PAGE_ANCHORS,
  releaseBlendCommands,
  updateBlendCommands,
  type BlendEasingType,
  type BlendMeta,
  type BlendOrientation,
  type BlendSpacingMode,
  type ColorMode,
  type Gradient,
  type GroupNode,
  type ImageNode,
  type PageAnchor,
  type RectNode,
  type SceneNode,
  type Stroke,
  type TextNode,
  type VectorDocument,
} from "@vector/core";
import type { FileFlows } from "../actions/file";
import { replaceImage } from "../actions/image";
import { colorModeWarning, convertColorMode } from "../actions/settings";
import type { DocStore } from "../doc/doc-store";
import { useDocSnapshot, useDocStore } from "../doc/store-context";
import { activeArtboardOf, resizeArtboardCommands } from "../edit/artboard-size";
import { isDimensionGroup, readDimensionInfo, updateDimensionOffsetCommands, type DimensionInfo } from "../edit/dimension";
import { nodeEdits, type Edits, type PatchFor } from "../edit/node-edits";
import { execGuardedEdit } from "../edit/run-edit";
import type { Selection } from "../edit/selection";
import { colorStroke, FILLED, fillPatch, STROKED, strokePatch } from "../edit/style-patches";
import { mmShort } from "../view/format";
import { useOptionalView, type ViewState } from "../view/view-state";
import { BindButton, bindState, BoundChip } from "./BindButton";
import { ColorField, common } from "./ColorField";
import { Field } from "./Field";
import { GradientEditor } from "./GradientEditor";
import { ImageSection } from "./ImageSection";
import { matchingPresetId, PAGE_PRESETS } from "./page-presets";
import { previewDimensions } from "./dialogs/PagePreview";
import { TextSection } from "./TextSection";
import { TransformSection } from "./TransformSection";
import type { FontSupport, MeasureText } from "../tools/types";
import { measureFrame } from "../tools/types";
import { length, percent, size, type NumberKind } from "./fields";

const blendStepsField: NumberKind = {
  allowed: /[0-9]/,
  parse: (t) => (/^\s*\d{1,3}\s*$/.test(t) && Number(t) >= 1 && Number(t) <= 200 ? Number(t) : null),
  format: (n) => String(Math.round(n)),
  min: 1,
  max: 200,
  step: 1,
};

type Props = {
  selection: Selection;
  /** The canvas's text measurer and font loader (without them: the nodes' frames, no loading). */
  measure?: { current: MeasureText };
  fonts?: { current: FontSupport | undefined };
  flows?: FileFlows;
};

const CAPS: [Stroke["cap"], string][] = [["butt", "Recto"], ["round", "Redondo"], ["square", "Cuadrado"]];
const JOINS: [Stroke["join"], string][] = [["miter", "Inglete"], ["round", "Redonda"], ["bevel", "Bisel"]];

const RADIUS_LABELS = ["Superior izquierda", "Superior derecha", "Inferior derecha", "Inferior izquierda"];

/**
 * Properties of the selection (corner radius, fill, stroke, opacity); with nothing selected, the
 * document's (name, page size, color mode).
 */
export function PropertiesPanel({ selection, measure, fonts, flows }: Props) {
  const store = useDocStore();
  const view = useOptionalView();
  const [transformAnchor, setTransformAnchor] = useState<PageAnchor>("nw");
  const viewSnap = useSyncExternalStore(
    view ? view.subscribe : NOOP_SUBSCRIBE,
    () => (view ? view.getSnapshot() : null),
  );
  const { document: doc } = useDocSnapshot();
  const ids = useSyncExternalStore(selection.onChange, () => selection.ids);
  if (doc === null) return <div className="props" />;
  if (viewSnap?.tool === "artboard") {
    return (
      <DocumentProps
        doc={doc}
        store={store}
        view={view}
        flows={flows}
        tool={viewSnap.tool}
        viewAnchor={viewSnap.pageAnchor}
        viewActive={viewSnap.activeArtboard}
        measure={measure?.current ?? measureFrame}
      />
    );
  }
  const nodes = ids.flatMap((id) => findNode(doc, id)?.node ?? []);
  if (nodes.length === 0) return <div className="props props-empty" />;
  if (nodes.every(isDimensionGroup)) {
    const dim = nodes.length === 1 ? readDimensionInfo(doc, nodes[0]!.id) : null;
    if (!dim) return <div className="props props-empty" />;
    return <DimensionProps key={dim.groupId} store={store} dim={dim} />;
  }
  const editableNodes = nodes.filter((n) => !isDimensionGroup(n));
  const editableIds = editableNodes.map((n) => n.id);
  // Keyed by the selection: local state (the radius link, a slider drag) starts over with it.
  return (
    <SelectionProps
      key={editableIds.join(" ")}
      store={store}
      doc={doc}
      nodes={editableNodes}
      ids={editableIds}
      selection={selection}
      edit={nodeEdits(store, editableIds)}
      measure={measure?.current ?? measureFrame}
      fonts={fonts?.current}
      flows={flows}
      anchor={transformAnchor}
      onAnchor={setTransformAnchor}
    />
  );
}

const BLEND_SPACING_OPTIONS: [BlendSpacingMode, string][] = [
  ["smooth", "Suavizado"],
  ["steps", "Pasos"],
  ["distance", "Distancia"],
];

const BLEND_EASING_OPTIONS: [BlendEasingType, string][] = [
  ["linear", "Lineal"],
  ["easeIn", "Acelerar"],
  ["easeOut", "Desacelerar"],
  ["easeInOut", "Suave"],
  ["custom", "Personalizado"],
];

function BlendPropsGroup({
  store,
  selection,
  node,
}: {
  store: DocStore;
  selection: Selection;
  node: GroupNode & { blend: BlendMeta };
}) {
  const b: BlendMeta = { ...DEFAULT_BLEND_OPTIONS, ...node.blend };
  const mode = b.mode;
  const orientation: BlendOrientation = b.orientation ?? "page";
  const reverse = Boolean(b.reverse);
  const easingType: BlendEasingType = b.easingType ?? "linear";
  const easingCenter = b.easingCenter ?? 50;
  const easingStrength = b.easingStrength ?? 50;
  const appearanceShift = b.appearanceShift ?? 50;

  const apply = (patch: Partial<BlendMeta>) => {
    void execGuardedEdit(store, (d) => updateBlendCommands(d, node.id, { ...b, ...patch }), "Editar fusión");
  };

  const handleRelease = () => {
    let released: string[] = [];
    void execGuardedEdit(
      store,
      (d) => {
        const res = releaseBlendCommands(d, node.id);
        released = res.releasedIds;
        return res.commands;
      },
      "Soltar fusión",
    ).then((done) => {
      if (done) selection.set(released);
    });
  };

  return (
    <div className="prop-group blend-props" role="group" aria-label="Fusión">
      <div className="prop-title">Fusión</div>

      <div className="blend-row">
        <span className="prop-sub">Espaciado</span>
        <div className="blend-spacing-inputs">
          <select
            className="vin"
            aria-label="Modo de espaciado"
            value={mode}
            onChange={(e) => apply({ mode: e.target.value as BlendSpacingMode })}
          >
            {BLEND_SPACING_OPTIONS.map(([val, label]) => (
              <option key={val} value={val}>
                {label}
              </option>
            ))}
          </select>
          {mode === "steps" && (
            <Field
              label="Pasos de fusión"
              number={blendStepsField}
              style={{ width: 64 }}
              value={blendStepsField.format(b.steps)}
              onCommit={(t) => {
                const n = blendStepsField.parse(t);
                if (n === null) return false;
                apply({ steps: n });
                return true;
              }}
            />
          )}
          {mode === "distance" && (
            <Field
              label="Distancia de fusión"
              number={size}
              style={{ width: 76 }}
              value={size.format(b.distanceMm)}
              onCommit={(t) => {
                const n = size.parse(t);
                if (n === null || n < 0.5) return false;
                apply({ distanceMm: n });
                return true;
              }}
            />
          )}
        </div>
      </div>

      <div className="blend-row">
        <span className="prop-sub">Orientación</span>
        <div className="blend-icon-group" role="group" aria-label="Orientación de fusión">
          <button
            type="button"
            className={`blend-icon-btn${orientation === "page" ? " is-active" : ""}`}
            aria-label="Alinear con la página"
            aria-pressed={orientation === "page"}
            title="Alinear con la página"
            onClick={() => apply({ orientation: "page" })}
          >
            <svg width="18" height="14" viewBox="0 0 20 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
              <path d="M2 12c3.5-5 12.5-5 16 0" />
              <rect x="2" y="8.5" width="3" height="5" fill="currentColor" stroke="none" rx="0.5" />
              <rect x="8.5" y="4.5" width="3" height="5" fill="currentColor" stroke="none" rx="0.5" />
              <rect x="15" y="8.5" width="3" height="5" fill="currentColor" stroke="none" rx="0.5" />
            </svg>
          </button>
          <button
            type="button"
            className={`blend-icon-btn${orientation === "path" ? " is-active" : ""}`}
            aria-label="Alinear con el trazado"
            aria-pressed={orientation === "path"}
            title="Alinear con el trazado"
            onClick={() => apply({ orientation: "path" })}
          >
            <svg width="18" height="14" viewBox="0 0 20 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
              <path d="M2 12c3.5-5 12.5-5 16 0" />
              <rect x="2" y="8.5" width="3" height="5" fill="currentColor" stroke="none" rx="0.5" transform="rotate(-32 3.5 11)" />
              <rect x="8.5" y="4.5" width="3" height="5" fill="currentColor" stroke="none" rx="0.5" />
              <rect x="15" y="8.5" width="3" height="5" fill="currentColor" stroke="none" rx="0.5" transform="rotate(32 16.5 11)" />
            </svg>
          </button>
        </div>
      </div>

      <div className="blend-row">
        <span className="prop-sub">Dirección</span>
        <button
          type="button"
          className={`blend-icon-btn${reverse ? " is-active" : ""}`}
          aria-label="Invertir dirección"
          aria-pressed={reverse}
          title="Invertir orden delante/detrás"
          onClick={() => apply({ reverse: !reverse })}
        >
          <svg width="18" height="16" viewBox="0 0 20 18" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M6.5 3.5h7M8.5 1.8 6.5 3.5l2 1.7M11.5 1.8l2 1.7-2 1.7" />
            <rect x="3.5" y="9" width="5" height="5" transform="rotate(45 6 11.5)" fill="currentColor" />
            <rect x="11.5" y="9" width="5" height="5" transform="rotate(45 14 11.5)" />
          </svg>
        </button>
      </div>

      {mode === "steps" && (
        <div className="blend-subsection" role="group" aria-label="Suavizado (Easing)">
          <div className="blend-sub-title">Easing</div>
          <div className="blend-row">
            <span className="prop-sub">Tipo</span>
            <select
              className="vin"
              aria-label="Tipo de easing"
              value={easingType}
              onChange={(e) => apply({ easingType: e.target.value as BlendEasingType })}
            >
              {BLEND_EASING_OPTIONS.map(([val, label]) => (
                <option key={val} value={val}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          {easingType === "custom" && (
            <>
              <div className="blend-slider-row">
                <span className="prop-sub">Centro</span>
                <input
                  type="range"
                  min={5}
                  max={95}
                  step={1}
                  aria-label="Centro de easing"
                  value={easingCenter}
                  onChange={(e) => apply({ easingCenter: Number(e.target.value) })}
                />
                <Field
                  label="Centro de easing %"
                  number={percent}
                  style={{ width: 52 }}
                  value={percent.format(easingCenter)}
                  onCommit={(t) => {
                    const n = percent.parse(t);
                    if (n === null) return false;
                    apply({ easingCenter: Math.max(1, Math.min(99, Math.round(n))) });
                    return true;
                  }}
                />
              </div>
              <div className="blend-slider-row">
                <span className="prop-sub">Curva</span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={1}
                  aria-label="Fuerza de easing"
                  value={easingStrength}
                  onChange={(e) => apply({ easingStrength: Number(e.target.value) })}
                />
                <Field
                  label="Fuerza de easing %"
                  number={percent}
                  style={{ width: 52 }}
                  value={percent.format(easingStrength)}
                  onCommit={(t) => {
                    const n = percent.parse(t);
                    if (n === null) return false;
                    apply({ easingStrength: Math.max(0, Math.min(100, Math.round(n))) });
                    return true;
                  }}
                />
              </div>
            </>
          )}
        </div>
      )}

      {(mode === "steps" || mode === "distance") && (
        <div className="blend-subsection" role="group" aria-label="Apariencia">
          <div className="blend-sub-title">Apariencia</div>
          <div className="blend-slider-row">
            <span className="prop-sub">Desplaz.</span>
            <input
              type="range"
              min={5}
              max={95}
              step={1}
              aria-label="Desplazamiento de apariencia"
              value={appearanceShift}
              onChange={(e) => apply({ appearanceShift: Number(e.target.value) })}
            />
            <Field
              label="Desplazamiento de apariencia %"
              number={percent}
              style={{ width: 52 }}
              value={percent.format(appearanceShift)}
              onCommit={(t) => {
                const n = percent.parse(t);
                if (n === null) return false;
                apply({ appearanceShift: Math.max(1, Math.min(99, Math.round(n))) });
                return true;
              }}
            />
          </div>
        </div>
      )}

      <div className="blend-actions">
        <button
          type="button"
          className="btn"
          onClick={() => void execGuardedEdit(store, (d) => expandBlendCommands(d, node.id), "Expandir fusión")}
        >
          Expandir fusión
        </button>
        <button type="button" className="btn" onClick={handleRelease}>
          Soltar
        </button>
      </div>
    </div>
  );
}

function DimensionProps({ store, dim }: { store: DocStore; dim: DimensionInfo }) {
  const commitOffset = (text: string): boolean => {
    const n = length.parse(text);
    if (n === null) return false;
    void execGuardedEdit(store, (d) => updateDimensionOffsetCommands(d, dim.groupId, n), "Ajustar cota");
    return true;
  };
  return (
    <div className="props">
      <div className="prop-group" role="group" aria-label={dim.name}>
        <div className="fill-head">
          <div className="prop-title">{dim.name}</div>
          <span className="prop-sub">{`${mmShort(dim.lengthMm)} mm`}</span>
        </div>
        <div className="prop-field">
          <span className="prop-sub">Separación</span>
          <Field
            label="Separación de cota"
            number={length}
            value={length.format(dim.offsetMm)}
            onCommit={commitOffset}
          />
        </div>
      </div>
    </div>
  );
}

const NOOP_SUBSCRIBE = () => () => {};

type SelectionPropsProps = {
  store: DocStore;
  doc: VectorDocument;
  nodes: SceneNode[];
  ids: readonly string[];
  selection: Selection;
  edit: Edits;
  measure: MeasureText;
  fonts: FontSupport | undefined;
  flows: FileFlows | undefined;
  anchor: PageAnchor;
  onAnchor(next: PageAnchor): void;
};

function SelectionProps({ store, doc, nodes, ids, selection, edit, measure, fonts, flows, anchor, onAnchor }: SelectionPropsProps) {
  const texts = nodes.filter((n): n is TextNode => n.type === "text");
  const rects = nodes.every((n) => n.type === "rect") ? (nodes as RectNode[]) : [];
  const filled = nodes.filter((n) => FILLED.has(n.type));
  const stroked = nodes.filter((n) => STROKED.has(n.type));
  const fillBound = bindState(filled, "style.fill");
  const blendNode = nodes.length === 1 && isBlendGroup(nodes[0]) ? nodes[0] : null;
  return (
    <div className="props">
      <TransformSection doc={doc} nodes={nodes} ids={ids} measure={measure} anchor={anchor} onAnchor={onAnchor} />
      {blendNode && <BlendPropsGroup store={store} selection={selection} node={blendNode} />}
      {nodes.length === 1 && nodes[0]!.type === "image" && (
        <ImageSection
          doc={doc}
          image={nodes[0] as ImageNode}
          apply={edit.apply}
          onFit={(fit) => void edit.apply("Ajuste de imagen", (n) => (n.type === "image" && n.fit !== fit ? { fit } : null))}
          {...(flows
            ? {
                onReplace: () => replaceImage(flows, store, ids),
                onRemoveBg: () => flows.show({ kind: "removeBackground" }),
                onTrace: () => flows.show({ kind: "imageTrace" }),
              }
            : {})}
        />
      )}
      {texts.length > 0 && texts.length === nodes.length && (
        <TextSection doc={doc} texts={texts} measure={measure} fonts={fonts} apply={edit.apply} />
      )}
      {rects.length > 0 && <RadiusGroup doc={doc} rects={rects} edit={edit} />}
      {filled.length > 0 && <FillGroup doc={doc} filled={filled} fillBound={fillBound} edit={edit} />}
      {stroked.length > 0 && <StrokeGroup doc={doc} nodes={stroked} edit={edit} />}
    </div>
  );
}

function gradientPatch(next: Gradient | null): PatchFor {
  return (node) => {
    if (!FILLED.has(node.type)) return null;
    if (JSON.stringify(node.style.fillGradient ?? null) === JSON.stringify(next)) return null;
    return { style: { fillGradient: next } };
  };
}

function FillGroup({
  doc,
  filled,
  fillBound,
  edit,
}: {
  doc: VectorDocument;
  filled: SceneNode[];
  fillBound: ReturnType<typeof bindState>;
  edit: Edits;
}) {
  const grads = filled.map((n) => n.style.fillGradient ?? null);
  const firstGrad = grads.find((g): g is Gradient => g !== null) ?? null;
  const fillMode: "solid" | "linear" | "radial" = firstGrad ? firstGrad.type : "solid";

  const switchMode = (target: "solid" | "linear" | "radial") => {
    if (target === "solid") {
      void edit.apply("Relleno sólido", gradientPatch(null));
      return;
    }
    const baseColor = filled[0]?.style.fill ?? firstGrad?.stops[0]?.color ?? null;
    const nextGrad: Gradient =
      target === "linear"
        ? firstGrad
          ? { type: "linear", angle: firstGrad.type === "linear" ? firstGrad.angle : 0, stops: firstGrad.stops }
          : defaultLinearGradient(doc.colorMode, baseColor)
        : firstGrad
          ? {
              type: "radial",
              cx: firstGrad.type === "radial" ? firstGrad.cx : 0.5,
              cy: firstGrad.type === "radial" ? firstGrad.cy : 0.5,
              r: firstGrad.type === "radial" ? firstGrad.r : 0.5,
              stops: firstGrad.stops,
            }
          : defaultRadialGradient(doc.colorMode, baseColor);
    void edit.apply(target === "linear" ? "Degradado lineal" : "Degradado radial", gradientPatch(nextGrad));
  };

  return (
    <div className="prop-group" role="group" aria-label="Relleno">
      <div className="fill-head">
        <div className="prop-title">Relleno</div>
        {fillBound.kind === "free" && (
          <div className="fill-mode-seg" role="group" aria-label="Tipo de relleno">
            {(
              [
                ["solid", "Sólido"],
                ["linear", "Lineal"],
                ["radial", "Radial"],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                className={`fill-mode-btn${fillMode === k ? " is-active" : ""}`}
                aria-pressed={fillMode === k}
                onClick={() => switchMode(k)}
              >
                {label}
              </button>
            ))}
          </div>
        )}
      </div>

      {fillBound.kind !== "free" ? (
        <div className="bindable">
          <BoundChip state={fillBound} what="Relleno" />
          <BindButton doc={doc} nodes={filled} property="style.fill" what="relleno" apply={edit.apply} />
        </div>
      ) : fillMode === "solid" ? (
        <div className="bindable">
          <ColorField
            mode={doc.colorMode}
            colors={filled.map((n) => n.style.fill)}
            what="relleno"
            noneLabel="Sin relleno"
            onChange={(update) => void edit.apply("Relleno", fillPatch(update))}
            onPreview={(update) => edit.preview(update && fillPatch(update))}
          />
          <BindButton doc={doc} nodes={filled} property="style.fill" what="relleno" apply={edit.apply} />
        </div>
      ) : (
        <GradientEditor
          mode={doc.colorMode}
          gradient={firstGrad!}
          onChange={(next) => void edit.apply("Degradado", gradientPatch(next))}
          onPreview={(next) => edit.preview(next ? gradientPatch(next) : null)}
        />
      )}
    </div>
  );
}

function RadiusGroup({ doc, rects, edit }: { doc: VectorDocument; rects: RectNode[]; edit: Edits }) {
  const [linked, setLinked] = useState(() => rects.every((r) => r.radius.every((v) => v === r.radius[0])));
  const bound = bindState(rects, "radius");
  const commit = (corner: number, text: string): boolean => {
    const n = size.parse(text);
    if (n === null) return false;
    void edit.apply("Radio", (node) => {
      if (node.type !== "rect") return null;
      // Never more than half the short side (nor below 0).
      const v = Math.max(0, Math.min(n, Math.min(node.width, node.height) / 2));
      const next = node.radius.map((r, i) => (linked || i === corner ? v : r));
      return next.every((r, i) => r === node.radius[i]) ? null : { radius: next };
    });
    return true;
  };
  return (
    <div className="prop-group" role="group" aria-label="Radio de esquinas">
      <div className="prop-title">Radio de esquinas</div>
      <div className="bindable">
        {bound.kind !== "free" ? (
          <BoundChip state={bound} what="Radio" />
        ) : (
          <div className="radii">
            {RADIUS_LABELS.map((label, i) => {
              const v = common(rects.map((r) => r.radius[i]!));
              return <Field key={label} label={label} number={size} value={v === undefined ? null : size.format(v)} onCommit={(t) => commit(i, t)} />;
            })}
            <button type="button" className="btn" aria-label="Vincular las cuatro" title="Vincular las cuatro"
              aria-pressed={linked} onClick={() => setLinked(!linked)}>
              ∞
            </button>
          </div>
        )}
        <BindButton doc={doc} nodes={rects} property="radius" what="radio" apply={edit.apply} />
      </div>
    </div>
  );
}

const DASH_PRESETS: { id: string; label: string; dash: number[] }[] = [
  { id: "solid", label: "Continuo", dash: [] },
  { id: "dashed", label: "Guiones", dash: [4, 2] },
  { id: "dotted", label: "Punteado", dash: [0.5, 1.5] },
  { id: "dashdot", label: "Guion-punto", dash: [4, 1.5, 0.8, 1.5] },
];

function dashPresetId(dash: readonly number[] | null | ""): string {
  if (dash === null || dash === "") return "solid";
  if (dash.length === 0 || !dash.some((v) => v > 0)) return "solid";
  const key = dash.join(",");
  for (const p of DASH_PRESETS) {
    if (p.dash.join(",") === key) return p.id;
  }
  return "custom";
}

function parseDashText(raw: string): number[] | null {
  const trimmed = raw.trim();
  if (trimmed === "") return [];
  const parts = trimmed.split(/[\s,]+/).filter(Boolean);
  const nums: number[] = [];
  for (const p of parts) {
    const n = Number(p.replace(",", "."));
    if (!Number.isFinite(n) || n < 0) return null;
    nums.push(Math.round(n * 1000) / 1000);
  }
  return nums;
}

function StrokeGroup({ doc, nodes, edit }: { doc: VectorDocument; nodes: SceneNode[]; edit: Edits }) {
  const mode = doc.colorMode;
  const bound = bindState(nodes, "style.stroke.color");
  const strokes = nodes.map((n) => n.style.stroke);
  const allNone = strokes.every((s) => s === null);
  /** A stroke property shared by all; "" when none has a stroke; null when they differ. */
  const shared = <T,>(get: (s: Stroke) => T): T | "" | null => {
    if (allNone) return "";
    if (strokes.some((s) => s === null)) return null;
    return common(strokes.map((s) => get(s!))) ?? null;
  };
  const width = shared((s) => s.width);
  const joinVal = shared((s) => s.join);
  const dashKey = shared((s) => s.dash.join(","));
  const sharedDash: number[] | "" | null =
    dashKey === "" || dashKey === null ? dashKey : dashKey === "" ? [] : dashKey.split(",").map(Number);
  const presetId = dashPresetId(sharedDash);
  const isDashedStroke = Array.isArray(sharedDash) && sharedDash.some((v) => v > 0);
  const dashOffset = shared((s) => s.dashOffset ?? 0);
  const miterLimit = shared((s) => s.miterLimit ?? 10);
  const [customDashDraft, setCustomDashDraft] = useState<string | null>(null);
  const select = (label: string, options: [string, string][], value: string | null, key: "cap" | "join") => (
    <select
      className="vin"
      aria-label={label}
      value={value ?? ""}
      onChange={(e) => {
        const v = e.target.value;
        if (v !== "") void edit.apply("Trazo", strokePatch((s) => ({ ...s, [key]: v })));
      }}
    >
      {(value === null || value === "") && (
        <option value="" disabled>
          {value === null ? "mixto" : "—"}
        </option>
      )}
      {options.map(([v, text]) => (
        <option key={v} value={v}>
          {text}
        </option>
      ))}
    </select>
  );
  return (
    <div className="prop-group" role="group" aria-label="Trazo">
      <div className="prop-title">Trazo</div>
      <div className="bindable">
        {bound.kind === "free" ? (
          <ColorField
            mode={mode}
            colors={strokes.map((s) => s?.color ?? null)}
            what="trazo"
            noneLabel="Sin trazo"
            onChange={(update) => void edit.apply("Trazo", colorStroke(update))}
            onPreview={(update) => edit.preview(update && colorStroke(update))}
          />
        ) : (
          <BoundChip state={bound} what="Color del trazo" />
        )}
        <BindButton doc={doc} nodes={nodes} property="style.stroke.color" what="color del trazo" apply={edit.apply} />
      </div>
      <div className="stroke-row">
        <div className="prop-field">
          <span className="prop-sub">Grosor</span>
          <Field
            label="Grosor"
            number={size}
            value={width === "" || width === null ? width : size.format(width)}
            onCommit={(text) => {
              const n = size.parse(text);
              if (n === null) return false;
              void edit.apply("Trazo", strokePatch((s) => ({ ...s, width: Math.max(0, n) })));
              return true;
            }}
          />
        </div>
        <div className="prop-field">
          <span className="prop-sub">Extremo</span>
          {select("Extremo", CAPS, shared((s) => s.cap), "cap")}
        </div>
        <div className="prop-field">
          <span className="prop-sub">Unión</span>
          {select("Unión", JOINS, joinVal, "join")}
        </div>
      </div>

      {!allNone && (
        <div className="stroke-adv">
          <div className="stroke-adv-row">
            <div className="prop-field" style={{ flex: 1 }}>
              <span className="prop-sub">Estilo de línea</span>
              <select
                className="vin"
                aria-label="Estilo de línea"
                value={presetId}
                onChange={(e) => {
                  const v = e.currentTarget.value;
                  if (v === "custom") {
                    setCustomDashDraft(Array.isArray(sharedDash) && sharedDash.length > 0 ? sharedDash.join(" ") : "3 2");
                    return;
                  }
                  setCustomDashDraft(null);
                  const found = DASH_PRESETS.find((p) => p.id === v);
                  if (found) {
                    void edit.apply("Trazo", strokePatch((s) => ({ ...s, dash: [...found.dash] })));
                  }
                }}
              >
                {DASH_PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
                <option value="custom">Personalizado…</option>
              </select>
            </div>
            {joinVal === "miter" && (
              <div className="prop-field" style={{ width: 76 }}>
                <span className="prop-sub">Inglete</span>
                <Field
                  label="Límite de inglete"
                  number={size}
                  value={miterLimit === "" || miterLimit === null ? miterLimit : size.format(miterLimit)}
                  onCommit={(text) => {
                    const n = size.parse(text);
                    if (n === null || n <= 0) return false;
                    void edit.apply("Trazo", strokePatch((s) => ({ ...s, miterLimit: Math.max(1, n) })));
                    return true;
                  }}
                />
              </div>
            )}
          </div>

          {(isDashedStroke || customDashDraft !== null) && (
            <div className="stroke-adv-row">
              <div className="prop-field" style={{ flex: 1 }}>
                <span className="prop-sub">Guiones (mm)</span>
                <input
                  type="text"
                  className="vin"
                  aria-label="Patrón de guiones"
                  placeholder="4 2"
                  value={
                    customDashDraft ??
                    (Array.isArray(sharedDash) ? sharedDash.join(" ") : "")
                  }
                  onChange={(e) => setCustomDashDraft(e.currentTarget.value)}
                  onBlur={() => {
                    if (customDashDraft === null) return;
                    const parsed = parseDashText(customDashDraft);
                    setCustomDashDraft(null);
                    if (parsed !== null) {
                      void edit.apply("Trazo", strokePatch((s) => ({ ...s, dash: parsed })));
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      const parsed = parseDashText(e.currentTarget.value);
                      setCustomDashDraft(null);
                      if (parsed !== null) {
                        void edit.apply("Trazo", strokePatch((s) => ({ ...s, dash: parsed })));
                      }
                    } else if (e.key === "Escape") {
                      setCustomDashDraft(null);
                    }
                  }}
                />
              </div>
              <div className="prop-field" style={{ width: 76 }}>
                <span className="prop-sub">Desfase</span>
                <Field
                  label="Desfase de guiones"
                  number={size}
                  value={dashOffset === "" || dashOffset === null ? dashOffset : size.format(dashOffset)}
                  onCommit={(text) => {
                    const n = size.parse(text);
                    if (n === null) return false;
                    void edit.apply("Trazo", strokePatch((s) => ({ ...s, dashOffset: n })));
                    return true;
                  }}
                />
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

const ANCHOR_LABELS: Record<PageAnchor, string> = {
  nw: "Arriba izquierda",
  n: "Arriba centro",
  ne: "Arriba derecha",
  w: "Centro izquierda",
  center: "Centro",
  e: "Centro derecha",
  sw: "Abajo izquierda",
  s: "Abajo centro",
  se: "Abajo derecha",
};

function DocumentProps({
  doc,
  store,
  view,
  flows,
  tool,
  viewAnchor,
  viewActive,
  measure,
}: {
  doc: VectorDocument;
  store: DocStore;
  view: ViewState | null;
  flows: FileFlows | undefined;
  tool: string;
  viewAnchor: PageAnchor | undefined;
  viewActive?: string | null | undefined;
  measure: MeasureText;
}) {
  const art = activeArtboardOf(doc, viewActive);
  const isPage = art.id === doc.artboards[0]!.id;
  const several = doc.artboards.length > 1;
  const sizeLabel = isPage ? "Tamaño de página" : "Tamaño de mesa";
  const [asking, setAsking] = useState<ColorMode | null>(null);
  const [localAnchor, setLocalAnchor] = useState<PageAnchor>("nw");
  const anchor = viewAnchor ?? localAnchor;
  const setAnchor = (next: PageAnchor) => {
    if (view) view.setPageAnchor(next);
    else setLocalAnchor(next);
  };
  const convert = (mode: ColorMode) => {
    setAsking(null);
    void convertColorMode(store, mode);
  };
  const commitSide = (axis: "width" | "height", text: string): boolean => {
    const n = size.parse(text);
    if (n === null || n <= 0) return false;
    void execGuardedEdit(
      store,
      (d) => {
        const cur = activeArtboardOf(d, art.id);
        const width = axis === "width" ? n : cur.width;
        const height = axis === "height" ? n : cur.height;
        return resizeArtboardCommands(d, cur.id, width, height, anchor);
      },
      sizeLabel,
    );
    return true;
  };
  const applyPreset = (id: string) => {
    const preset = PAGE_PRESETS.find((p) => p.id === id);
    if (!preset) return;
    void execGuardedEdit(
      store,
      (d) => resizeArtboardCommands(d, art.id, preset.width, preset.height, anchor),
      sizeLabel,
    );
  };
  const flipPage = () => {
    void execGuardedEdit(
      store,
      (d) => {
        const cur = activeArtboardOf(d, art.id);
        return resizeArtboardCommands(d, cur.id, cur.height, cur.width, "center");
      },
      isPage ? "Orientación de página" : "Orientación de mesa",
    );
  };
  const fitContent = () => {
    void execGuardedEdit(
      store,
      (d) => fitPageToContentCommands(d, { measureText: measure }),
      "Ajustar página al contenido",
    );
  };
  const mini = previewDimensions(art.width, art.height, 26);

  // Outside the artboard tool, show a compact document summary card and delegate full editing to
  // the dedicated wide modal (`DocumentDialog`), keeping the right sidebar uncluttered.
  if (tool !== "artboard" && flows !== undefined) {
    return (
      <div className="props">
        <div className="prop-group" role="group" aria-label="Documento">
          <div className="prop-title">Documento</div>
          <div className="doc-card">
            <div className="doc-card-top">
              <div className="doc-card-mini" aria-hidden="true">
                <span className="doc-card-sheet" style={{ width: mini.w, height: mini.h }} />
              </div>
              <div className="doc-card-meta">
                <span className="doc-card-name" title={doc.name}>
                  {doc.name}
                </span>
                <span className="doc-card-dims">
                  <span>{`${mmShort(doc.page.width)} × ${mmShort(doc.page.height)} mm`}</span>
                  {several && <span className="doc-mode-pill">{`${doc.artboards.length} mesas`}</span>}
                  <span className="doc-mode-pill">{doc.colorMode.toUpperCase()}</span>
                </span>
              </div>
            </div>
            <div className="doc-card-actions">
              <button type="button" className="btn pri" onClick={() => flows.show({ kind: "document" })}>
                Editar documento…
              </button>
              {view !== null && (
                <button type="button" className="btn" title="Mesa de trabajo (Shift+O)" onClick={() => view.setTool("artboard")}>
                  Editar hoja
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  const modeButton = (mode: ColorMode, label: string) => (
    <button
      type="button"
      className={doc.colorMode === mode ? "btn pri" : "btn"}
      aria-pressed={doc.colorMode === mode}
      onClick={() => setAsking(doc.colorMode === mode ? null : mode)}
    >
      {label}
    </button>
  );
  return (
    <div className="props">
      <div className="prop-group" role="group" aria-label="Documento">
        <div className="prop-title">{tool === "artboard" ? "Mesa de trabajo" : "Documento"}</div>
        <div className="prop-row">
          <span>Nombre</span>
          <span className="prop-value">{doc.name}</span>
        </div>
        <div className="prop-row">
          <span>{several ? "Mesa" : "Página"}</span>
          <span className="prop-value">{`${several ? `${art.name} · ` : ""}${mmShort(art.width)} × ${mmShort(art.height)} mm`}</span>
        </div>
        <div className="page-dims">
          <label className="page-dim">
            <span>Ancho</span>
            <Field
              label="Ancho de página"
              number={size}
              value={size.format(art.width)}
              onCommit={(t) => commitSide("width", t)}
            />
          </label>
          <label className="page-dim">
            <span>Alto</span>
            <Field
              label="Alto de página"
              number={size}
              value={size.format(art.height)}
              onCommit={(t) => commitSide("height", t)}
            />
          </label>
        </div>
        <div className="page-preset-row">
          <select
            className="vin"
            aria-label="Formato de página"
            value={matchingPresetId(art)}
            onChange={(e) => applyPreset(e.target.value)}
          >
            <option value="custom" disabled>
              Personalizado
            </option>
            {PAGE_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn"
            aria-label="Invertir orientación"
            title="Invertir orientación"
            disabled={Math.abs(art.width - art.height) < 1e-9}
            onClick={flipPage}
          >
            ⇄
          </button>
        </div>
        <div className="prop-row">
          <span>Anclaje</span>
          <div className="anchor-grid" role="group" aria-label="Anclaje de página">
            {PAGE_ANCHORS.map((a) => (
              <button
                key={a}
                type="button"
                className={anchor === a ? "anchor-cell active" : "anchor-cell"}
                aria-label={ANCHOR_LABELS[a]}
                title={ANCHOR_LABELS[a]}
                aria-pressed={anchor === a}
                onClick={() => setAnchor(a)}
              />
            ))}
          </div>
        </div>
        <div className="page-actions">
          <button
            type="button"
            className="btn"
            disabled={!isPage}
            title={isPage ? undefined : "Solo para la primera mesa (la página)"}
            onClick={fitContent}
          >
            Ajustar al contenido
          </button>
          {view !== null && (
            <button
              type="button"
              className={tool === "artboard" ? "btn pri" : "btn"}
              onClick={() => view.setTool(tool === "artboard" ? "select" : "artboard")}
            >
              {tool === "artboard" ? "Listo" : "Editar hoja"}
            </button>
          )}
        </div>
        {flows !== undefined && (
          <button type="button" className="btn" style={{ justifyContent: "center" }} onClick={() => flows.show({ kind: "document" })}>
            Más opciones del documento…
          </button>
        )}
        <div className="prop-row">
          <span>Modo de color</span>
          <div className="mode-buttons">
            {modeButton("rgb", "RGB")}
            {modeButton("cmyk", "CMYK")}
          </div>
        </div>
        {asking !== null && (
          <div role="alertdialog" aria-label="Cambiar el modo de color" className="confirm">
            <p>{colorModeWarning(asking)}</p>
            <div className="confirm-actions">
              <button type="button" className="btn" onClick={() => setAsking(null)}>
                Cancelar
              </button>
              <button type="button" className="btn pri" onClick={() => convert(asking)}>
                Convertir
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
