import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  canCreateIsoView,
  expandIsoViewCommands,
  extrudableIds,
  findNode,
  isEditable,
  isExtrudable,
  isIsoView,
  unlinkIsoViewCommands,
  type Extrude,
  type IsoView,
  type SceneNode,
  type VectorDocument,
} from "@vector/core";
import { useDocSnapshot, useDocStore } from "../doc/store-context";
import { createIsoView } from "../edit/iso-view";
import { nodeEdits, type Edits, type PatchFor } from "../edit/node-edits";
import { execGuardedEdit } from "../edit/run-edit";
import type { Selection } from "../edit/selection";
import { BindButton, bindState, BoundChip } from "./BindButton";
import { common } from "./ColorField";
import { Field } from "./Field";
import { size, viewScale } from "./fields";

const CORNERS: [corner: IsoView["corner"], label: string, path: string][] = [
  ["sw", "Ver desde abajo a la izquierda", "M3 13 11 5M3 13V8M3 13h5"],
  ["se", "Ver desde abajo a la derecha", "M13 13 5 5M13 13V8M13 13H8"],
  ["ne", "Ver desde arriba a la derecha", "M13 3 5 11M13 3v5M13 3H8"],
  ["nw", "Ver desde arriba a la izquierda", "M3 3l8 8M3 3v5M3 3h5"],
];

const SHADINGS: [shading: IsoView["shading"], label: string][] = [
  ["soft", "Suave"],
  ["strong", "Marcado"],
  ["none", "Sin sombreado"],
];

/** Slider reach in mm; a larger value typed in the field stretches it. */
const SLIDER_MAX = 200;

const extrudeOf = (n: SceneNode): Extrude => (isExtrudable(n) && n.extrude) || { height: 0, base: 0 };

/**
 * The Volumen section: height and elevation of the selected shapes, the button that makes their
 * linked isometric view and, with a view selected, how it is seen.
 */
export function VolumePanel({ selection }: { selection: Selection }) {
  const store = useDocStore();
  const { document: doc } = useDocSnapshot();
  const ids = useSyncExternalStore(selection.onChange, () => selection.ids);
  if (doc === null) return <div className="props volume-panel" />;

  const only = ids.length === 1 ? findNode(doc, ids[0]!)?.node : undefined;
  if (isIsoView(only)) return <ViewControls key={only.id} id={only.id} view={only.isoView} doc={doc} />;

  const shapes = extrudableIds(doc, ids);
  const nodes = shapes.flatMap((id) => findNode(doc, id)?.node ?? []);
  if (nodes.length === 0) {
    return (
      <div className="props volume-panel">
        <p className="volume-hint">Seleccioná figuras cerradas para darles altura, o una vista isométrica para ajustarla.</p>
      </div>
    );
  }
  const edit = nodeEdits(store, shapes);
  return (
    <div className="props volume-panel" key={shapes.join(" ")}>
      <MeasureRow what="Altura" field="height" doc={doc} nodes={nodes} edit={edit} />
      <MeasureRow what="Elevación" field="base" doc={doc} nodes={nodes} edit={edit} />
      <button type="button" className="btn pri" disabled={!canCreateIsoView(doc, ids)} onClick={() => void createIsoView(store, selection)}>
        Crear vista isométrica
      </button>
    </div>
  );
}

type MeasureProps = { what: string; field: keyof Extrude; doc: VectorDocument; nodes: SceneNode[]; edit: Edits };

function MeasureRow(props: MeasureProps) {
  const { what, field, doc, nodes, edit } = props;
  const property = `extrude.${field}` as const;
  const bound = bindState(nodes, property);
  const bind = <BindButton doc={doc} nodes={nodes} property={property} what={what.toLowerCase()} apply={edit.apply} />;
  return (
    <div className="prop-group">
      <div className="prop-title">{what}</div>
      {bound.kind === "free" ? (
        <div className="opacity">
          <MeasureControls {...props} />
          {bind}
        </div>
      ) : (
        <div className="bindable">
          <BoundChip state={bound} what={what} />
          {bind}
        </div>
      )}
    </div>
  );
}

function MeasureControls({ what, field, nodes, edit }: MeasureProps) {
  const shared = common(nodes.map((n) => extrudeOf(n)[field]));
  const set = (mm: number): PatchFor => (node) => {
    const cur = extrudeOf(node);
    if (Math.abs(cur[field] - mm) < 1e-9) return null;
    const next = { ...cur, [field]: mm };
    return { extrude: next.height === 0 && next.base === 0 ? null : next };
  };
  return (
    <SliderField
      label={what}
      kind={size}
      min={0}
      max={SLIDER_MAX}
      value={shared}
      fallback={extrudeOf(nodes[0]!)[field]}
      edit={edit}
      patchOf={set}
    />
  );
}

