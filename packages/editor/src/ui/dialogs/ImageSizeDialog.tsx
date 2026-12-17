import { useRef, useState } from "react";
import type { FileFlows } from "../../actions/file";
import { useDocSnapshot, useDocStore } from "../../doc/store-context";
import { imageSizeCommands, visibleSize } from "../../edit/image-size";
import { execGuardedEdit } from "../../edit/run-edit";
import type { Selection } from "../../edit/selection";
import { Field } from "../Field";
import { formatLength, size } from "../fields";
import { Dialog } from "./Dialog";
import { PagePreview } from "./PagePreview";

/** Imagen › Tamaño de imagen…: the selected image's width and height in mm, with the ratio kept unless unlocked. */
export function ImageSizeDialog({ flows, selection }: { flows: FileFlows; selection: Selection }) {
  const store = useDocStore();
  const { document: doc } = useDocSnapshot();
  const [id] = useState(() => selection.ids[0] ?? null);
  const [current] = useState(() => (doc !== null && id !== null ? visibleSize(doc, id) : null));
  const [width, setWidth] = useState(() => formatLength(current?.width ?? 0));
  const [height, setHeight] = useState(() => formatLength(current?.height ?? 0));
  const [keepRatio, setKeepRatio] = useState(true);

  const ratio = current !== null && current.height > 0 ? current.width / current.height : null;
  // Enter commits the field and applies in the same event, before React shows the new state: apply reads this.
  const typed = useRef({ width, height });
  const put = (side: "width" | "height", text: string) => {
    typed.current = { ...typed.current, [side]: text };
    (side === "width" ? setWidth : setHeight)(text);
  };

  const ok = id !== null && (() => {
    const w = size.parse(width);
    const h = size.parse(height);
    return w !== null && w > 0 && h !== null && h > 0;
  })();

  const apply = () => {
    const w = size.parse(typed.current.width);
    const h = size.parse(typed.current.height);
    if (id === null || w === null || w <= 0 || h === null || h <= 0) return;
    void execGuardedEdit(store, (d) => imageSizeCommands(d, id, w, h), "Tamaño de imagen");
    flows.dismiss();
  };

  /** Typing one side with the ratio locked sets the other from the image's own ratio. */
  const commit = (side: "width" | "height") => (text: string): boolean => {
    const n = size.parse(text);
    put(side, text);
    if (n !== null && n > 0 && keepRatio && ratio !== null) {
      if (side === "width") put("height", formatLength(n / ratio));
      else put("width", formatLength(n * ratio));
    }
    return n !== null;
  };

  const pw = size.parse(width);
  const ph = size.parse(height);

  return (
    <Dialog
      title="Tamaño de imagen"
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
          <PagePreview width={pw ?? 0} height={ph ?? 0} badge="IMG" />
        </div>
        <div className="dlg-col">
          <div className="row2">
            <label className="lbl">
              Ancho
              <Field label="Ancho" number={size} value={width} onCommit={commit("width")} />
            </label>
            <label className="lbl">
              Alto
              <Field label="Alto" number={size} value={height} onCommit={commit("height")} />
            </label>
          </div>
          <label className="ratio-toggle">
            <input type="checkbox" aria-label="Mantener proporción" checked={keepRatio} onChange={(e) => setKeepRatio(e.currentTarget.checked)} />
            <span>Mantener proporción</span>
          </label>
          {current !== null && (
            <div className="hint">{`Tamaño actual: ${formatLength(current.width)} × ${formatLength(current.height)} mm`}</div>
          )}
        </div>
      </div>
    </Dialog>
  );
}
