import {
  convertColor,
  gradientToCss,
  sortedStops,
  type Color,
  type ColorMode,
  type Gradient,
  type GradientStop,
} from "@vector/core";
import { useState } from "react";
import { ColorField, type ColorUpdate } from "./ColorField";

type Props = {
  mode: ColorMode;
  gradient: Gradient;
  onChange(next: Gradient): void;
  onPreview(next: Gradient | null): void;
};

/**
 * Inline editor for linear and radial gradients inside `PropertiesPanel`:
 * visual stop bar, angle (linear) or center/radius (radial), stop color + position,
 * add/remove stop, and reverse direction.
 */
export function GradientEditor({ mode, gradient, onChange, onPreview }: Props) {
  const [selectedIdx, setSelectedIdx] = useState(0);
  const stops = gradient.stops;
  const activeIdx = Math.max(0, Math.min(selectedIdx, stops.length - 1));
  const activeStop = stops[activeIdx]!;

  const updateStop = (idx: number, patch: Partial<GradientStop>, previewOnly = false) => {
    const nextStops = stops.map((s, i) => (i === idx ? { ...s, ...patch } : s));
    const next: Gradient = { ...gradient, stops: nextStops };
    if (previewOnly) onPreview(next);
    else onChange(next);
  };

  const addStop = () => {
    const ordered = sortedStops(stops);
    // Insert halfway between the active stop and its neighbour
    const curPos = activeStop.offset;
    const nextNeighbor = ordered.find((s) => s.offset > curPos);
    const offset =
      nextNeighbor !== undefined
        ? Math.round(((curPos + nextNeighbor.offset) / 2) * 100) / 100
        : Math.max(0, Math.min(1, Math.round((curPos - 0.15) * 100) / 100));
    const nextStops: GradientStop[] = [...stops, { offset, color: convertColor(activeStop.color, mode) }];
    onChange({ ...gradient, stops: nextStops });
    setSelectedIdx(nextStops.length - 1);
  };

  const removeActiveStop = () => {
    if (stops.length <= 2) return;
    const nextStops = stops.filter((_, i) => i !== activeIdx);
    onChange({ ...gradient, stops: nextStops });
    setSelectedIdx(Math.max(0, activeIdx - 1));
  };

  const reverseStops = () => {
    const nextStops = stops.map((s) => ({
      offset: Math.round((1 - s.offset) * 1000) / 1000,
      color: s.color,
    }));
    onChange({ ...gradient, stops: nextStops });
  };

  const applyStopColor = (upd: ColorUpdate, previewOnly = false) => {
    const nextColor = upd(activeStop.color);
    if (!nextColor) return;
    updateStop(activeIdx, { color: convertColor(nextColor, mode) }, previewOnly);
  };

  return (
    <div className="grad-ed" role="group" aria-label="Degradado">
      <div className="grad-bar-wrap">
        <div className="grad-bar" style={{ background: gradientToCss(gradient) }} />
        <div className="grad-stops-track" role="radiogroup" aria-label="Paradas del degradado">
          {stops.map((stop, idx) => (
            <button
              key={idx}
              type="button"
              role="radio"
              aria-checked={idx === activeIdx}
              aria-label={`Parada ${idx + 1} (${Math.round(stop.offset * 100)}%)`}
              className={`grad-stop-pin${idx === activeIdx ? " is-active" : ""}`}
              style={{ left: `${stop.offset * 100}%` }}
              onClick={() => setSelectedIdx(idx)}
            />
          ))}
        </div>
      </div>

      {gradient.type === "linear" ? (
        <div className="grad-ctrl-row">
          <label className="grad-inline-field">
            <span className="prop-sub">Ángulo</span>
            <input
              type="range"
              min={0}
              max={360}
              step={1}
              aria-label="Ángulo de degradado"
              value={((gradient.angle % 360) + 360) % 360}
              onChange={(e) => onPreview({ ...gradient, angle: Number(e.currentTarget.value) })}
              onMouseUp={(e) => onChange({ ...gradient, angle: Number(e.currentTarget.value) })}
              onKeyUp={(e) => onChange({ ...gradient, angle: Number(e.currentTarget.value) })}
            />
            <input
              type="number"
              className="vin grad-num"
              aria-label="Ángulo en grados"
              min={-360}
              max={360}
              step={1}
              value={Math.round(gradient.angle)}
              onChange={(e) => {
                const n = Number(e.currentTarget.value);
                if (Number.isFinite(n)) onChange({ ...gradient, angle: n });
              }}
            />
          </label>
          <button
            type="button"
            className="btn grad-icon-btn"
            aria-label="Invertir degradado"
            title="Invertir degradado"
            onClick={reverseStops}
          >
            ⇄
          </button>
        </div>
      ) : (
        <div className="grad-radial-grid">
          <label className="prop-field">
            <span className="prop-sub">Centro X %</span>
            <input
              type="number"
              className="vin"
              aria-label="Centro X del degradado"
              min={0}
              max={100}
              step={1}
              value={Math.round(gradient.cx * 100)}
              onChange={(e) => {
                const n = Number(e.currentTarget.value);
                if (Number.isFinite(n)) onChange({ ...gradient, cx: Math.max(0, Math.min(1, n / 100)) });
              }}
            />
          </label>
          <label className="prop-field">
            <span className="prop-sub">Centro Y %</span>
            <input
              type="number"
              className="vin"
              aria-label="Centro Y del degradado"
              min={0}
              max={100}
              step={1}
              value={Math.round(gradient.cy * 100)}
              onChange={(e) => {
                const n = Number(e.currentTarget.value);
                if (Number.isFinite(n)) onChange({ ...gradient, cy: Math.max(0, Math.min(1, n / 100)) });
              }}
            />
          </label>
          <label className="prop-field">
            <span className="prop-sub">Radio %</span>
            <input
              type="number"
              className="vin"
              aria-label="Radio del degradado"
              min={5}
              max={200}
              step={1}
              value={Math.round(gradient.r * 100)}
              onChange={(e) => {
                const n = Number(e.currentTarget.value);
                if (Number.isFinite(n) && n > 0) onChange({ ...gradient, r: Math.max(0.05, Math.min(2, n / 100)) });
              }}
            />
          </label>
        </div>
      )}

      <div className="grad-stop-ed">
        <div className="grad-stop-head">
          <span className="prop-sub">{`Parada ${activeIdx + 1} de ${stops.length}`}</span>
          <div className="grad-stop-btns">
            <button type="button" className="btn grad-mini-btn" aria-label="Agregar parada" onClick={addStop}>
              + Parada
            </button>
            <button
              type="button"
              className="btn grad-mini-btn"
              aria-label="Eliminar parada"
              disabled={stops.length <= 2}
              onClick={removeActiveStop}
            >
              ×
            </button>
          </div>
        </div>

        <ColorField
          mode={mode}
          colors={[activeStop.color as Color]}
          what={`parada ${activeIdx + 1}`}
          noneLabel="Sin color"
          allowNone={false}
          onChange={(upd) => applyStopColor(upd, false)}
          onPreview={(upd) => {
            if (!upd) onPreview(null);
            else applyStopColor(upd, true);
          }}
        />

        <label className="grad-inline-field">
          <span className="prop-sub">Posición</span>
          <input
            type="range"
            min={0}
            max={100}
            step={1}
            aria-label="Posición de la parada"
            value={Math.round(activeStop.offset * 100)}
            onChange={(e) => updateStop(activeIdx, { offset: Number(e.currentTarget.value) / 100 }, true)}
            onMouseUp={(e) => updateStop(activeIdx, { offset: Number(e.currentTarget.value) / 100 }, false)}
            onKeyUp={(e) => updateStop(activeIdx, { offset: Number(e.currentTarget.value) / 100 }, false)}
          />
          <input
            type="number"
            className="vin grad-num"
            aria-label="Posición %"
            min={0}
            max={100}
            step={1}
            value={Math.round(activeStop.offset * 100)}
            onChange={(e) => {
              const n = Number(e.currentTarget.value);
              if (Number.isFinite(n)) updateStop(activeIdx, { offset: Math.max(0, Math.min(1, n / 100)) });
            }}
          />
        </label>
      </div>
    </div>
  );
}
