import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type PointerEvent as ReactPointerEvent } from "react";
import { cmyk, convertColor, rgb, toCssColor, type CmykColor, type Color, type RgbColor } from "@vector/core";
import { useDocSnapshot, useDocStore } from "../doc/store-context";
import {
  applyPaintColor,
  applyPaintKind,
  clearPaintPreview,
  resolveCurrentPaint,
} from "../edit/paint-actions";
import type { Selection } from "../edit/selection";
import { useView, useViewSnapshot } from "../view/view-state";
import { hsvToRgb, NONE_BG, rgbToHsv } from "./ColorPicker";
import { formatHex, parseHex } from "./fields";
import { hslToRgb, rgbToHsl } from "./swatches-store";

type PickerShape = "wheel" | "rect" | "triangle";
type ValueModel = "rgb" | "hsl" | "cmyk";
type Hsv = { h: number; s: number; v: number };

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
const rgbOf = (c: Color): RgbColor => convertColor(c, "rgb") as RgbColor;
const cmykOf = (c: Color): CmykColor => convertColor(c, "cmyk") as CmykColor;

/** Geometry of the equilateral SV triangle inscribed inside a hue ring of inner radius `r`. */
function triangleVertices(cx: number, cy: number, r: number, hueDeg: number) {
  const a0 = (hueDeg * Math.PI) / 180;
  const a1 = a0 + (2 * Math.PI) / 3; // white
  const a2 = a0 + (4 * Math.PI) / 3; // black
  return {
    pure: { x: cx + r * Math.cos(a0), y: cy + r * Math.sin(a0) },
    white: { x: cx + r * Math.cos(a1), y: cy + r * Math.sin(a1) },
    black: { x: cx + r * Math.cos(a2), y: cy + r * Math.sin(a2) },
  };
}

/** Converts HSV (with H matching the apex angle) to a point inside the inscribed triangle. */
function svToTrianglePoint(cx: number, cy: number, r: number, { h, s, v }: Hsv) {
  const { pure, white, black } = triangleVertices(cx, cy, r, h);
  const wPure = s * v;
  const wWhite = (1 - s) * v;
  const wBlack = 1 - v;
  return {
    x: wPure * pure.x + wWhite * white.x + wBlack * black.x,
    y: wPure * pure.y + wWhite * white.y + wBlack * black.y,
  };
}

/** Converts a pointer position into clamped `(s, v)` inside the inscribed triangle. */
function trianglePointToSv(cx: number, cy: number, r: number, hueDeg: number, px: number, py: number): { s: number; v: number } {
  const { pure, white, black } = triangleVertices(cx, cy, r, hueDeg);
  const det = (white.y - black.y) * (pure.x - black.x) + (black.x - white.x) * (pure.y - black.y);
  let wPure = ((white.y - black.y) * (px - black.x) + (black.x - white.x) * (py - black.y)) / det;
  let wWhite = ((black.y - pure.y) * (px - black.x) + (pure.x - black.x) * (py - black.y)) / det;
  let wBlack = 1 - wPure - wWhite;
  // Clamp negative barycentric weights back onto the nearest triangle edge/vertex.
  wPure = Math.max(0, wPure);
  wWhite = Math.max(0, wWhite);
  wBlack = Math.max(0, wBlack);
  const sum = wPure + wWhite + wBlack || 1;
  wPure /= sum;
  wWhite /= sum;
  const v = clamp(wPure + wWhite, 0, 1);
  const s = v > 1e-6 ? clamp(wPure / v, 0, 1) : 0;
  return { s, v };
}

type Props = { selection: Selection };

/**
 * Dedicated dockable Color section:
 * - Synced to active Fill/Stroke (`view.paintTarget`)
 * - 3 visual pickers: Circular (wheel), Rectangular (SV square), Triangular (hue ring + SV triangle)
 * - Live editable values: HEX + RGB / HSL / CMYK sliders & inputs.
 */
