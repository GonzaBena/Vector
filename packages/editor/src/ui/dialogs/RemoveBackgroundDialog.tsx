import {
  applyRefinedAlphaMask,
  computeOpaqueBounds,
  detectBackgroundColor,
  encodeBase64,
  findNode,
  removeBackgroundByColor,
  type ImageNode,
  type PixelBounds,
  type RgbSample,
} from "@vector/core";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
} from "react";
import type { FileFlows } from "../../actions/file";
import { useDocSnapshot, useDocStore } from "../../doc/store-context";
import { runAiBackgroundMask, type AiBgProgress, type AiBgQuality } from "../../edit/remove-bg-ai";
import type { Selection } from "../../edit/selection";
import { fetchAsset } from "../../net/api";
import { Dialog } from "./Dialog";

type Method = "ai" | "color";
type ColorScope = "contiguous" | "global";
type ViewMode = "result" | "original" | "split";
type Backdrop = "checker" | "light" | "dark";
type SourceAction = "replace" | "hideOriginal" | "duplicateAbove";

type DecodedSource = {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  blob: Blob;
  originalUrl: string;
  detectedBg: RgbSample;
};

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

function rgbToHex(c: RgbSample): string {
  const h = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
  return `#${h(c.r)}${h(c.g)}${h(c.b)}`.toUpperCase();
}

function rgbaToCanvasBlob(rgba: Uint8ClampedArray, width: number, height: number, crop?: PixelBounds | null): Promise<Blob> {
  const full = document.createElement("canvas");
  full.width = width;
  full.height = height;
  const fctx = full.getContext("2d");
  if (!fctx) return Promise.reject(new Error("Sin contexto 2D"));
  const img = fctx.createImageData(width, height);
  img.data.set(rgba);
  fctx.putImageData(img, 0, 0);

  let target = full;
  if (crop && (crop.x > 0 || crop.y > 0 || crop.width < width || crop.height < height)) {
    const cropped = document.createElement("canvas");
    cropped.width = crop.width;
    cropped.height = crop.height;
    const cctx = cropped.getContext("2d");
    if (!cctx) return Promise.reject(new Error("Sin contexto 2D"));
    cctx.drawImage(full, crop.x, crop.y, crop.width, crop.height, 0, 0, crop.width, crop.height);
    target = cropped;
  }

  return new Promise<Blob>((resolve, reject) => {
    target.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("No se pudo codificar la imagen PNG"));
    }, "image/png");
  });
}

/**
 * Imagen › Quitar fondo…: hybrid background removal dialog combining local ONNX/WASM AI
 * segmentation (`@imgly/background-removal`) and instant color/flood-fill keying, plus shared
 * edge refinement (feather, choke, color decontamination) and optional transparency auto-crop.
 */
