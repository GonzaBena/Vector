import { useMemo, useState, useSyncExternalStore } from "react";
import { convertColor, rgb, type RgbColor } from "@vector/core";
import { useDocSnapshot, useDocStore } from "../doc/store-context";
import { applyPaintColor, resolveCurrentPaint } from "../edit/paint-actions";
import type { Selection } from "../edit/selection";
import { useView, useViewSnapshot } from "../view/view-state";
import { formatHex, parseHex } from "./fields";
import { BUILTIN_PALETTES, extractDocumentColors, sharedSwatches, type SwatchesStore } from "./swatches-store";

type Props = {
  selection: Selection;
  swatches?: SwatchesStore;
};

/**
 * Dedicated dockable Palettes / Swatches section:
 * - Document colors (auto-extracted from current document)
 * - Custom saved swatches (persisted in localStorage)
 * - Built-in curated palettes (Básicos, Vibrantes, Pasteles, Tierra, Grises)
 * Clicking a swatch applies it to the active paint target (`fill` or `stroke`); Shift+click applies to the opposite.
 */
export function PalettesPanel({ selection, swatches = sharedSwatches }: Props) {
  const store = useDocStore();
  const view = useView();
  const { document: doc } = useDocSnapshot();
  const { paintTarget, activePaint } = useViewSnapshot();
  const ids = useSyncExternalStore(selection.onChange, () => selection.ids);
  const customSwatches = useSyncExternalStore(swatches.subscribe, swatches.getSnapshot);
  const [paletteId, setPaletteId] = useState<string>(BUILTIN_PALETTES[0]!.id);

  const docColors = useMemo(() => extractDocumentColors(doc), [doc]);
  const resolved = useMemo(() => resolveCurrentPaint(doc, ids, activePaint), [doc, ids, activePaint]);
  const activeColor =
    paintTarget === "fill"
      ? (resolved.fill ?? resolved.fillGradient?.stops[0]?.color ?? null)
      : (resolved.stroke?.color ?? null);
  const activeHex = activeColor ? formatHex(convertColor(activeColor, "rgb") as RgbColor) : null;

  const currentPalette = BUILTIN_PALETTES.find((p) => p.id === paletteId) ?? BUILTIN_PALETTES[0]!;

  const pickHex = (hex: string, shiftKey: boolean) => {
    const parsed = parseHex(hex);
    if (!parsed) return;
    const target = shiftKey ? (paintTarget === "fill" ? "stroke" : "fill") : paintTarget;
    applyPaintColor(store, view, selection, target, rgb(parsed.r, parsed.g, parsed.b));
  };

  return (
    <div className="palettes-panel" role="group" aria-label="Paletas de color">
      <div className="palettes-target-row">
        <span className="prop-sub">Aplicar a:</span>
        <button
          type="button"
          className={`btn pal-target-btn${paintTarget === "fill" ? " active" : ""}`}
          onClick={() => view.setPaintTarget("fill")}
        >
          Relleno
        </button>
        <button
          type="button"
          className={`btn pal-target-btn${paintTarget === "stroke" ? " active" : ""}`}
          onClick={() => view.setPaintTarget("stroke")}
        >
          Trazo
        </button>
      </div>

      {docColors.length > 0 && (
        <div className="pal-group">
          <div className="pal-group-head">
            <span className="prop-sub">Documento</span>
            <span className="pal-count">{docColors.length}</span>
          </div>
          <div className="swatch-grid" role="list" aria-label="Colores del documento">
            {docColors.map((hex) => (
              <button
                key={hex}
                type="button"
                className={`swatch-cell${activeHex?.toLowerCase() === hex ? " is-active" : ""}`}
                style={{ background: hex }}
                aria-label={`Aplicar ${hex}`}
                title={`${hex.toUpperCase()} · clic: ${paintTarget === "fill" ? "relleno" : "trazo"} · Shift+clic: ${paintTarget === "fill" ? "trazo" : "relleno"}`}
                onClick={(e) => pickHex(hex, e.shiftKey)}
              />
            ))}
          </div>
        </div>
      )}

      <div className="pal-group">
        <div className="pal-group-head">
          <span className="prop-sub">Mis muestras</span>
          <button
            type="button"
            className="btn pal-add-btn"
            disabled={!activeHex}
            title={activeHex ? `Guardar ${activeHex.toUpperCase()} en Mis muestras` : "No hay color activo"}
            onClick={() => {
              if (activeHex) swatches.add(activeHex);
            }}
          >
            + Guardar
          </button>
        </div>
        {customSwatches.length === 0 ? (
          <div className="pal-empty">Guardá colores frecuentes para reutilizarlos.</div>
        ) : (
          <div className="swatch-grid" role="list" aria-label="Mis muestras">
            {customSwatches.map((sw) => (
              <div key={sw.id} className="swatch-cell-wrap">
                <button
                  type="button"
                  className={`swatch-cell${activeHex?.toLowerCase() === sw.hex.toLowerCase() ? " is-active" : ""}`}
                  style={{ background: sw.hex }}
                  aria-label={`Muestra ${sw.hex}`}
                  title={`${sw.hex.toUpperCase()} · clic para aplicar`}
                  onClick={(e) => pickHex(sw.hex, e.shiftKey)}
                />
                <button
                  type="button"
                  className="swatch-del"
                  aria-label={`Quitar muestra ${sw.hex}`}
                  title="Eliminar muestra"
                  onClick={() => swatches.remove(sw.id)}
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="pal-group">
        <div className="pal-group-head">
          <span className="prop-sub">Paleta</span>
          <select
            className="vin pal-select"
            aria-label="Elegir paleta"
            value={currentPalette.id}
            onChange={(e) => setPaletteId(e.currentTarget.value)}
          >
            {BUILTIN_PALETTES.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </div>
        <div className="swatch-grid" role="list" aria-label={`Paleta ${currentPalette.label}`}>
          {currentPalette.colors.map((hex) => (
            <button
              key={hex}
              type="button"
              className={`swatch-cell${activeHex?.toLowerCase() === hex.toLowerCase() ? " is-active" : ""}`}
              style={{ background: hex }}
              aria-label={`Color ${hex}`}
              title={`${hex.toUpperCase()} · clic: ${paintTarget === "fill" ? "relleno" : "trazo"} · Shift+clic: ${paintTarget === "fill" ? "trazo" : "relleno"}`}
              onClick={(e) => pickHex(hex, e.shiftKey)}
            />
          ))}
        </div>
      </div>
    </div>
  );
}
