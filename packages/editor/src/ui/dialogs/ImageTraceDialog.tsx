import {
  findNode,
  getTracePreset,
  resolveTraceOptions,
  TRACE_PRESETS,
  type ImageNode,
  type ResolvedTraceOptions,
  type TraceCurveMode,
  type TraceHierarchical,
  type TraceMode,
  type TraceOptions,
  type TracePresetId,
  type TracePreviewResult,
  type TraceSourceAction,
  type TraceStats,
} from "@vector/core";
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type WheelEvent as ReactWheelEvent } from "react";
import type { FileFlows } from "../../actions/file";
import { useDocSnapshot, useDocStore } from "../../doc/store-context";
import type { Selection } from "../../edit/selection";
import { docAssetUrl, tracePreview } from "../../net/api";
import { Dialog } from "./Dialog";

type ViewMode = "result" | "outlines" | "original" | "split";

type SvgPathItem = { d: string; fill: string; opacity: number };

type TraceCommitResult = {
  groupId: string;
  stats: TraceStats;
};

/** Extracts `<path d="..." fill="..." opacity="..."/>` elements emitted by `@vector/core`'s preview SVG. */
function extractPreviewPaths(svg: string): SvgPathItem[] {
  const out: SvgPathItem[] = [];
  const re = /<path\b([^>]*)\/>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(svg)) !== null) {
    const attrs = m[1]!;
    const d = /\bd="([^"]*)"/.exec(attrs)?.[1];
    if (!d) continue;
    const fill = /\bfill="([^"]*)"/.exec(attrs)?.[1] ?? "#000000";
    const opRaw = /\bopacity="([^"]*)"/.exec(attrs)?.[1];
    const opacity = opRaw !== undefined ? Number(opRaw) : 1;
    out.push({ d, fill, opacity: Number.isFinite(opacity) ? opacity : 1 });
  }
  return out;
}

function toWireOptions(opts: ResolvedTraceOptions): TraceOptions {
  return {
    preset: opts.preset,
    mode: opts.mode,
    clustering: opts.clustering,
    hierarchical: opts.hierarchical,
    curveMode: opts.curveMode,
    maxColors: opts.maxColors,
    ...(opts.palette ? { palette: opts.palette } : {}),
    colorPrecision: opts.colorPrecision,
    layerDifference: opts.layerDifference,
    watershedDetail: opts.watershedDetail,
    binaryThreshold: opts.binaryThreshold,
    adaptive: opts.adaptive,
    filterSpeckle: opts.filterSpeckle,
    cornerThreshold: opts.cornerThreshold,
    lengthThreshold: opts.lengthThreshold,
    spliceThreshold: opts.spliceThreshold,
    simplify: opts.simplify,
    ignoreWhite: opts.ignoreWhite,
    ignoreWhiteThreshold: opts.ignoreWhiteThreshold,
    groupByColor: opts.groupByColor,
    maxDimension: opts.maxDimension,
    sourceAction: opts.sourceAction,
  };
}

const MODES: [TraceMode, string][] = [
  ["color", "Color"],
  ["grayscale", "Grises"],
  ["bw", "B&N"],
  ["silhouette", "Silueta"],
];

const VIEW_MODES: [ViewMode, string][] = [
  ["result", "Resultado"],
  ["outlines", "Contornos"],
  ["original", "Original"],
  ["split", "Dividido"],
];

const SOURCE_ACTIONS: [TraceSourceAction, string][] = [
  ["hide", "Ocultar"],
  ["keep", "Conservar"],
  ["delete", "Eliminar"],
];

const MAX_DIMS = [800, 1200, 1600, 2400] as const;

type SliderRowProps = {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  disabled?: boolean;
  title?: string;
  onChange(v: number): void;
};

