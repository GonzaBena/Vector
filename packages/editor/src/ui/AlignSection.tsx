import { useState, useSyncExternalStore } from "react";
import { alignCommands, alignTargets, distributeCommands, type AlignMode, type AlignTo, type DistributeMode } from "@vector/core";
import { useDocSnapshot, useDocStore } from "../doc/store-context";
import { execGuardedEdit } from "../edit/run-edit";
import type { Selection } from "../edit/selection";
import { measureFrame, type MeasureText } from "../tools/types";

type Props = { selection: Selection; measure?: { current: MeasureText } };

/** Each icon draws two bars and the line they align to, in a 16 × 16 box. */
const ALIGN: { mode: AlignMode; label: string; icon: string }[] = [
  { mode: "left", label: "Alinear a la izquierda", icon: "M2 2v12 M4 4h9 M4 9h5" },
  { mode: "hcenter", label: "Centrar horizontalmente", icon: "M8 2v12 M3 4h10 M5 9h6" },
  { mode: "right", label: "Alinear a la derecha", icon: "M14 2v12 M3 4h9 M7 9h5" },
  { mode: "top", label: "Alinear arriba", icon: "M2 2h12 M4 4v9 M9 4v5" },
  { mode: "vcenter", label: "Centrar verticalmente", icon: "M2 8h12 M4 3v10 M9 5v6" },
  { mode: "bottom", label: "Alinear abajo", icon: "M2 14h12 M4 3v9 M9 7v5" },
];

const DISTRIBUTE: { mode: DistributeMode; label: string; icon: string }[] = [
  { mode: "hspace", label: "Distribuir horizontalmente", icon: "M2 2v12 M14 2v12 M7.5 4v8" },
  { mode: "vspace", label: "Distribuir verticalmente", icon: "M2 2h12 M2 14h12 M4 8h8" },
];

function Icon({ d }: { d: string }) {
  return (
    <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
      <path d={d} />
    </svg>
  );
}

/**
 * Alinear: lines the selected objects up with each other or with the page, and spaces three or
 * more evenly. Designed with fixed button tracks so it fits both the 264px secondary dock and
 * the 320px main column cleanly without wrapping.
 */
export function AlignSection({ selection, measure }: Props) {
  const store = useDocStore();
  const { document: doc } = useDocSnapshot();
  const ids = useSyncExternalStore(selection.onChange, () => selection.ids);
  const [to, setTo] = useState<AlignTo>("selection");
  const measureText = measure?.current ?? measureFrame;
  const count = doc === null ? 0 : alignTargets(doc, ids, measureText).length;
  const canAlign = count >= (to === "page" ? 1 : 2);

  return (
    <div className="props align" role="group" aria-label="Alinear objetos">
      <div className="prop-field">
        <span className="prop-sub">Alinear</span>
        <div className="align-grid">
          {ALIGN.map(({ mode, label, icon }) => (
            <button
              key={mode}
              type="button"
              className="btn icon-btn"
              aria-label={label}
              title={label}
              disabled={!canAlign}
              onClick={() => void execGuardedEdit(store, (d) => alignCommands(d, selection.ids, mode, to, measureText), "Alinear")}
            >
              <Icon d={icon} />
            </button>
          ))}
        </div>
      </div>

      <div className="align-bottom">
        <div className="prop-field">
          <span className="prop-sub">Distribuir</span>
          <div className="align-row">
            {DISTRIBUTE.map(({ mode, label, icon }) => (
              <button
                key={mode}
                type="button"
                className="btn icon-btn"
                aria-label={label}
                title={label}
                disabled={count < 3}
                onClick={() => void execGuardedEdit(store, (d) => distributeCommands(d, selection.ids, mode, measureText), "Distribuir")}
              >
                <Icon d={icon} />
              </button>
            ))}
          </div>
        </div>
        <label className="prop-field align-to-field">
          <span className="prop-sub">Alinear a</span>
          <select className="vin" aria-label="Alinear a" value={to} onChange={(e) => setTo(e.currentTarget.value as AlignTo)}>
            <option value="selection">Selección</option>
            <option value="page">Página</option>
          </select>
        </label>
      </div>
    </div>
  );
}
