import { useRef, useState } from "react";
import { PAGE_ANCHORS, resizePageAnchorCommands, type PageAnchor } from "@vector/core";
import type { FileFlows } from "../../actions/file";
import { useDocSnapshot, useDocStore } from "../../doc/store-context";
import { execGuardedEdit } from "../../edit/run-edit";
import type { ViewState } from "../../view/view-state";
import { Field } from "../Field";
import { formatLength, size } from "../fields";
import { matchingPresetId, PAGE_PRESETS } from "../page-presets";
import { Dialog } from "./Dialog";
import { PagePreview } from "./PagePreview";

const ANCHOR_NAMES: Record<PageAnchor, string> = {
  nw: "Arriba izquierda",
  n: "Arriba",
  ne: "Arriba derecha",
  w: "Izquierda",
  center: "Centro",
  e: "Derecha",
  sw: "Abajo izquierda",
  s: "Abajo",
  se: "Abajo derecha",
};

/**
 * Imagen › Tamaño del lienzo…: the page's width and height (or a preset), and which point of the
 * artwork stays where it is while the page changes around it.
 */
export function CanvasSizeDialog({ flows, view }: { flows: FileFlows; view: ViewState }) {
  const store = useDocStore();
  const { document: doc } = useDocSnapshot();
  const [width, setWidth] = useState(() => formatLength(doc?.page.width ?? 0));
  const [height, setHeight] = useState(() => formatLength(doc?.page.height ?? 0));
  const [anchor, setAnchor] = useState<PageAnchor>(() => view.getSnapshot().pageAnchor);

  // Enter commits the field and applies in the same event, before React shows the new state: apply reads this.
  const typed = useRef({ width, height });
  const put = (side: "width" | "height", text: string) => {
    typed.current = { ...typed.current, [side]: text };
    (side === "width" ? setWidth : setHeight)(text);
  };

  const w = size.parse(width);
  const h = size.parse(height);
  const ok = w !== null && w > 0 && h !== null && h > 0;
  const preset = ok ? matchingPresetId({ width: w, height: h }) : "custom";

  const apply = () => {
    const nw = size.parse(typed.current.width);
    const nh = size.parse(typed.current.height);
    if (nw === null || nw <= 0 || nh === null || nh <= 0) return;
    void execGuardedEdit(store, (d) => resizePageAnchorCommands(d, nw, nh, anchor), "Tamaño del lienzo");
    flows.dismiss();
  };

  return (
    <Dialog
      title="Tamaño del lienzo"
      className="medium"
      onCancel={() => flows.dismiss()}
      onDefault={apply}
      canDefault
      footer={
        <>
          <button type="button" className="btn" onClick={() => flows.dismiss()}>
            Cancelar
          </button>
          <button type="button" className="btn pri" disabled={!ok} onClick={apply}>
            Aceptar
          </button>
        </>
      }
    >
      <div className="dlg-cols preview-left">
        <div className="dlg-col">
          <PagePreview width={w ?? 0} height={h ?? 0} />
        </div>
        <div className="dlg-col">
          <label className="lbl">
            Tamaño predefinido
            <select
              className="vin"
              aria-label="Tamaño predefinido"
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
          </label>
          <div className="row2">
            <label className="lbl">
              Ancho
              <Field label="Ancho" number={size} value={width} onCommit={(t) => (put("width", t), size.parse(t) !== null)} />
            </label>
            <label className="lbl">
              Alto
              <Field label="Alto" number={size} value={height} onCommit={(t) => (put("height", t), size.parse(t) !== null)} />
            </label>
          </div>
          <div className="prop-row">
            <span id="anchor-label">Anclaje</span>
            <div className="anchor-grid" role="radiogroup" aria-labelledby="anchor-label">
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
          </div>
        </div>
      </div>
    </Dialog>
  );
}