export function ColorPanel({ selection }: Props) {
  const store = useDocStore();
  const view = useView();
  const { document: doc } = useDocSnapshot();
  const { paintTarget, activePaint } = useViewSnapshot();
  const ids = useSyncExternalStore(selection.onChange, () => selection.ids);

  const [pickerShape, setPickerShape] = useState<PickerShape>("wheel");
  const [valueModel, setValueModel] = useState<ValueModel>(() => (doc?.colorMode === "cmyk" ? "cmyk" : "rgb"));

  const resolved = useMemo(() => resolveCurrentPaint(doc, ids, activePaint), [doc, ids, activePaint]);
  const targetColor: Color | null =
    paintTarget === "fill"
      ? (resolved.fill ?? resolved.fillGradient?.stops[0]?.color ?? null)
      : (resolved.stroke?.color ?? null);

  const targetRgb: RgbColor = useMemo(
    () => (targetColor ? rgbOf(targetColor) : rgb(0, 0, 0)),
    [targetColor],
  );
  const targetKey = `${targetRgb.r},${targetRgb.g},${targetRgb.b}`;

  const [hsv, setHsv] = useState<Hsv>(() => rgbToHsv(targetRgb));
  const [hexDraft, setHexDraft] = useState<string>(() => formatHex(targetRgb));
  const draggingRef = useRef(false);

  useEffect(() => {
    if (draggingRef.current) return;
    setHsv((prev) => {
      const next = rgbToHsv(targetRgb);
      // Preserve hue when color is achromatic (black/white/gray) so the wheel/triangle doesn't jump to 0°.
      return next.s === 0 || next.v === 0 ? { h: prev.h, s: next.s, v: next.v } : next;
    });
    setHexDraft(formatHex(targetRgb));
  }, [targetKey, targetRgb]);

  const currentRgb = useMemo(() => {
    const c = hsvToRgb(hsv);
    return rgb(c.r, c.g, c.b);
  }, [hsv]);
  const currentHex = formatHex(currentRgb);
  const currentHsl = useMemo(() => rgbToHsl(currentRgb), [currentRgb]);
  const currentCmyk = useMemo(() => cmykOf(currentRgb), [currentRgb]);

  const previewColor = (c: Color) => {
    applyPaintColor(store, view, selection, paintTarget, c, { preview: true });
  };
  const commitColor = (c: Color) => {
    clearPaintPreview(store);
    applyPaintColor(store, view, selection, paintTarget, c);
  };

  const applyHsv = (next: Hsv, commit: boolean) => {
    setHsv(next);
    const { r, g, b } = hsvToRgb(next);
    const col = rgb(r, g, b);
    setHexDraft(formatHex(col));
    if (commit) commitColor(col);
    else previewColor(col);
  };

  const applyRgbChannels = (r: number, g: number, b: number, commit: boolean) => {
    const col = rgb(clamp(Math.round(r), 0, 255), clamp(Math.round(g), 0, 255), clamp(Math.round(b), 0, 255));
    const nextHsv = rgbToHsv(col);
    setHsv((prev) => (nextHsv.s === 0 || nextHsv.v === 0 ? { h: prev.h, s: nextHsv.s, v: nextHsv.v } : nextHsv));
    setHexDraft(formatHex(col));
    if (commit) commitColor(col);
    else previewColor(col);
  };

  const applyHslChannels = (h: number, s: number, l: number, commit: boolean) => {
    const { r, g, b } = hslToRgb({ h: clamp(h, 0, 360), s: clamp(s, 0, 100), l: clamp(l, 0, 100) });
    const col = rgb(r, g, b);
    setHsv({ ...rgbToHsv(col), h: ((h % 360) + 360) % 360 });
    setHexDraft(formatHex(col));
    if (commit) commitColor(col);
    else previewColor(col);
  };

  const applyCmykChannels = (c: number, m: number, y: number, k: number, commit: boolean) => {
    const col = cmyk(clamp(c, 0, 100), clamp(m, 0, 100), clamp(y, 0, 100), clamp(k, 0, 100));
    const asRgb = rgbOf(col);
    setHsv(rgbToHsv(asRgb));
    setHexDraft(formatHex(asRgb));
    if (commit) commitColor(col);
    else previewColor(col);
  };

  const commitHex = () => {
    const parsed = parseHex(hexDraft);
    if (!parsed) {
      setHexDraft(currentHex);
      return;
    }
    applyRgbChannels(parsed.r, parsed.g, parsed.b, true);
  };

  const isNone = paintTarget === "fill" ? resolved.fillKind === "none" : resolved.strokeKind === "none";

  return (
    <div className="color-panel" role="group" aria-label="Selector de color">
      <div className="color-panel-head">
        <div className="color-target-tabs" role="group" aria-label="Objetivo de color">
          <button
            type="button"
            className={`btn cp-tab${paintTarget === "fill" ? " active" : ""}`}
            aria-pressed={paintTarget === "fill"}
            onClick={() => view.setPaintTarget("fill")}
          >
            <span
              className="cp-dot"
              style={{
                background: resolved.fillKind === "none" ? NONE_BG : toCssColor(rgbOf(resolved.fill ?? resolved.fillGradient?.stops[0]?.color ?? rgb(255, 255, 255))),
              }}
            />
            Relleno
          </button>
          <button
            type="button"
            className={`btn cp-tab${paintTarget === "stroke" ? " active" : ""}`}
            aria-pressed={paintTarget === "stroke"}
            onClick={() => view.setPaintTarget("stroke")}
          >
            <span
              className="cp-dot cp-dot-stroke"
              style={{
                borderColor: resolved.stroke ? toCssColor(rgbOf(resolved.stroke.color)) : "#666",
                background: resolved.strokeKind === "none" ? NONE_BG : "transparent",
              }}
            />
            Trazo
          </button>
        </div>
        <button
          type="button"
          className={`btn cp-none-btn${isNone ? " active" : ""}`}
          title={`Quitar ${paintTarget === "fill" ? "relleno" : "trazo"} (/)`}
          aria-label={`Sin ${paintTarget === "fill" ? "relleno" : "trazo"}`}
          onClick={() => applyPaintKind(store, view, selection, paintTarget, "none")}
        >
          <span className="pk-swatch pk-none" />
        </button>
      </div>

      <div className="color-shape-tabs" role="tablist" aria-label="Tipo de selector">
        {([
          ["wheel", "Circular"],
          ["rect", "Rectangular"],
          ["triangle", "Triangular"],
        ] as const).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={pickerShape === id}
            className={`btn cp-mode-btn${pickerShape === id ? " active" : ""}`}
            onClick={() => setPickerShape(id)}
          >
            {label}
          </button>
        ))}
      </div>

      {pickerShape === "wheel" && (
        <WheelPicker
          hsv={hsv}
          onChange={(next, commit) => {
            draggingRef.current = !commit;
            applyHsv(next, commit);
          }}
        />
      )}
      {pickerShape === "rect" && (
        <RectPicker
          hsv={hsv}
          onChange={(next, commit) => {
            draggingRef.current = !commit;
            applyHsv(next, commit);
          }}
        />
      )}
      {pickerShape === "triangle" && (
        <TrianglePicker
          hsv={hsv}
          onChange={(next, commit) => {
            draggingRef.current = !commit;
            applyHsv(next, commit);
          }}
        />
      )}

      <div className="color-hex-row">
        <span
          className="color-live-chip"
          style={{ background: isNone ? NONE_BG : currentHex }}
          title={currentHex}
        />
        <label className="color-hex-label">
          <span>HEX</span>
          <input
            type="text"
            className="vin color-hex-input"
            aria-label="Color HEX"
            value={hexDraft}
            onChange={(e) => setHexDraft(e.currentTarget.value)}
            onBlur={commitHex}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                commitHex();
              } else if (e.key === "Escape") {
                setHexDraft(currentHex);
              }
            }}
          />
        </label>
      </div>

      <div className="color-model-tabs" role="tablist" aria-label="Espacio de valores">
        {([
          ["rgb", "RGB"],
          ["hsl", "HSL"],
          ["cmyk", "CMYK"],
        ] as const).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={valueModel === id}
            className={`btn cp-mode-btn${valueModel === id ? " active" : ""}`}
            onClick={() => setValueModel(id)}
          >
            {label}
          </button>
        ))}
      </div>

      {valueModel === "rgb" && (
        <div className="color-sliders" role="group" aria-label="Valores RGB">
          <ChannelSlider
            label="R"
            value={currentRgb.r}
            max={255}
            gradient={`linear-gradient(90deg, rgb(0,${currentRgb.g},${currentRgb.b}), rgb(255,${currentRgb.g},${currentRgb.b}))`}
            onChange={(v, commit) => applyRgbChannels(v, currentRgb.g, currentRgb.b, commit)}
          />
          <ChannelSlider
            label="G"
            value={currentRgb.g}
            max={255}
            gradient={`linear-gradient(90deg, rgb(${currentRgb.r},0,${currentRgb.b}), rgb(${currentRgb.r},255,${currentRgb.b}))`}
            onChange={(v, commit) => applyRgbChannels(currentRgb.r, v, currentRgb.b, commit)}
          />
          <ChannelSlider
            label="B"
            value={currentRgb.b}
            max={255}
            gradient={`linear-gradient(90deg, rgb(${currentRgb.r},${currentRgb.g},0), rgb(${currentRgb.r},${currentRgb.g},255))`}
            onChange={(v, commit) => applyRgbChannels(currentRgb.r, currentRgb.g, v, commit)}
          />
        </div>
      )}

      {valueModel === "hsl" && (
        <div className="color-sliders" role="group" aria-label="Valores HSL">
          <ChannelSlider
            label="H"
            unit="°"
            value={currentHsl.h}
            max={360}
            gradient="linear-gradient(90deg,#f00 0%,#ff0 17%,#0f0 33%,#0ff 50%,#00f 67%,#f0f 83%,#f00 100%)"
            onChange={(v, commit) => applyHslChannels(v, currentHsl.s, currentHsl.l, commit)}
          />
          <ChannelSlider
            label="S"
            unit="%"
            value={currentHsl.s}
            max={100}
            gradient={`linear-gradient(90deg, hsl(${currentHsl.h},0%,${currentHsl.l}%), hsl(${currentHsl.h},100%,${currentHsl.l}%))`}
            onChange={(v, commit) => applyHslChannels(currentHsl.h, v, currentHsl.l, commit)}
          />
          <ChannelSlider
            label="L"
            unit="%"
            value={currentHsl.l}
            max={100}
            gradient={`linear-gradient(90deg, #000, hsl(${currentHsl.h},${currentHsl.s}%,50%), #fff)`}
            onChange={(v, commit) => applyHslChannels(currentHsl.h, currentHsl.s, v, commit)}
          />
        </div>
      )}

      {valueModel === "cmyk" && (
        <div className="color-sliders" role="group" aria-label="Valores CMYK">
          <ChannelSlider
            label="C"
            unit="%"
            value={Math.round(currentCmyk.c)}
            max={100}
            gradient="linear-gradient(90deg, #fff, #00aeef)"
            onChange={(v, commit) => applyCmykChannels(v, currentCmyk.m, currentCmyk.y, currentCmyk.k, commit)}
          />
          <ChannelSlider
            label="M"
            unit="%"
            value={Math.round(currentCmyk.m)}
            max={100}
            gradient="linear-gradient(90deg, #fff, #ec008c)"
            onChange={(v, commit) => applyCmykChannels(currentCmyk.c, v, currentCmyk.y, currentCmyk.k, commit)}
          />
          <ChannelSlider
            label="Y"
            unit="%"
            value={Math.round(currentCmyk.y)}
            max={100}
            gradient="linear-gradient(90deg, #fff, #fff200)"
            onChange={(v, commit) => applyCmykChannels(currentCmyk.c, currentCmyk.m, v, currentCmyk.k, commit)}
          />
          <ChannelSlider
            label="K"
            unit="%"
            value={Math.round(currentCmyk.k)}
            max={100}
            gradient="linear-gradient(90deg, #fff, #000)"
            onChange={(v, commit) => applyCmykChannels(currentCmyk.c, currentCmyk.m, currentCmyk.y, v, commit)}
          />
        </div>
      )}
    </div>
  );
}

