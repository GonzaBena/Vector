import { useState, useSyncExternalStore } from "react";
import {
  alignCommands,
  alignTargets,
  booleanCommands,
  canBoolean,
  distributeCommands,
  type AlignMode,
  type AlignTo,
  type BooleanOp,
  type DistributeMode,
} from "@vector/core";
import { useDocSnapshot, useDocStore } from "../doc/store-context";
import { execGuardedEdit } from "../edit/run-edit";
import type { Selection } from "../edit/selection";
import { measureFrame, type MeasureText } from "../tools/types";

type Props = { selection: Selection; measure?: { current: MeasureText } };

/** Each icon draws two bars and the line they align to, in a 16 × 16 box. */
export const ALIGN: { mode: AlignMode; label: string; icon: string }[] = [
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

const PATHFINDER_OPS: { op: BooleanOp; label: string }[] = [
  { op: "unite", label: "Unir figuras" },
  { op: "subtract", label: "Restar (Menos frente)" },
  { op: "intersect", label: "Intersecar figuras" },
  { op: "exclude", label: "Excluir intersección" },
  { op: "divide", label: "Dividir figuras" },
];

function PathfinderIcon({ op }: { op: BooleanOp }) {
  return (
    <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
      {op === "unite" && (
        <path d="M2 2h8v4h4v8H6v-4H2V2z" fill="currentColor" fillOpacity="0.3" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
      )}
      {op === "subtract" && (
        <>
          <path d="M2 2h8v4H6v4H2V2z" fill="currentColor" fillOpacity="0.35" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
          <rect x="6" y="6" width="8" height="8" fill="none" stroke="currentColor" strokeWidth="1.1" strokeDasharray="2 1.5" />
        </>
      )}
      {op === "intersect" && (
        <>
          <rect x="2" y="2" width="8" height="8" fill="none" stroke="currentColor" strokeWidth="1.1" strokeDasharray="2 1.5" />
          <rect x="6" y="6" width="8" height="8" fill="none" stroke="currentColor" strokeWidth="1.1" strokeDasharray="2 1.5" />
          <rect x="6" y="6" width="4" height="4" fill="currentColor" fillOpacity="0.45" stroke="currentColor" strokeWidth="1.3" />
        </>
      )}
      {op === "exclude" && (
        <>
          <path
            d="M2 2h8v4H6v4H2V2z M10 6h4v8H6v-4h4V6z"
            fill="currentColor"
            fillOpacity="0.35"
            stroke="currentColor"
            strokeWidth="1.3"
            strokeLinejoin="round"
          />
          <rect x="6" y="6" width="4" height="4" fill="none" stroke="currentColor" strokeWidth="1" strokeDasharray="1.5 1.5" />
        </>
      )}
      {op === "divide" && (
        <>
          <path d="M2 2h8v4H6v4H2V2z" fill="currentColor" fillOpacity="0.22" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
          <path d="M10 6h4v8H6v-4h4V6z" fill="currentColor" fillOpacity="0.22" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
          <rect x="6" y="6" width="4" height="4" fill="currentColor" fillOpacity="0.5" stroke="currentColor" strokeWidth="1.2" />
        </>
      )}
    </svg>
  );
}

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
  const canDistribute = count >= (to === "page" ? 1 : 3);
  const canPathfinder = doc !== null && canBoolean(doc, ids);

  const runPathfinder = (op: BooleanOp, label: string) => {
    let resultId: string | null = null;
    void execGuardedEdit(
      store,
      (d) => {
        const res = booleanCommands(d, selection.ids, op);
        resultId = res.resultId;
        return res.commands;
      },
      `Buscatrazos: ${label}`,
    ).then((done) => {
      if (done && resultId !== null) selection.set([resultId]);
    });
  };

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
                disabled={!canDistribute}
                onClick={() => void execGuardedEdit(store, (d) => distributeCommands(d, selection.ids, mode, to, measureText), "Distribuir")}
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

      <div className="prop-field">
        <span className="prop-sub">Buscatrazos</span>
        <div className="align-row">
          {PATHFINDER_OPS.map(({ op, label }) => (
            <button
              key={op}
              type="button"
              className="btn icon-btn"
              aria-label={label}
              title={label}
              disabled={!canPathfinder}
              onClick={() => runPathfinder(op, label)}
            >
              <PathfinderIcon op={op} />
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