type SliderProps = {
  label: string;
  kind: typeof size;
  min: number;
  max: number;
  /** Undefined when the selected shapes differ. */
  value: number | undefined;
  fallback: number;
  edit: Edits;
  patchOf(n: number): PatchFor;
};

/** A slider that previews while dragged and sends one edit on release, with its exact field. */
function SliderField({ label, kind, min, max, value, fallback, edit, patchOf }: SliderProps) {
  const [drag, setDrag] = useState<number | null>(null);
  const slider = useRef<HTMLInputElement>(null);
  // React's onChange fires on every move; the DOM's own "change" only on release or a key step.
  const release = useRef<() => void>(() => {});
  release.current = () => void edit.apply(label, patchOf(Number(slider.current!.value))).then(() => setDrag(null));
  useEffect(() => {
    const el = slider.current!;
    const fn = () => release.current();
    el.addEventListener("change", fn);
    return () => el.removeEventListener("change", fn);
  }, []);

  return (
    <>
      <input
        ref={slider}
        type="range"
        min={min}
        max={Math.max(max, Math.ceil(value ?? fallback))}
        // "any" would leave long decimals; whole steps are what a drag is for.
        step={1}
        aria-label={`Deslizador de ${label.toLowerCase()}`}
        value={drag ?? value ?? fallback}
        onChange={(e) => {
          const n = Number(e.target.value);
          setDrag(n);
          edit.preview(patchOf(n));
        }}
      />
      <Field
        label={label}
        number={kind}
        style={{ width: 76, flex: "none" }}
        value={drag !== null ? kind.format(drag) : value === undefined ? null : kind.format(value)}
        {...edit.field(label, kind, patchOf)}
      />
    </>
  );
}

function ViewControls({ id, view, doc }: { id: string; view: IsoView; doc: VectorDocument }) {
  const store = useDocStore();
  const edit = nodeEdits(store, [id]);
  const locked = !isEditable(doc, id);
  const change = (patch: Partial<IsoView>): PatchFor => (node) =>
    isIsoView(node) && Object.entries(patch).some(([k, v]) => node.isoView[k as keyof IsoView] !== v)
      ? { isoView: { ...node.isoView, ...patch } }
      : null;
  const percent = Math.round(view.scale * 1e4) / 100;

  return (
    <fieldset className="props volume-panel" disabled={locked}>
      <div className="prop-group">
        <div className="prop-title">Punto de vista</div>
        <div className="blend-icon-group" role="group" aria-label="Punto de vista">
          {CORNERS.map(([corner, label, d]) => (
            <button
              key={corner}
              type="button"
              className={view.corner === corner ? "blend-icon-btn is-active" : "blend-icon-btn"}
              aria-label={label}
              title={label}
              aria-pressed={view.corner === corner}
              onClick={() => void edit.apply("Punto de vista", change({ corner }))}
            >
              <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d={d} />
              </svg>
            </button>
          ))}
        </div>
      </div>
      <div className="prop-group">
        <div className="prop-title">Escala de la vista</div>
        <div className="opacity">
          <SliderField
            label="Escala de la vista"
            kind={viewScale}
            min={10}
            max={300}
            value={percent}
            fallback={percent}
            edit={edit}
            patchOf={(n) => change({ scale: n / 100 })}
          />
        </div>
      </div>
      <div className="prop-group">
        <div className="prop-title">Sombreado</div>
        <select
          className="vin blend-select-lg"
          aria-label="Sombreado"
          value={view.shading}
          onChange={(e) => void edit.apply("Sombreado", change({ shading: e.currentTarget.value as IsoView["shading"] }))}
        >
          {SHADINGS.map(([shading, label]) => (
            <option key={shading} value={shading}>
              {label}
            </option>
          ))}
        </select>
      </div>
      <div className="blend-actions">
        <button
          type="button"
          className="btn"
          title="Corta el vínculo y deja las caras sueltas para editarlas"
          onClick={() => void execGuardedEdit(store, (d) => expandIsoViewCommands(d, id), "Expandir vista isométrica")}
        >
          Expandir
        </button>
        <button
          type="button"
          className="btn"
          title="La vista queda como está y deja de seguir al original"
          onClick={() => void execGuardedEdit(store, (d) => unlinkIsoViewCommands(d, id), "Desvincular vista isométrica")}
        >
          Desvincular
        </button>
      </div>
    </fieldset>
  );
}