function ChannelSlider({
  label,
  unit = "",
  value,
  max,
  gradient,
  onChange,
}: {
  label: string;
  unit?: string;
  value: number;
  max: number;
  gradient: string;
  onChange(v: number, commit: boolean): void;
}) {
  return (
    <div className="cp-slider-row">
      <span className="cp-ch-lbl">{label}</span>
      <input
        type="range"
        className="cp-range"
        aria-label={`Canal ${label}`}
        min={0}
        max={max}
        value={value}
        style={{ background: gradient }}
        onChange={(e) => onChange(Number(e.currentTarget.value), false)}
        onPointerUp={(e) => onChange(Number(e.currentTarget.value), true)}
        onKeyUp={(e) => onChange(Number(e.currentTarget.value), true)}
      />
      <input
        type="number"
        className="vin cp-num"
        aria-label={`Valor ${label}`}
        min={0}
        max={max}
        value={value}
        onChange={(e) => {
          const n = Number(e.currentTarget.value);
          if (Number.isFinite(n)) onChange(clamp(n, 0, max), true);
        }}
      />
      {unit && <span className="cp-unit">{unit}</span>}
    </div>
  );
}

const WHEEL_SIZE = 168;

/** Circular Hue-Saturation wheel + Brightness slider. */
function WheelPicker({ hsv, onChange }: { hsv: Hsv; onChange(next: Hsv, commit: boolean): void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dragging = useRef(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx || typeof ctx.createImageData !== "function") return;
    const size = WHEEL_SIZE;
    const img = ctx.createImageData(size, size);
    if (!img?.data) return;
    const cx = size / 2;
    const cy = size / 2;
    const radius = size / 2 - 2;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const dx = x - cx;
        const dy = y - cy;
        const dist = Math.hypot(dx, dy);
        if (dist > radius + 1) continue;
        const s = clamp(dist / radius, 0, 1);
        const h = ((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 360;
        const { r, g, b } = hsvToRgb({ h, s, v: hsv.v });
        const alpha = dist <= radius ? 255 : Math.max(0, Math.round((1 - (dist - radius)) * 255));
        const idx = (y * size + x) * 4;
        img.data[idx] = r;
        img.data[idx + 1] = g;
        img.data[idx + 2] = b;
        img.data[idx + 3] = alpha;
      }
    }
    ctx.putImageData(img, 0, 0);
  }, [hsv.v]);

  const pickAt = (e: ReactPointerEvent<HTMLCanvasElement>, commit: boolean) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const cx = rect.width / 2;
    const cy = rect.height / 2;
    const radius = Math.min(cx, cy) - 2;
    const dx = e.clientX - rect.left - cx;
    const dy = e.clientY - rect.top - cy;
    const s = clamp(Math.hypot(dx, dy) / radius, 0, 1);
    const h = ((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 360;
    onChange({ h, s, v: hsv.v }, commit);
  };

  const rad = (hsv.h * Math.PI) / 180;
  const r = (WHEEL_SIZE / 2 - 2) * hsv.s;
  const hx = WHEEL_SIZE / 2 + r * Math.cos(rad);
  const hy = WHEEL_SIZE / 2 + r * Math.sin(rad);
  const fullBright = hsvToRgb({ h: hsv.h, s: hsv.s, v: 1 });

  return (
    <div className="cp-visual">
      <div className="cp-wheel-wrap" style={{ width: WHEEL_SIZE, height: WHEEL_SIZE }}>
        <canvas
          ref={canvasRef}
          width={WHEEL_SIZE}
          height={WHEEL_SIZE}
          className="cp-wheel-canvas"
          aria-label="Rueda de color"
          onPointerDown={(e) => {
            dragging.current = true;
            e.currentTarget.setPointerCapture?.(e.pointerId);
            pickAt(e, false);
          }}
          onPointerMove={(e) => {
            if (dragging.current) pickAt(e, false);
          }}
          onPointerUp={(e) => {
            if (!dragging.current) return;
            dragging.current = false;
            pickAt(e, true);
          }}
          onPointerCancel={() => {
            dragging.current = false;
          }}
        />
        <span className="cp-handle" style={{ left: hx, top: hy }} />
      </div>
      <div className="cp-bar-row">
        <span className="cp-bar-lbl">Brillo</span>
        <input
          type="range"
          className="cp-range"
          aria-label="Brillo"
          min={0}
          max={100}
          value={Math.round(hsv.v * 100)}
          style={{ background: `linear-gradient(90deg, #000, rgb(${fullBright.r},${fullBright.g},${fullBright.b}))` }}
          onChange={(e) => onChange({ ...hsv, v: Number(e.currentTarget.value) / 100 }, false)}
          onPointerUp={(e) => onChange({ ...hsv, v: Number(e.currentTarget.value) / 100 }, true)}
          onKeyUp={(e) => onChange({ ...hsv, v: Number(e.currentTarget.value) / 100 }, true)}
        />
      </div>
    </div>
  );
}

