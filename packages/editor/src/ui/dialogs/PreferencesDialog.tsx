import { useSyncExternalStore } from "react";
import type { FileFlows } from "../../actions/file";
import type { ViewState } from "../../view/view-state";
import { Field } from "../Field";
import { formatLength, parseLength, type NumberKind } from "../fields";
import { Dialog } from "./Dialog";

type Props = { flows: FileFlows; view: ViewState };

const mmKind = (min: number, max: number): NumberKind => ({
  allowed: /[0-9., a-z"]/i,
  parse: (t) => {
    const n = parseLength(t, min);
    return n !== null && n <= max ? n : null;
  },
  format: formatLength,
  unit: "mm",
  min,
  max,
});

const NUDGE_KIND = mmKind(0.01, 100);
const SHIFT_KIND = mmKind(0.01, 500);
const GRID_KIND = mmKind(0.5, 100);
const MAJOR_KIND: NumberKind = {
  allowed: /[0-9]/,
  parse: (t) => {
    const n = Number(t.trim());
    return Number.isInteger(n) && n >= 2 && n <= 20 ? n : null;
  },
  format: (n) => String(Math.round(n)),
  unit: "celdas",
  min: 2,
  max: 20,
};

/** Configuración › Preferencias… (Ctrl+,): arrow nudge steps and grid spacing, saved in localStorage. */
export function PreferencesDialog({ flows, view }: Props) {
  const prefs = useSyncExternalStore(view.prefs.subscribe, view.prefs.getSnapshot);

  return (
    <Dialog
      title="Preferencias"
      className="medium"
      onCancel={() => flows.dismiss()}
      footer={
        <>
          <button type="button" className="btn push-left" onClick={() => view.prefs.reset()}>
            Restaurar valores
          </button>
          <button type="button" className="btn pri" data-autofocus onClick={() => flows.dismiss()}>
            Cerrar
          </button>
        </>
      }
    >
      <div className="prefs-cols">
        <div className="dlg-card">
          <div className="dlg-card-title">Desplazamiento con flechas</div>
          <label className="prefs-row">
            <span>Paso de flechas</span>
            <Field
              label="Paso de flechas"
              number={NUDGE_KIND}
              value={formatLength(prefs.nudgeMm)}
              onCommit={(t) => {
                const n = NUDGE_KIND.parse(t);
                if (n === null) return false;
                view.prefs.set({ nudgeMm: n });
                return true;
              }}
            />
          </label>
          <label className="prefs-row">
            <span>Paso con Shift</span>
            <Field
              label="Paso con Shift"
              number={SHIFT_KIND}
              value={formatLength(prefs.nudgeShiftMm)}
              onCommit={(t) => {
                const n = SHIFT_KIND.parse(t);
                if (n === null) return false;
                view.prefs.set({ nudgeShiftMm: n });
                return true;
              }}
            />
          </label>
        </div>

        <div className="dlg-card">
          <div className="dlg-card-title">Cuadrícula</div>
          <label className="prefs-row">
            <span>Tamaño de cuadrícula</span>
            <Field
              label="Tamaño de cuadrícula"
              number={GRID_KIND}
              value={formatLength(prefs.gridMm)}
              onCommit={(t) => {
                const n = GRID_KIND.parse(t);
                if (n === null) return false;
                view.prefs.set({ gridMm: n });
                return true;
              }}
            />
          </label>
          <label className="prefs-row">
            <span>Línea principal cada</span>
            <Field
              label="Línea principal cada"
              number={MAJOR_KIND}
              value={String(prefs.gridMajorEvery)}
              onCommit={(t) => {
                const n = MAJOR_KIND.parse(t);
                if (n === null) return false;
                view.prefs.set({ gridMajorEvery: n });
                return true;
              }}
            />
          </label>
        </div>
      </div>
      <div className="hint">Los cambios se aplican al instante y quedan guardados en este navegador.</div>
    </Dialog>
  );
}