function SliderRow({ label, value, min, max, step = 1, unit = "", disabled, title, onChange }: SliderRowProps) {
  const formatted = step < 1 ? value.toFixed(1) : String(Math.round(value));
  return (
    <label className="trace-slider" title={title}>
      <div className="trace-slider-head">
        <span>{label}</span>
        <span className="trace-slider-val">{`${formatted}${unit}`}</span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(Number(e.currentTarget.value))}
      />
    </label>
  );
}

/** Imagen › Calco de imagen…: VTracer vectorization dialog with live preview and Illustrator-style controls. */
export function ImageTraceDialog({ flows, selection }: { flows: FileFlows; selection: Selection }) {
  const store = useDocStore();
  const { document: doc, path: docPath } = useDocSnapshot();
  const [nodeId] = useState<string | null>(() => selection.ids[0] ?? null);
  const image: ImageNode | null = useMemo(() => {
    if (!doc || !nodeId) return null;
    const found = findNode(doc, nodeId)?.node;
    return found?.type === "image" ? found : null;
  }, [doc, nodeId]);

  const [opts, setOpts] = useState<ResolvedTraceOptions>(() => resolveTraceOptions({ preset: "colors_6" }));
  const [viewMode, setViewMode] = useState<ViewMode>("result");
  const [splitPct, setSplitPct] = useState(50);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });

  const [preview, setPreview] = useState<TracePreviewResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const firstRunRef = useRef(true);
  const panDragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);
  const splitDragRef = useRef(false);
  const stageRef = useRef<HTMLDivElement | null>(null);

  const originalUrl = useMemo(() => {
    if (!docPath || !image) return null;
    return docAssetUrl(docPath, image.asset);
  }, [docPath, image]);

  const parsedPaths = useMemo(() => (preview ? extractPreviewPaths(preview.svg) : []), [preview]);

  // Debounced preview fetch with AbortController so rapid slider drags never pile up.
  useEffect(() => {
    if (!docPath || !nodeId || !image) return;
    const controller = new AbortController();
    const delay = firstRunRef.current ? 0 : 160;
    firstRunRef.current = false;

    const timer = window.setTimeout(() => {
      setLoading(true);
      setError(null);
      void tracePreview(docPath, nodeId, toWireOptions(opts), controller.signal)
        .then((res) => {
          if (controller.signal.aborted) return;
          setPreview(res);
          setLoading(false);
        })
        .catch((e: unknown) => {
          if (controller.signal.aborted || (e instanceof Error && e.name === "AbortError")) return;
          setLoading(false);
          setError(e instanceof Error ? e.message : String(e));
        });
    }, delay);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [docPath, nodeId, image, opts]);

  const patch = (partial: Partial<ResolvedTraceOptions>) => setOpts((prev) => ({ ...prev, ...partial }));

  const selectPreset = (presetId: TracePresetId) => {
    setOpts((prev) => ({
      ...resolveTraceOptions({ preset: presetId }),
      sourceAction: prev.sourceAction,
    }));
  };

  const resetCurrentPreset = () => {
    setOpts((prev) => ({
      ...resolveTraceOptions({ preset: prev.preset }),
      sourceAction: prev.sourceAction,
    }));
  };

  const apply = async () => {
    if (!nodeId || committing) return;
    setCommitting(true);
    setError(null);
    try {
      const res = await store.op<TraceCommitResult>({
        op: "traceImage",
        nodeId,
        options: toWireOptions(opts),
      });
      selection.set([res.groupId]);
      flows.dismiss();
    } catch (e: unknown) {
      setCommitting(false);
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const onStageWheel = (e: ReactWheelEvent<HTMLDivElement>) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
    setZoom((z) => Math.max(0.25, Math.min(8, Number((z * factor).toFixed(3)))));
  };

  const onStagePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest(".trace-split-handle")) return;
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    panDragRef.current = { startX: e.clientX, startY: e.clientY, origX: pan.x, origY: pan.y };
  };

  const onStagePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (splitDragRef.current && stageRef.current) {
      const rect = stageRef.current.getBoundingClientRect();
      const pct = ((e.clientX - rect.left) / Math.max(1, rect.width)) * 100;
      setSplitPct(Math.max(0, Math.min(100, pct)));
      return;
    }
    const drag = panDragRef.current;
    if (!drag) return;
    setPan({ x: drag.origX + (e.clientX - drag.startX), y: drag.origY + (e.clientY - drag.startY) });
  };

  const onStagePointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    panDragRef.current = null;
    splitDragRef.current = false;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const resetView = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  const presetMeta = getTracePreset(opts.preset);
  const logoPresets = TRACE_PRESETS.filter((p) => p.category === "logos");
  const illuPresets = TRACE_PRESETS.filter((p) => p.category === "illustrations");

  const aspectW = preview?.width ?? image?.width ?? 1;
  const aspectH = preview?.height ?? image?.height ?? 1;
  const isColorLike = opts.mode === "color" || opts.mode === "grayscale";
  const isBwLike = opts.mode === "bw" || opts.mode === "silhouette";

  const renderVectorSvg = (outlinesOnly: boolean) => (
    <svg
      className={outlinesOnly ? "trace-svg outlines" : "trace-svg"}
      viewBox={`0 0 ${aspectW} ${aspectH}`}
      preserveAspectRatio="xMidYMid meet"
    >
      {parsedPaths.map((p, idx) => (
        <path
          key={idx}
          d={p.d}
          fill={outlinesOnly ? "none" : p.fill}
          fillOpacity={outlinesOnly ? undefined : p.opacity}
          stroke={outlinesOnly ? "var(--accent)" : "none"}
          strokeWidth={outlinesOnly ? 1.1 : undefined}
          vectorEffect={outlinesOnly ? "non-scaling-stroke" : undefined}
        />
      ))}
    </svg>
  );

  return (
    <Dialog
      title="Calco de imagen"
      className="trace-dlg"
      onCancel={() => flows.dismiss()}
      onDefault={() => void apply()}
      canDefault={!committing && preview !== null}
      footer={
        <div className="trace-footer">
          <button type="button" className="btn" onClick={resetCurrentPreset} disabled={committing}>
            Restablecer
          </button>
          <div className="trace-footer-right">
            <button type="button" className="btn" onClick={() => flows.dismiss()} disabled={committing}>
              Cancelar
            </button>
            <button
              type="button"
              className="btn pri"
              disabled={committing || preview === null || !image}
              onClick={() => void apply()}
            >
              {committing ? "Expandiendo…" : "Expandir trazado"}
            </button>
          </div>
        </div>
      }
    >
      {!image ? (
        <div className="trace-empty">Seleccioná una imagen para vectorizar.</div>
      ) : (
        <div className="trace-layout">
          {/* Left: interactive preview */}
          <div className="trace-preview-pane">
            <div className="trace-preview-bar">
              <div className="seg-group trace-view-seg" role="group" aria-label="Vista previa">
                {VIEW_MODES.map(([m, label]) => (
                  <button
                    key={m}
                    type="button"
                    className="seg-btn"
                    aria-pressed={viewMode === m}
                    onClick={() => setViewMode(m)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="trace-zoom-controls">
                <button
                  type="button"
                  className="btn trace-zbtn"
                  title="Alejar"
                  onClick={() => setZoom((z) => Math.max(0.25, Number((z / 1.25).toFixed(3))))}
                >
                  −
                </button>
                <button type="button" className="btn trace-zbtn trace-zpct" title="Restablecer vista" onClick={resetView}>
                  {`${Math.round(zoom * 100)}%`}
                </button>
                <button
                  type="button"
                  className="btn trace-zbtn"
                  title="Acercar"
                  onClick={() => setZoom((z) => Math.min(8, Number((z * 1.25).toFixed(3))))}
                >
                  +
                </button>
              </div>
            </div>

            <div
              ref={stageRef}
              className="trace-stage"
              onWheel={onStageWheel}
              onPointerDown={onStagePointerDown}
              onPointerMove={onStagePointerMove}
              onPointerUp={onStagePointerUp}
              onPointerCancel={onStagePointerUp}
            >
              <div
                className="trace-stage-content"
                style={{
                  transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                  aspectRatio: `${aspectW} / ${aspectH}`,
                }}
              >
                {viewMode === "original" && originalUrl && (
                  <img className="trace-img" src={originalUrl} alt={image.name ?? "Imagen original"} draggable={false} />
                )}
                {viewMode === "result" && preview && renderVectorSvg(false)}
                {viewMode === "outlines" && preview && renderVectorSvg(true)}
                {viewMode === "split" && (
                  <>
                    <div className="trace-split-layer">
                      {preview ? renderVectorSvg(false) : null}
                    </div>
                    {originalUrl && (
                      <div
                        className="trace-split-layer trace-split-orig"
                        style={{ clipPath: `inset(0 ${100 - splitPct}% 0 0)` }}
                      >
                        <img className="trace-img" src={originalUrl} alt="Original" draggable={false} />
                      </div>
                    )}
                  </>
                )}
              </div>

              {viewMode === "split" && (
                <div
                  className="trace-split-handle"
                  style={{ left: `${splitPct}%` }}
                  role="slider"
                  aria-label="Comparar original y calco"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(splitPct)}
                  tabIndex={0}
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    splitDragRef.current = true;
                    stageRef.current?.setPointerCapture(e.pointerId);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "ArrowLeft") setSplitPct((p) => Math.max(0, p - 5));
                    else if (e.key === "ArrowRight") setSplitPct((p) => Math.min(100, p + 5));
                  }}
                >
                  <span className="trace-split-knob" aria-hidden="true">↔</span>
                </div>
              )}

              {loading && <div className="trace-badge">Calculando…</div>}
            </div>

            {error && <div className="trace-error" role="alert">{error}</div>}

            <div className="trace-stats-bar">
              {preview ? (
                <>
                  <div className="trace-stats-nums">
                    <span><strong>{preview.stats.pathCount}</strong> trazados</span>
                    <span>·</span>
                    <span><strong>{preview.stats.pointCount}</strong> nodos</span>
                    <span>·</span>
                    <span><strong>{preview.stats.colors.length}</strong> colores</span>
                    <span>·</span>
                    <span>{`${preview.stats.durationMs} ms`}</span>
                  </div>
                  {preview.stats.colors.length > 0 && (
                    <div className="trace-swatches" aria-label="Paleta detectada">
                      {preview.stats.colors.slice(0, 14).map((hex) => (
                        <span key={hex} className="trace-swatch" style={{ background: hex }} title={hex.toUpperCase()} />
                      ))}
                      {preview.stats.colors.length > 14 && (
                        <span className="trace-swatch-more">{`+${preview.stats.colors.length - 14}`}</span>
                      )}
                    </div>
                  )}
                </>
              ) : (
                <span className="trace-stats-nums">Preparando vista previa…</span>
              )}
            </div>
          </div>

          {/* Right: controls */}
          <div className="trace-controls">
            <div className="trace-section">
              <label className="lbl">
                Preajuste
                <select
                  className="trace-select"
                  aria-label="Preajuste"
                  value={opts.preset}
                  onChange={(e) => selectPreset(e.currentTarget.value as TracePresetId)}
                >
                  <optgroup label="Logos y gráficos">
                    {logoPresets.map((p) => (
                      <option key={p.id} value={p.id}>{p.label}</option>
                    ))}
                  </optgroup>
                  <optgroup label="Ilustraciones y detalle">
                    {illuPresets.map((p) => (
                      <option key={p.id} value={p.id}>{p.label}</option>
                    ))}
                  </optgroup>
                </select>
              </label>
              <div className="hint">{presetMeta.description}</div>
            </div>

            <div className="trace-section">
              <div className="trace-section-title">Modo</div>
              <div className="seg-group trace-mode-seg" role="group" aria-label="Modo de color">
                {MODES.map(([m, label]) => (
                  <button
                    key={m}
                    type="button"
                    className="seg-btn"
                    aria-pressed={opts.mode === m}
                    onClick={() => patch({ mode: m })}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {isColorLike && (
                <>
                  <div className="trace-inline-row">
                    <label className="trace-check">
                      <input
                        type="checkbox"
                        checked={opts.maxColors === null}
                        onChange={(e) => patch({ maxColors: e.currentTarget.checked ? null : opts.mode === "grayscale" ? 8 : 6 })}
                      />
                      <span>Colores automáticos</span>
                    </label>
                  </div>
                  {opts.maxColors !== null ? (
                    <SliderRow
                      label="Colores"
                      value={opts.maxColors}
                      min={2}
                      max={64}
                      onChange={(v) => patch({ maxColors: v })}
                    />
                  ) : (
                    <SliderRow
                      label="Precisión de color"
                      value={opts.colorPrecision}
                      min={1}
                      max={8}
                      title="Bits significativos por canal RGB (mayor = más matices)"
                      onChange={(v) => patch({ colorPrecision: v })}
                    />
                  )}
                </>
              )}

              {isBwLike && (
                <>
                  <SliderRow
                    label="Umbral"
                    value={opts.binaryThreshold}
                    min={1}
                    max={254}
                    disabled={opts.mode === "bw" && opts.adaptive}
                    onChange={(v) => patch({ binaryThreshold: v })}
                  />
                  {opts.mode === "bw" && (
                    <label className="trace-check">
                      <input
                        type="checkbox"
                        checked={opts.adaptive}
                        onChange={(e) => patch({ adaptive: e.currentTarget.checked })}
                      />
                      <span>Umbral adaptativo (iluminación desigual)</span>
                    </label>
                  )}
                  {opts.mode === "silhouette" && (
                    <div className="hint">En PNG transparentes usa el canal alfa automáticamente.</div>
                  )}
                </>
              )}
            </div>

            <div className="trace-section">
              <div className="trace-section-title">Curvas y limpieza</div>
              <SliderRow
                label="Suavizado"
                value={opts.simplify}
                min={0}
                max={5}
                step={0.1}
                unit=" px"
                title="Simplifica curvas para reducir nodos sin perder la forma"
                onChange={(v) => patch({ simplify: v })}
              />
              <SliderRow
                label="Ruido (motas)"
                value={opts.filterSpeckle}
                min={0}
                max={64}
                unit=" px²"
                title="Descarta manchas pequeñas menores a esta área"
                onChange={(v) => patch({ filterSpeckle: v })}
              />
              <SliderRow
                label="Esquinas"
                value={opts.cornerThreshold}
                min={0}
                max={180}
                unit="°"
                title="Ángulo mínimo para mantener vértices en punta"
                onChange={(v) => patch({ cornerThreshold: v })}
              />
            </div>

            <div className="trace-section">
              <div className="trace-section-title">Salida</div>
              <label className="trace-check">
                <input
                  type="checkbox"
                  checked={opts.ignoreWhite}
                  onChange={(e) => patch({ ignoreWhite: e.currentTarget.checked })}
                />
                <span>Ignorar blanco (quitar fondo)</span>
              </label>
              <label className="trace-check">
                <input
                  type="checkbox"
                  checked={opts.groupByColor}
                  onChange={(e) => patch({ groupByColor: e.currentTarget.checked })}
                />
                <span>Agrupar trazados por color</span>
              </label>
              <div className="trace-sub-label">Imagen original al expandir</div>
              <div className="seg-group" role="group" aria-label="Imagen original">
                {SOURCE_ACTIONS.map(([act, label]) => (
                  <button
                    key={act}
                    type="button"
                    className="seg-btn"
                    aria-pressed={opts.sourceAction === act}
                    onClick={() => patch({ sourceAction: act })}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <details className="trace-advanced">
              <summary>Opciones avanzadas</summary>
              <div className="trace-advanced-body">
                {isColorLike && (
                  <>
                    <div className="trace-sub-label">Método de capas</div>
                    <div className="seg-group" role="group" aria-label="Método de capas">
                      {(
                        [
                          ["stacked", "Apilado"],
                          ["cutout", "Recortado"],
                        ] as [TraceHierarchical, string][]
                      ).map(([h, label]) => (
                        <button
                          key={h}
                          type="button"
                          className="seg-btn"
                          aria-pressed={opts.hierarchical === h}
                          onClick={() => patch({ hierarchical: h })}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </>
                )}

                {opts.mode === "color" && (
                  <>
                    <div className="trace-sub-label">Segmentación</div>
                    <div className="seg-group" role="group" aria-label="Segmentación">
                      <button
                        type="button"
                        className="seg-btn"
                        aria-pressed={opts.clustering === "color-cluster"}
                        onClick={() => patch({ clustering: "color-cluster" })}
                      >
                        Clúster de color
                      </button>
                      <button
                        type="button"
                        className="seg-btn"
                        aria-pressed={opts.clustering === "watershed"}
                        onClick={() => patch({ clustering: "watershed" })}
                      >
                        Watershed
                      </button>
                    </div>
                    {opts.clustering === "watershed" && (
                      <SliderRow
                        label="Detalle watershed"
                        value={opts.watershedDetail}
                        min={16}
                        max={512}
                        step={8}
                        onChange={(v) => patch({ watershedDetail: v })}
                      />
                    )}
                  </>
                )}

                <div className="trace-sub-label">Geometría de trazados</div>
                <div className="seg-group" role="group" aria-label="Geometría">
                  {(
                    [
                      ["spline", "Curvas"],
                      ["polygon", "Polígonos"],
                      ["pixel", "Píxeles"],
                    ] as [TraceCurveMode, string][]
                  ).map(([cm, label]) => (
                    <button
                      key={cm}
                      type="button"
                      className="seg-btn"
                      aria-pressed={opts.curveMode === cm}
                      onClick={() => patch({ curveMode: cm })}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                {isColorLike && (
                  <SliderRow
                    label="Diferencia entre capas"
                    value={opts.layerDifference}
                    min={0}
                    max={128}
                    onChange={(v) => patch({ layerDifference: v })}
                  />
                )}
                <SliderRow
                  label="Largo mín. segmento"
                  value={opts.lengthThreshold}
                  min={0.5}
                  max={12}
                  step={0.5}
                  unit=" px"
                  onChange={(v) => patch({ lengthThreshold: v })}
                />
                <SliderRow
                  label="Empalme de curvas"
                  value={opts.spliceThreshold}
                  min={0}
                  max={180}
                  unit="°"
                  onChange={(v) => patch({ spliceThreshold: v })}
                />
                {opts.ignoreWhite && (
                  <SliderRow
                    label="Umbral de blanco"
                    value={opts.ignoreWhiteThreshold}
                    min={200}
                    max={255}
                    onChange={(v) => patch({ ignoreWhiteThreshold: v })}
                  />
                )}

                <label className="lbl">
                  Resolución máxima de calco
                  <select
                    className="trace-select"
                    value={opts.maxDimension}
                    onChange={(e) => patch({ maxDimension: Number(e.currentTarget.value) })}
                  >
                    {MAX_DIMS.map((d) => (
                      <option key={d} value={d}>{`${d} px`}</option>
                    ))}
                  </select>
                </label>
              </div>
            </details>
          </div>
        </div>
      )}
    </Dialog>
  );
}