export function RemoveBackgroundDialog({ flows, selection }: { flows: FileFlows; selection: Selection }) {
  const store = useDocStore();
  const { document: doc, path: docPath } = useDocSnapshot();
  const [nodeId] = useState<string | null>(() => selection.ids[0] ?? null);
  const image: ImageNode | null = useMemo(() => {
    if (!doc || !nodeId) return null;
    const found = findNode(doc, nodeId)?.node;
    return found?.type === "image" ? found : null;
  }, [doc, nodeId]);

  const [source, setSource] = useState<DecodedSource | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [method, setMethod] = useState<Method>("ai");
  const [aiQuality, setAiQuality] = useState<AiBgQuality>("fast");
  const [aiMask, setAiMask] = useState<Uint8ClampedArray | null>(null);
  const [aiRunning, setAiRunning] = useState(false);
  const [aiProgress, setAiProgress] = useState<AiBgProgress | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);

  const [targetColor, setTargetColor] = useState<RgbSample>({ r: 255, g: 255, b: 255 });
  const [colorScope, setColorScope] = useState<ColorScope>("contiguous");
  const [tolerance, setTolerance] = useState(22);

  const [feather, setFeather] = useState(0);
  const [choke, setChoke] = useState(0);
  const [decontaminate, setDecontaminate] = useState(true);
  const [autoCrop, setAutoCrop] = useState(true);
  const [sourceAction, setSourceAction] = useState<SourceAction>("replace");

  const [viewMode, setViewMode] = useState<ViewMode>("result");
  const [backdrop, setBackdrop] = useState<Backdrop>("checker");
  const [splitPct, setSplitPct] = useState(50);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [committing, setCommitting] = useState(false);

  const aiRunIdRef = useRef(0);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const previewImgRef = useRef<HTMLImageElement | null>(null);
  const panDragRef = useRef<{ startX: number; startY: number; origX: number; origY: number; moved: boolean } | null>(null);
  const splitDragRef = useRef(false);

  // Load and decode the source image asset once.
  useEffect(() => {
    if (!docPath || !doc || !image) return;
    let cancelled = false;
    let objectUrl: string | null = null;
    setLoadError(null);
    setSource(null);
    setAiMask(null);

    const mime = doc.assets[image.asset]?.mime ?? "image/png";
    void fetchAsset(docPath, image.asset)
      .then(async (bytes) => {
        if (cancelled) return;
        const blob = new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mime });
        objectUrl = URL.createObjectURL(blob);
        const bitmap = await createImageBitmap(blob);
        try {
          const width = bitmap.width;
          const height = bitmap.height;
          const canvas = document.createElement("canvas");
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext("2d", { willReadFrequently: true });
          if (!ctx) throw new Error("No se pudo leer los píxeles de la imagen");
          ctx.drawImage(bitmap, 0, 0);
          const rgba = ctx.getImageData(0, 0, width, height).data;
          const detectedBg = detectBackgroundColor(rgba, width, height);
          if (cancelled) return;
          setTargetColor(detectedBg);
          setSource({ rgba: new Uint8ClampedArray(rgba), width, height, blob, originalUrl: objectUrl, detectedBg });
        } finally {
          bitmap.close();
        }
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        setLoadError(e instanceof Error ? e.message : String(e));
      });

    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [docPath, doc, image]);

  // Trigger AI segmentation automatically when in AI mode and no mask exists for the chosen quality.
  const triggerAi = (src: DecodedSource, quality: AiBgQuality) => {
    const runId = ++aiRunIdRef.current;
    setAiRunning(true);
    setAiError(null);
    setAiProgress({ key: "init", current: 0, total: 100, pct: 0, label: "Preparando IA…" });
    void runAiBackgroundMask(src.blob, src.width, src.height, {
      quality,
      onProgress: (p) => {
        if (aiRunIdRef.current === runId) setAiProgress(p);
      },
    })
      .then((mask) => {
        if (aiRunIdRef.current !== runId) return;
        setAiMask(mask);
        setAiRunning(false);
        setAiProgress(null);
      })
      .catch((e: unknown) => {
        if (aiRunIdRef.current !== runId) return;
        setAiRunning(false);
        setAiProgress(null);
        const msg = e instanceof Error ? e.message : String(e);
        setAiError(`No se pudo ejecutar la IA local (${msg}). Podés usar el modo «Por color» sin conexión.`);
      });
  };

  useEffect(() => {
    if (!source || method !== "ai") return;
    triggerAi(source, aiQuality);
    // Cancel stale runs on unmount or change.
    return () => {
      aiRunIdRef.current++;
    };
  }, [source, method, aiQuality]);

  // Compute raw alpha mask for the active method.
  const activeMask = useMemo(() => {
    if (!source) return null;
    if (method === "ai") return aiMask;
    return removeBackgroundByColor(source.rgba, source.width, source.height, {
      targetColor,
      mode: colorScope,
      tolerance,
    });
  }, [source, method, aiMask, targetColor, colorScope, tolerance]);

  // Apply shared edge refinement (choke, feather, color decontamination) & compute bounds/stats.
  const processed = useMemo(() => {
    if (!source || !activeMask) return null;
    const rgba = applyRefinedAlphaMask(source.rgba, activeMask, source.width, source.height, {
      feather,
      choke,
      decontaminate,
      bgColor: method === "color" ? targetColor : source.detectedBg,
    });
    const crop = computeOpaqueBounds(rgba, source.width, source.height);
    let removed = 0;
    const total = source.width * source.height;
    for (let i = 0; i < total; i++) if (rgba[i * 4 + 3]! < 128) removed++;
    return {
      rgba,
      crop,
      removedPct: total > 0 ? Math.round((removed / total) * 100) : 0,
    };
  }, [source, activeMask, feather, choke, decontaminate, method, targetColor]);

  // Render preview data URL for the processed RGBA buffer.
  const [resultUrl, setResultUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!source || !processed) {
      setResultUrl(null);
      return;
    }
    const canvas = document.createElement("canvas");
    canvas.width = source.width;
    canvas.height = source.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const img = ctx.createImageData(source.width, source.height);
    img.data.set(processed.rgba);
    ctx.putImageData(img, 0, 0);
    setResultUrl(canvas.toDataURL("image/png"));
  }, [source, processed]);

  const apply = async () => {
    if (!nodeId || !source || !processed || committing) return;
    setCommitting(true);
    setLoadError(null);
    try {
      const cropBounds = autoCrop && processed.crop ? processed.crop : null;
      const pngBlob = await rgbaToCanvasBlob(processed.rgba, source.width, source.height, cropBounds);
      const bytes = new Uint8Array(await pngBlob.arrayBuffer());
      const crop =
        cropBounds &&
        (cropBounds.x > 0 ||
          cropBounds.y > 0 ||
          cropBounds.width < source.width ||
          cropBounds.height < source.height)
          ? {
              x: cropBounds.x / source.width,
              y: cropBounds.y / source.height,
              width: cropBounds.width / source.width,
              height: cropBounds.height / source.height,
            }
          : undefined;
      const res = await store.op<{ ids?: string[] }>({
        op: "replaceImageAsset",
        nodeId,
        imageData: encodeBase64(bytes),
        sourceAction,
        ...(crop ? { crop } : {}),
        label: "Quitar fondo",
      });
      if (res.ids && res.ids.length > 0) selection.set(res.ids);
      flows.dismiss();
    } catch (e: unknown) {
      setCommitting(false);
      setLoadError(e instanceof Error ? e.message : String(e));
    }
  };

  const reset = () => {
    setFeather(0);
    setChoke(0);
    setDecontaminate(true);
    setTolerance(22);
    setColorScope("contiguous");
    if (source) setTargetColor(source.detectedBg);
  };

  const sampleColorAtEvent = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!source || method !== "color") return;
    const imgEl = previewImgRef.current;
    if (!imgEl) return;
    const rect = imgEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    // Account for object-fit: contain letterboxing inside imgEl
    const imgRatio = source.width / source.height;
    const boxRatio = rect.width / rect.height;
    let drawW = rect.width;
    let drawH = rect.height;
    let offsetX = 0;
    let offsetY = 0;
    if (imgRatio > boxRatio) {
      drawH = rect.width / imgRatio;
      offsetY = (rect.height - drawH) / 2;
    } else {
      drawW = rect.height * imgRatio;
      offsetX = (rect.width - drawW) / 2;
    }
    const rx = (e.clientX - rect.left - offsetX) / drawW;
    const ry = (e.clientY - rect.top - offsetY) / drawH;
    if (rx < 0 || rx > 1 || ry < 0 || ry > 1) return;
    const px = Math.min(source.width - 1, Math.max(0, Math.floor(rx * source.width)));
    const py = Math.min(source.height - 1, Math.max(0, Math.floor(ry * source.height)));
    const idx = (py * source.width + px) * 4;
    setTargetColor({ r: source.rgba[idx]!, g: source.rgba[idx + 1]!, b: source.rgba[idx + 2]! });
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
    panDragRef.current = { startX: e.clientX, startY: e.clientY, origX: pan.x, origY: pan.y, moved: false };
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
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (Math.hypot(dx, dy) > 4) drag.moved = true;
    if (drag.moved) setPan({ x: drag.origX + dx, y: drag.origY + dy });
  };

  const onStagePointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = panDragRef.current;
    panDragRef.current = null;
    splitDragRef.current = false;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (drag && !drag.moved && method === "color") {
      sampleColorAtEvent(e);
    }
  };

  const aspectW = source?.width ?? image?.width ?? 1;
  const aspectH = source?.height ?? image?.height ?? 1;
  const displayError = loadError ?? aiError;

  return (
    <Dialog
      title="Quitar fondo"
      className="trace-dlg rbg-dlg"
      onCancel={() => flows.dismiss()}
      onDefault={() => void apply()}
      canDefault={!committing && !aiRunning && processed !== null}
      footer={
        <div className="trace-footer">
          <button type="button" className="btn" onClick={reset} disabled={committing}>
            Restablecer
          </button>
          <div className="trace-footer-right">
            <button type="button" className="btn" onClick={() => flows.dismiss()} disabled={committing}>
              Cancelar
            </button>
            <button
              type="button"
              className="btn pri"
              disabled={committing || aiRunning || processed === null || !image}
              onClick={() => void apply()}
            >
              {committing ? "Aplicando…" : "Aplicar"}
            </button>
          </div>
        </div>
      }
    >
      {!image ? (
        <div className="trace-empty">Seleccioná una imagen para quitarle el fondo.</div>
      ) : (
        <div className="trace-layout">
          {/* Left: interactive preview */}
          <div className="trace-preview-pane">
            <div className="trace-preview-bar">
              <div className="seg-group trace-view-seg" role="group" aria-label="Vista previa">
                {(
                  [
                    ["result", "Resultado"],
                    ["original", "Original"],
                    ["split", "Dividido"],
                  ] as [ViewMode, string][]
                ).map(([m, label]) => (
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
              <div className="seg-group" role="group" aria-label="Fondo de inspección">
                {(
                  [
                    ["checker", "Damero"],
                    ["light", "Claro"],
                    ["dark", "Oscuro"],
                  ] as [Backdrop, string][]
                ).map(([b, label]) => (
                  <button
                    key={b}
                    type="button"
                    className="seg-btn"
                    aria-pressed={backdrop === b}
                    onClick={() => setBackdrop(b)}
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
                <button
                  type="button"
                  className="btn trace-zbtn trace-zpct"
                  title="Restablecer vista"
                  onClick={() => {
                    setZoom(1);
                    setPan({ x: 0, y: 0 });
                  }}
                >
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
              className={`trace-stage rbg-stage-${backdrop}${method === "color" ? " is-eyedropper" : ""}`}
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
                {viewMode === "original" && source && (
                  <img
                    ref={previewImgRef}
                    className="trace-img"
                    src={source.originalUrl}
                    alt={image.name ?? "Imagen original"}
                    draggable={false}
                  />
                )}
                {viewMode === "result" && (resultUrl ?? source?.originalUrl) && (
                  <img
                    ref={previewImgRef}
                    className="trace-img"
                    src={resultUrl ?? source!.originalUrl}
                    alt="Resultado sin fondo"
                    draggable={false}
                  />
                )}
                {viewMode === "split" && source && (
                  <>
                    <div className="trace-split-layer">
                      <img
                        ref={previewImgRef}
                        className="trace-img"
                        src={resultUrl ?? source.originalUrl}
                        alt="Sin fondo"
                        draggable={false}
                      />
                    </div>
                    <div
                      className="trace-split-layer trace-split-orig"
                      style={{ clipPath: `inset(0 ${100 - splitPct}% 0 0)` }}
                    >
                      <img className="trace-img" src={source.originalUrl} alt="Original" draggable={false} />
                    </div>
                  </>
                )}
              </div>

              {viewMode === "split" && (
                <div
                  className="trace-split-handle"
                  style={{ left: `${splitPct}%` }}
                  role="slider"
                  aria-label="Comparar original y sin fondo"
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

              {aiRunning && (
                <div className="rbg-progress-overlay" role="status">
                  <div className="rbg-progress-label">
                    {aiProgress ? `${aiProgress.label}${aiProgress.pct > 0 ? ` ${aiProgress.pct}%` : ""}` : "Procesando con IA…"}
                  </div>
                  <div className="rbg-progress-track">
                    <div className="rbg-progress-fill" style={{ width: `${Math.max(8, aiProgress?.pct ?? 15)}%` }} />
                  </div>
                </div>
              )}
            </div>

            {displayError && (
              <div className="trace-error" role="alert">
                {displayError}
              </div>
            )}

            <div className="trace-stats-bar">
              {source && processed ? (
                <div className="trace-stats-nums">
                  <span>
                    Original: <strong>{`${source.width} × ${source.height} px`}</strong>
                  </span>
                  {autoCrop && processed.crop && (
                    <>
                      <span>·</span>
                      <span>
                        Recortada: <strong>{`${processed.crop.width} × ${processed.crop.height} px`}</strong>
                      </span>
                    </>
                  )}
                  <span>·</span>
                  <span>
                    Fondo quitado: <strong>{`${processed.removedPct}%`}</strong>
                  </span>
                </div>
              ) : (
                <span className="trace-stats-nums">
                  {aiRunning ? "Analizando sujeto con IA local…" : "Cargando imagen…"}
                </span>
              )}
            </div>
          </div>

          {/* Right: controls */}
          <div className="trace-controls">
            <div className="trace-section">
              <div className="trace-section-title">Método</div>
              <div className="seg-group" role="group" aria-label="Método de eliminación">
                <button
                  type="button"
                  className="seg-btn"
                  aria-pressed={method === "ai"}
                  onClick={() => setMethod("ai")}
                >
                  Automático (IA)
                </button>
                <button
                  type="button"
                  className="seg-btn"
                  aria-pressed={method === "color"}
                  onClick={() => setMethod("color")}
                >
                  Por color
                </button>
              </div>

              {method === "ai" ? (
                <>
                  <div className="trace-sub-label">Calidad del modelo local</div>
                  <div className="seg-group" role="group" aria-label="Calidad IA">
                    <button
                      type="button"
                      className="seg-btn"
                      aria-pressed={aiQuality === "fast"}
                      disabled={aiRunning}
                      onClick={() => setAiQuality("fast")}
                    >
                      Rápido
                    </button>
                    <button
                      type="button"
                      className="seg-btn"
                      aria-pressed={aiQuality === "precise"}
                      disabled={aiRunning}
                      onClick={() => setAiQuality("precise")}
                    >
                      Preciso
                    </button>
                  </div>
                  <div className="hint">
                    Corre 100% local en tu navegador (ONNX/WASM). El modelo se descarga una vez y queda en caché offline.
                  </div>
                  {source && (
                    <button
                      type="button"
                      className="btn prop-full-btn"
                      disabled={aiRunning}
                      onClick={() => triggerAi(source, aiQuality)}
                    >
                      {aiRunning ? "Segmentando…" : "Recalcular con IA"}
                    </button>
                  )}
                </>
              ) : (
                <>
                  <div className="rbg-color-pick">
                    <span className="rbg-swatch" style={{ background: rgbToHex(targetColor) }} />
                    <span className="rbg-hex">{rgbToHex(targetColor)}</span>
                    <button
                      type="button"
                      className="btn"
                      disabled={!source}
                      onClick={() => source && setTargetColor(source.detectedBg)}
                    >
                      Autodetectar
                    </button>
                  </div>
                  <div className="hint">Hacé clic en el fondo de la vista previa para elegir el color exacto.</div>

                  <div className="trace-sub-label">Alcance</div>
                  <div className="seg-group" role="group" aria-label="Alcance del color">
                    <button
                      type="button"
                      className="seg-btn"
                      aria-pressed={colorScope === "contiguous"}
                      onClick={() => setColorScope("contiguous")}
                    >
                      Desde bordes
                    </button>
                    <button
                      type="button"
                      className="seg-btn"
                      aria-pressed={colorScope === "global"}
                      onClick={() => setColorScope("global")}
                    >
                      Todo el color
                    </button>
                  </div>

                  <SliderRow
                    label="Tolerancia"
                    value={tolerance}
                    min={0}
                    max={80}
                    step={1}
                    onChange={setTolerance}
                  />
                </>
              )}
            </div>

            <div className="trace-section">
              <div className="trace-section-title">Refinamiento de borde</div>
              <SliderRow
                label="Contraer / Expandir"
                value={choke}
                min={-5}
                max={5}
                step={0.5}
                unit=" px"
                title="Valores negativos recortan halos blancos en el borde"
                onChange={setChoke}
              />
              <SliderRow
                label="Suavizado (feather)"
                value={feather}
                min={0}
                max={6}
                step={0.5}
                unit=" px"
                onChange={setFeather}
              />
              <label className="trace-check">
                <input
                  type="checkbox"
                  checked={decontaminate}
                  onChange={(e) => setDecontaminate(e.currentTarget.checked)}
                />
                <span>Eliminar halo de color en bordes</span>
              </label>
            </div>

            <div className="trace-section">
              <div className="trace-section-title">Salida</div>
              <label className="trace-check">
                <input
                  type="checkbox"
                  checked={autoCrop}
                  onChange={(e) => setAutoCrop(e.currentTarget.checked)}
                />
                <span>Recortar transparencia sobrante</span>
              </label>
              <div className="trace-sub-label">Imagen original</div>
              <div className="seg-group" role="group" aria-label="Imagen original">
                {(
                  [
                    ["replace", "Reemplazar"],
                    ["hideOriginal", "Ocultar"],
                    ["duplicateAbove", "Conservar"],
                  ] as [SourceAction, string][]
                ).map(([act, label]) => (
                  <button
                    key={act}
                    type="button"
                    className="seg-btn"
                    aria-pressed={sourceAction === act}
                    onClick={() => setSourceAction(act)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </Dialog>
  );
}