/** Rectangular SV square + Hue rainbow bar. */
function RectPicker({ hsv, onChange }: { hsv: Hsv; onChange(next: Hsv, commit: boolean): void }) {
  const dragging = useRef(false);
  const pure = hsvToRgb({ h: hsv.h, s: 1, v: 1 });

  const pickAt = (e: ReactPointerEvent<HTMLDivElement>, commit: boolean) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const s = clamp((e.clientX - rect.left) / rect.width, 0, 1);
    const v = clamp(1 - (e.clientY - rect.top) / rect.height, 0, 1);
    onChange({ h: hsv.h, s, v }, commit);
  };

  return (
    <div className="cp-visual">
      <div
        className="cp-rect-sv"
        aria-label="Selector rectangular"
        style={{ backgroundColor: `rgb(${pure.r},${pure.g},${pure.b})` }}
        onPointerDown={(e) => {
          dragging.current = true;
          e.currentTarget.setPointerCapture?.(e.pointerId);
          pickAt(e, false);
        }}
        onPointerMove={(e) => {
          if (dragging.current) pickAt(e, false);
        }}
        onPointerUp={(e) => {
          if (!dragging.current) return;
          dragging.current = false;
          pickAt(e, true);
        }}
        onPointerCancel={() => {
          dragging.current = false;
        }}
      >
        <span className="cp-handle" style={{ left: `${hsv.s * 100}%`, top: `${(1 - hsv.v) * 100}%` }} />
      </div>
      <div className="cp-bar-row">
        <span className="cp-bar-lbl">Tono</span>
        <input
          type="range"
          className="cp-range"
          aria-label="Tono"
          min={0}
          max={360}
          value={Math.round(hsv.h)}
          style={{
            background:
              "linear-gradient(90deg,#f00 0%,#ff0 17%,#0f0 33%,#0ff 50%,#00f 67%,#f0f 83%,#f00 100%)",
          }}
          onChange={(e) => onChange({ ...hsv, h: Number(e.currentTarget.value) }, false)}
          onPointerUp={(e) => onChange({ ...hsv, h: Number(e.currentTarget.value) }, true)}
          onKeyUp={(e) => onChange({ ...hsv, h: Number(e.currentTarget.value) }, true)}
        />
      </div>
    </div>
  );
}

