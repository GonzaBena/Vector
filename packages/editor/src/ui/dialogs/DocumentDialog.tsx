import { useRef, useState } from "react";
import {
  fitPageToContentCommands,
  PAGE_ANCHORS,
  resizePageAnchorCommands,
  type ColorMode,
  type PageAnchor,
} from "@vector/core";
import type { FileFlows } from "../../actions/file";
import { colorModeWarning, convertColorMode } from "../../actions/settings";
import { useDocSnapshot, useDocStore } from "../../doc/store-context";
import { execGuardedEdit } from "../../edit/run-edit";
import { measureFrame, type MeasureText } from "../../tools/types";
import type { ViewState } from "../../view/view-state";
import { Field } from "../Field";
import { formatLength, size } from "../fields";
import { matchingPresetId, PAGE_PRESETS } from "../page-presets";
import { Dialog } from "./Dialog";
import { PagePreview } from "./PagePreview";

const ANCHOR_NAMES: Record<PageAnchor, string> = {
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

const QUICK_PRESETS = ["a4-l", "a4-p", "a3-l", "a5-p", "letter-p", "sq-200"] as const;

type Props = {
  flows: FileFlows;
  view: ViewState;
  measure?: { current: MeasureText };
};

/**
 * Modal cómodo de 2 columnas para editar el documento: tamaño y formato de hoja con vista previa
 * proporcional en vivo, orientación, anclaje 3×3, ajustar al contenido, modo de color RGB/CMYK y
 * acceso rápido a editar la hoja directo en el lienzo.
 */
export function DocumentDialog({ flows, view, measure }: Props) {
  const store = useDocStore();
  const { document: doc } = useDocSnapshot();
  const [width, setWidth] = useState(() => formatLength(doc?.page.width ?? 297));
  const [height, setHeight] = useState(() => formatLength(doc?.page.height ?? 210));
  const [anchor, setAnchor] = useState<PageAnchor>(() => view.getSnapshot().pageAnchor);
  const [mode, setMode] = useState<ColorMode>(() => doc?.colorMode ?? "rgb");

  // Keep synchronous mirror so Enter in a Field commits and applies in the same event.
  const typed = useRef({ width, height });
  const put = (side: "width" | "height", text: string) => {
    typed.current = { ...typed.current, [side]: text };
    (side === "width" ? setWidth : setHeight)(text);
  };

  const w = size.parse(width);
  const h = size.parse(height);
  const ok = doc !== null && w !== null && w > 0 && h !== null && h > 0;
  const preset = ok ? matchingPresetId({ width: w, height: h }) : "custom";
  const modeChanged = doc !== null && mode !== doc.colorMode;

  const apply = async () => {
    const nw = size.parse(typed.current.width);
    const nh = size.parse(typed.current.height);
    if (doc === null || nw === null || nw <= 0 || nh === null || nh <= 0) return;
    view.setPageAnchor(anchor);
    const sizeChanged = Math.abs(nw - doc.page.width) > 1e-6 || Math.abs(nh - doc.page.height) > 1e-6;
    if (sizeChanged) {
      await execGuardedEdit(store, (d) => resizePageAnchorCommands(d, nw, nh, anchor), "Tamaño de página");
    }
    if (mode !== doc.colorMode) {
      await convertColorMode(store, mode);
    }
    flows.dismiss();
  };

  const flip = () => {
    const curW = typed.current.width;
    const curH = typed.current.height;
    put("width", curH);
    put("height", curW);
  };

  const fitContent = () => {
    void execGuardedEdit(
      store,
      (d) => fitPageToContentCommands(d, { measureText: measure?.current ?? measureFrame }),
      "Ajustar página al contenido",
    );
    flows.dismiss();
  };

  const editOnCanvas = () => {
    view.setPageAnchor(anchor);
    view.setTool("artboard");
    flows.dismiss();
  };

  return (
    <Dialog
      title="Propiedades del documento"
      {...(doc?.name ? { subtitle: doc.name } : {})}
      className="wide"
      onCancel={() => flows.dismiss()}
      onDefault={() => void apply()}
      canDefault={ok}
      footer={
        <>
          <button type="button" className="btn push-left" onClick={editOnCanvas}>
            Editar hoja en lienzo
          </button>
          <button type="button" className="btn" onClick={() => flows.dismiss()}>
            Cancelar
          </button>
          <button type="button" className="btn pri" disabled={!ok} onClick={() => void apply()}>
            {modeChanged ? "Aplicar y convertir" : "Aplicar"}
          </button>
        </>
      }
    >
      <div className="dlg-cols preview-left">
        <div className="dlg-col">
          <PagePreview width={w ?? 0} height={h ?? 0} badge={mode.toUpperCase()} />
          <div className="dlg-card">
            <div className="prop-row">
              <span id="doc-anchor-label" className="dlg-card-title">
                Anclaje
              </span>
              <span className="hint">{ANCHOR_NAMES[anchor]}</span>
            </div>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
              <div className="anchor-grid" role="radiogroup" aria-labelledby="doc-anchor-label">
                {PAGE_ANCHORS.map((a) => (
                  <button
                    key={a}
                    type="button"
                    role="radio"
                    aria-checked={anchor === a}
                    aria-label={ANCHOR_NAMES[a]}
                    title={ANCHOR_NAMES[a]}
                    className={anchor === a ? "anchor-cell active" : "anchor-cell"}
                    onClick={() => setAnchor(a)}
                  />
                ))}
              </div>
              <button type="button" className="btn" style={{ flex: 1 }} onClick={fitContent}>
                Ajustar al contenido
              </button>
            </div>
          </div>
        </div>

        <div className="dlg-col">
          <div className="dlg-card">
            <div className="dlg-card-title">Tamaño de página</div>
            <div className="preset-pills" role="group" aria-label="Formatos rápidos">
              {QUICK_PRESETS.map((id) => {
                const p = PAGE_PRESETS.find((x) => x.id === id);
                if (!p) return null;
                const shortLabel = p.label.split(" (")[0]!;
                return (
                  <button
                    key={p.id}
                    type="button"
                    className={preset === p.id ? "preset-pill active" : "preset-pill"}
                    onClick={() => {
                      put("width", formatLength(p.width));
                      put("height", formatLength(p.height));
                    }}
                  >
                    {shortLabel}
                  </button>
                );
              })}
            </div>
            <div className="page-preset-row">
              <select
                className="vin"
                aria-label="Formato de página"
                value={preset}
                onChange={(e) => {
                  const p = PAGE_PRESETS.find((x) => x.id === e.currentTarget.value);
                  if (!p) return;
                  put("width", formatLength(p.width));
                  put("height", formatLength(p.height));
                }}
              >
                <option value="custom">Personalizado</option>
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
                disabled={!ok || Math.abs((w ?? 0) - (h ?? 0)) < 1e-6}
                onClick={flip}
              >
                ⇄
              </button>
            </div>
            <div className="row2">
              <label className="lbl">
                Ancho
                <Field
                  label="Ancho"
                  number={size}
                  value={width}
                  onCommit={(t) => {
                    put("width", t);
                    return size.parse(t) !== null;
                  }}
                />
              </label>
              <label className="lbl">
                Alto
                <Field
                  label="Alto"
                  number={size}
                  value={height}
                  onCommit={(t) => {
                    put("height", t);
                    return size.parse(t) !== null;
                  }}
                />
              </label>
            </div>
          </div>

          <div className="dlg-card">
            <div className="dlg-card-title">Modo de color</div>
            <div className="seg-group" role="group" aria-label="Modo de color">
              {(["rgb", "cmyk"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  className="seg-btn"
                  aria-pressed={mode === m}
                  onClick={() => setMode(m)}
                >
                  {m === "rgb" ? "RGB · Pantalla" : "CMYK · Impresión"}
                </button>
              ))}
            </div>
            {modeChanged && (
              <div role="alert" className="dlg-warn">
                <p>{colorModeWarning(mode)}</p>
              </div>
            )}
          </div>
        </div>
      </div>
    </Dialog>
  );
}