/** Hue ring + inscribed equilateral SV triangle picker. */
function TrianglePicker({ hsv, onChange }: { hsv: Hsv; onChange(next: Hsv, commit: boolean): void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dragMode = useRef<"ring" | "tri" | null>(null);
  const size = WHEEL_SIZE;
  const cx = size / 2;
  const cy = size / 2;
  const outerR = size / 2 - 2;
  const innerR = outerR - 18;
  const triR = innerR - 3;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx || typeof ctx.createImageData !== "function") return;
    const img = ctx.createImageData(size, size);
    if (!img?.data) return;
    const { pure, white, black } = triangleVertices(cx, cy, triR, hsv.h);
    const det = (white.y - black.y) * (pure.x - black.x) + (black.x - white.x) * (pure.y - black.y);

    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const dx = x - cx;
        const dy = y - cy;
        const dist = Math.hypot(dx, dy);
        const idx = (y * size + x) * 4;

        if (dist >= innerR - 0.5 && dist <= outerR + 0.5) {
          const h = ((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 360;
          const { r, g, b } = hsvToRgb({ h, s: 1, v: 1 });
          img.data[idx] = r;
          img.data[idx + 1] = g;
          img.data[idx + 2] = b;
          img.data[idx + 3] = 255;
          continue;
        }

        if (dist < innerR) {
          const wPure = ((white.y - black.y) * (x - black.x) + (black.x - white.x) * (y - black.y)) / det;
          const wWhite = ((black.y - pure.y) * (x - black.x) + (pure.x - black.x) * (y - black.y)) / det;
          const wBlack = 1 - wPure - wWhite;
          if (wPure >= -0.008 && wWhite >= -0.008 && wBlack >= -0.008) {
            const p = Math.max(0, wPure);
            const w = Math.max(0, wWhite);
            const v = clamp(p + w, 0, 1);
            const s = v > 1e-6 ? clamp(p / v, 0, 1) : 0;
            const { r, g, b } = hsvToRgb({ h: hsv.h, s, v });
            img.data[idx] = r;
            img.data[idx + 1] = g;
            img.data[idx + 2] = b;
            img.data[idx + 3] = 255;
          }
        }
      }
    }
    ctx.putImageData(img, 0, 0);
  }, [hsv.h, size, cx, cy, outerR, innerR, triR]);

  const updatePointer = (e: ReactPointerEvent<HTMLCanvasElement>, mode: "ring" | "tri", commit: boolean) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * size;
    const py = ((e.clientY - rect.top) / rect.height) * size;
    if (mode === "ring") {
      const h = ((Math.atan2(py - cy, px - cx) * 180) / Math.PI + 360) % 360;
      onChange({ ...hsv, h }, commit);
    } else {
      const { s, v } = trianglePointToSv(cx, cy, triR, hsv.h, px, py);
      onChange({ h: hsv.h, s, v }, commit);
    }
  };

  const ringRad = (hsv.h * Math.PI) / 180;
  const ringMid = (innerR + outerR) / 2;
  const rx = cx + ringMid * Math.cos(ringRad);
  const ry = cy + ringMid * Math.sin(ringRad);
  const triPt = svToTrianglePoint(cx, cy, triR, hsv);

  return (
    <div className="cp-visual">
      <div className="cp-wheel-wrap" style={{ width: size, height: size }}>
        <canvas
          ref={canvasRef}
          width={size}
          height={size}
          className="cp-wheel-canvas"
          aria-label="Selector triangular"
          onPointerDown={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const px = ((e.clientX - rect.left) / rect.width) * size;
            const py = ((e.clientY - rect.top) / rect.height) * size;
            const dist = Math.hypot(px - cx, py - cy);
            const mode = dist >= innerR - 2 ? "ring" : "tri";
            dragMode.current = mode;
            e.currentTarget.setPointerCapture?.(e.pointerId);
            updatePointer(e, mode, false);
          }}
          onPointerMove={(e) => {
            if (dragMode.current) updatePointer(e, dragMode.current, false);
          }}
          onPointerUp={(e) => {
            if (!dragMode.current) return;
            const m = dragMode.current;
            dragMode.current = null;
            updatePointer(e, m, true);
          }}
          onPointerCancel={() => {
            dragMode.current = null;
          }}
        />
        <span className="cp-handle cp-handle-ring" style={{ left: rx, top: ry }} />
        <span className="cp-handle" style={{ left: triPt.x, top: triPt.y }} />
      </div>
    </div>
  );
}
