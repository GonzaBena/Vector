import { useContext, useEffect, useRef, useState } from "react";
import {
  cmyk,
  isEditable,
  removeVariableCommands,
  renameVariableCommands,
  rgb,
  VARIABLE_NAME_RE,
  variableUsage,
  type Color,
  type ColorMode,
  type Command,
  type Variable,
  type VectorDocument,
} from "@vector/core";
import type { FileFlows } from "../actions/file";
import { viewCenter } from "../actions/import-export";
import { pendingGuards } from "../actions/registry";
import { useDocSnapshot, useDocStore } from "../doc/store-context";
import { AGENT_MENTION_MIME, formatVariableMention } from "../edit/agent-context";
import { isPlaceableVariable, placeVariable, VARIABLE_DRAG_MIME } from "../edit/place-variable";
import { execEdit } from "../edit/run-edit";
import type { Selection } from "../edit/selection";
import { fetchAsset } from "../net/api";
import type { FontSupport } from "../tools/types";
import { ViewContext } from "../view/view-state";
import { ColorField } from "./ColorField";
import { Dialog } from "./dialogs/Dialog";
import { Field } from "./Field";
import { variableNumber } from "./fields";

type Props = { flows: FileFlows; selection: Selection; fonts?: { current: FontSupport | undefined } };
type Type = Variable["type"];

const TYPES: [Type, string][] = [["text", "Texto"], ["number", "Número"], ["color", "Color"], ["image", "Imagen"]];
const typeLabel = (t: Type) => TYPES.find(([v]) => v === t)![1];

const black = (mode: ColorMode): Color => (mode === "cmyk" ? cmyk(0, 0, 0, 100) : rgb(0, 0, 0));
const objects = (n: number) => (n === 1 ? "1 objeto" : `${n} objetos`);

const PEN_ICON = (
  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M17 3a2.83 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />
  </svg>
);

const CLOSE_ICON = (
  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
    <path d="M4 4l8 8M12 4l-8 8" />
  </svg>
);

const GRIP_ICON = (
  <svg width="8" height="12" viewBox="0 0 8 12" fill="currentColor" aria-hidden="true">
    <circle cx="2" cy="2" r="1.1" />
    <circle cx="6" cy="2" r="1.1" />
    <circle cx="2" cy="6" r="1.1" />
    <circle cx="6" cy="6" r="1.1" />
    <circle cx="2" cy="10" r="1.1" />
    <circle cx="6" cy="10" r="1.1" />
  </svg>
);

const PLACE_ICON = (
  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="2.2" y="2.2" width="11.6" height="11.6" rx="2" />
    <path d="M8 5.2v5.6M5.2 8h5.6" />
  </svg>
);

/** Why `name` cannot be a variable's name (null: it can). `keep`: the name being renamed. */
export function nameProblem(name: string, variables: readonly Variable[], keep?: string): string | null {
  if (name === "") return "Escribí un nombre";
  if (!VARIABLE_NAME_RE.test(name)) return "solo minúsculas, números y _; empieza con letra";
  if (name !== keep && variables.some((v) => v.name === name)) return "ya existe";
  return null;
}

/** The asset of an image variable as a small picture (a gray box while it loads or fails). */
function Thumb({ path, id }: { path: string | null; id: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (path === null || typeof URL.createObjectURL !== "function") return;
    let live = true;
    let made: string | null = null;
    fetchAsset(path, id).then(
      (bytes) => {
        if (!live) return;
        made = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>]));
        setUrl(made);
      },
      () => {},
    );
    return () => {
      live = false;
      if (made !== null) URL.revokeObjectURL(made);
    };
  }, [path, id]);
  return url === null ? <span className="chip var-thumb" aria-hidden="true" /> : <img className="chip var-thumb" src={url} alt="" />;
}

/** The images of the document as a list, the picture of the chosen one and "Importar imagen…". */
function ImageValue({ doc, path, value, label, onPick, flows }: {
  doc: VectorDocument;
  path: string | null;
  value: string | null;
  label: string;
  onPick(id: string): void;
  flows: FileFlows;
}) {
  const images = Object.values(doc.assets).filter((a) => a.kind === "image");
  return (
    <div className="var-image">
      {value !== null && <Thumb path={path} id={value} />}
      <select className="vin" aria-label={label} value={value ?? ""} onChange={(e) => e.target.value !== "" && onPick(e.target.value)}>
        {value === null && <option value="" disabled>Elegir imagen…</option>}
        {value !== null && !images.some((a) => a.id === value) && <option value={value}>{value}</option>}
        {images.map((a) => (
          <option key={a.id} value={a.id}>{a.name}</option>
        ))}
      </select>
      <button type="button" className="btn" onClick={() => flows.show({ kind: "import", pickImage: onPick })}>
        Importar imagen…
      </button>
    </div>
  );
}

/** Variables: compact single-row list (`nombre`, `tipo`, insertar, editar, eliminar) + modals to add and edit. */
export function VariablesPanel({ flows, selection, fonts }: Props) {
  const store = useDocStore();
  const view = useContext(ViewContext);
  const { document: doc, path } = useDocSnapshot();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  if (doc === null) return <div className="props" />;

  /** One user action = one exec, after the text being edited on the canvas has committed. */
  const run = async (build: (d: VectorDocument) => Command[], label: string) => {
    await pendingGuards();
    await execEdit(store, build, label);
  };

  const placeOnCanvas = (name: string) => {
    const at = view ? viewCenter(view.viewport) : { x: doc.page.width / 2, y: doc.page.height / 2 };
    void placeVariable(store, selection, name, at, fonts?.current ? { fonts: fonts.current } : undefined);
  };

  const doRemove = (name: string) => {
    setRemoving(null);
    if (editing === name) setEditing(null);
    void run((d) => (d.variables.some((v) => v.name === name) ? [removeVariableCommands(d, name)] : []), "Eliminar variable");
  };
  const askRemove = (name: string) => {
    if (variableUsage(doc, name).length === 0) doRemove(name);
    else setRemoving(name);
  };
  const select = (name: string) => {
    selection.set(variableUsage(doc, name).filter((id) => isEditable(doc, id)));
  };

  const saveEdit = (original: Variable, nextName: string, nextValue: Variable["value"]) => {
    setEditing(null);
    const renamed = nextName !== original.name;
    const valueChanged = JSON.stringify(nextValue) !== JSON.stringify(original.value);
    if (!renamed && !valueChanged) return;
    const label = renamed && !valueChanged ? "Renombrar variable" : "Variable";
    void run((d) => {
      if (!d.variables.some((v) => v.name === original.name)) return [];
      const cmds: Command[] = [];
      if (renamed) cmds.push(renameVariableCommands(d, original.name, nextName));
      if (valueChanged) cmds.push({ type: "setVariable", name: renamed ? nextName : original.name, value: nextValue });
      return cmds;
    }, label);
  };

  const editingVar = editing === null ? null : (doc.variables.find((v) => v.name === editing) ?? null);
  const using = removing === null ? 0 : variableUsage(doc, removing).length;

  return (
    <div className="props variables">
      <div className="layers-head">
        <button type="button" className="btn" aria-expanded={adding} onClick={() => setAdding(!adding)}>
          + Variable
        </button>
      </div>
      {adding && (
        <AddForm
          doc={doc}
          path={path}
          flows={flows}
          onCancel={() => setAdding(false)}
          onAdd={(variable) => {
            setAdding(false);
            void run(() => [{ type: "addVariable", variable }], "Agregar variable");
          }}
        />
      )}
      {doc.variables.length === 0 && !adding && <div className="hint">Todavía no hay variables.</div>}
      {doc.variables.length > 0 && (
        <ul className="var-list">
          {doc.variables.map((v) => (
            <VariableRow
              key={v.name}
              variable={v}
              used={variableUsage(doc, v.name).length}
              onPlace={() => placeOnCanvas(v.name)}
              onEdit={() => setEditing(v.name)}
              onRemove={() => askRemove(v.name)}
            />
          ))}
        </ul>
      )}
      {editingVar !== null && (
        <EditVariableDialog
          key={editingVar.name}
          doc={doc}
          path={path}
          flows={flows}
          variable={editingVar}
          used={variableUsage(doc, editingVar.name).length}
          onSelect={() => {
            select(editingVar.name);
            setEditing(null);
          }}
          onCancel={() => setEditing(null)}
          onSave={(nextName, nextValue) => saveEdit(editingVar, nextName, nextValue)}
        />
      )}
      {removing !== null && (
        <Dialog
          title="¿Eliminar la variable?"
          onCancel={() => setRemoving(null)}
          footer={
            <>
              <button type="button" className="btn" data-autofocus onClick={() => setRemoving(null)}>
                Cancelar
              </button>
              <button type="button" className="btn dan" onClick={() => doRemove(removing)}>
                Eliminar
              </button>
            </>
          }
        >
          <p>{`La ${using === 1 ? "usa" : "usan"} ${objects(using)}. ${using === 1 ? "Va" : "Van"} a quedar con su valor actual.`}</p>
        </Dialog>
      )}
    </div>
  );
}

type RowProps = {
  variable: Variable;
  used: number;
  onPlace(): void;
  onEdit(): void;
  onRemove(): void;
};

function VariableRow({ variable: v, used, onPlace, onEdit, onRemove }: RowProps) {
  const [dragging, setDragging] = useState(false);
  const placeable = isPlaceableVariable(v);
  const rowTitle = placeable
    ? `${v.name} · ${typeLabel(v.type)} · usada en ${objects(used)} (arrastrá a la hoja para insertar o a la terminal para mencionar · doble clic para editar)`
    : `${v.name} · ${typeLabel(v.type)} · usada en ${objects(used)} (doble clic para editar)`;

  return (
    <li
      className={`var-row${placeable ? " is-draggable" : ""}${dragging ? " is-dragging" : ""}`}
      draggable={placeable}
      onDragStart={
        placeable
          ? (e) => {
              if ((e.target as HTMLElement | null)?.closest("button")) {
                e.preventDefault();
                return;
              }
              e.dataTransfer.setData(VARIABLE_DRAG_MIME, v.name);
              e.dataTransfer.setData(AGENT_MENTION_MIME, formatVariableMention(v));
              if (v.type === "text" || v.type === "number") {
                e.dataTransfer.setData("text/plain", `{{${v.name}}}`);
              }
              e.dataTransfer.effectAllowed = "copy";
              setDragging(true);
            }
          : undefined
      }
      onDragEnd={placeable ? () => setDragging(false) : undefined}
    >
      <div className="var-head">
        {placeable && (
          <span className="var-grip" aria-hidden="true" title="Arrastrá a la hoja para insertar">
            {GRIP_ICON}
          </span>
        )}
        <span className="var-name" title={rowTitle} onDoubleClick={onEdit}>
          {v.name}
        </span>
        <span className="var-type">{typeLabel(v.type)}</span>
        {placeable && (
          <button
            type="button"
            className="var-icon-btn"
            aria-label={`Insertar ${v.name} en la hoja`}
            title="Insertar en la hoja (o arrastrá al lienzo)"
            onClick={onPlace}
          >
            {PLACE_ICON}
          </button>
        )}
        <button
          type="button"
          className="var-icon-btn"
          aria-label={`Editar variable ${v.name}`}
          title="Editar variable"
          onClick={onEdit}
        >
          {PEN_ICON}
        </button>
        <button
          type="button"
          className="var-icon-btn dan"
          aria-label={`Eliminar variable ${v.name}`}
          title="Eliminar variable"
          onClick={onRemove}
        >
          {CLOSE_ICON}
        </button>
      </div>
    </li>
  );
}

function EditVariableDialog({
  doc,
  path,
  flows,
  variable: v,
  used,
  onSelect,
  onCancel,
  onSave,
}: {
  doc: VectorDocument;
  path: string | null;
  flows: FileFlows;
  variable: Variable;
  used: number;
  onSelect(): void;
  onCancel(): void;
  onSave(nextName: string, nextValue: Variable["value"]): void;
}) {
  const store = useDocStore();
  const [name, setName] = useState(v.name);
  const [textVal, setTextVal] = useState(v.type === "text" ? v.value : "");
  const [numText, setNumText] = useState(v.type === "number" ? variableNumber.format(v.value) : "0");
  const [colorVal, setColorVal] = useState<Color>(() => (v.type === "color" ? v.value : black(doc.colorMode)));
  const [imageVal, setImageVal] = useState<string | null>(v.type === "image" ? v.value : null);

  // Mirrors the latest typed numeric text so Enter in a Field commits and saves in one event.
  const latestNum = useRef(numText);
  const putNum = (t: string) => {
    latestNum.current = t;
    setNumText(t);
  };

  useEffect(() => () => store.setPreview(null), [store]);

  const parsedNum = v.type === "number" ? variableNumber.parse(numText) : 0;
  const nameErr = nameProblem(name, doc.variables, v.name);
  const valueErr =
    v.type === "number" && parsedNum === null
      ? "Escribí un número válido"
      : v.type === "image" && imageVal === null
        ? "Elegí una imagen"
        : null;
  const ok = nameErr === null && valueErr === null;

  const commit = () => {
    if (nameErr !== null) return;
    if (v.type === "text") {
      onSave(name, textVal);
    } else if (v.type === "number") {
      const n = variableNumber.parse(latestNum.current);
      if (n === null) return;
      onSave(name, n);
    } else if (v.type === "color") {
      store.setPreview(null);
      onSave(name, colorVal);
    } else if (v.type === "image" && imageVal !== null) {
      onSave(name, imageVal);
    }
  };

  const label = `Valor de ${v.name}`;
  const previewColor = (update: ((c: Color | null) => Color | null) | null) => {
    const next = update?.(colorVal) ?? null;
    store.setPreview(next === null ? null : [{ type: "setVariable", name: v.name, value: next }]);
  };

  return (
    <Dialog
      title={`Editar variable`}
      subtitle={typeLabel(v.type)}
      onCancel={onCancel}
      onDefault={commit}
      canDefault={ok}
      footer={
        <>
          <button type="button" className="btn push-left" onClick={onSelect} disabled={used === 0}>
            {`Usada en ${objects(used)}`}
          </button>
          <button type="button" className="btn" onClick={onCancel}>
            Cancelar
          </button>
          <button type="button" className="btn pri" disabled={!ok} onClick={commit}>
            Guardar
          </button>
        </>
      }
    >
      <div className="var-form" role="group" aria-label={`Editar variable ${v.name}`}>
        <label className="lbl">
          Nombre
          <input
            className="vin"
            aria-label={`Renombrar ${v.name}`}
            aria-invalid={nameErr !== null}
            spellCheck={false}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        {nameErr !== null && <div className="field-error">{nameErr}</div>}

        <div className="lbl">
          Valor
          {v.type === "text" && (
            <input
              className="vin"
              data-autofocus
              aria-label={label}
              value={textVal}
              onChange={(e) => setTextVal(e.target.value)}
            />
          )}
          {v.type === "number" && (
            <Field
              label={label}
              number={variableNumber}
              value={numText}
              style={{ width: "100%" }}
              onCommit={(t) => {
                putNum(t);
                return variableNumber.parse(t) !== null;
              }}
            />
          )}
          {v.type === "color" && (
            <ColorField
              mode={doc.colorMode}
              colors={[colorVal]}
              what={`variable ${v.name}`}
              noneLabel="Sin color"
              allowNone={false}
              onChange={(update) => {
                const next = update(colorVal);
                if (next !== null) setColorVal(next);
              }}
              onPreview={previewColor}
            />
          )}
          {v.type === "image" && (
            <ImageValue
              doc={doc}
              path={path}
              value={imageVal}
              label={label}
              onPick={setImageVal}
              flows={flows}
            />
          )}
        </div>
        {valueErr !== null && <div className="field-error">{valueErr}</div>}
      </div>
    </Dialog>
  );
}

type Initial = { type: Type; text: string; number: number; color: Color; image: string | null };

function AddForm({ doc, path, flows, onAdd, onCancel }: {
  doc: VectorDocument;
  path: string | null;
  flows: FileFlows;
  onAdd(v: Variable): void;
  onCancel(): void;
}) {
  const [name, setName] = useState("");
  const [init, setInit] = useState<Initial>({ type: "text", text: "", number: 0, color: black(doc.colorMode), image: null });
  const problem = nameProblem(name, doc.variables) ?? (init.type === "image" && init.image === null ? "Elegí una imagen" : null);
  const build = (): Variable | null => {
    if (problem !== null) return null;
    switch (init.type) {
      case "text":
        return { name, type: "text", value: init.text };
      case "number":
        return { name, type: "number", value: init.number };
      case "color":
        return { name, type: "color", value: init.color };
      case "image":
        return { name, type: "image", value: init.image! };
    }
  };
  const submit = () => {
    const v = build();
    if (v !== null) onAdd(v);
  };
  return (
    <Dialog
      title="Nueva variable"
      onCancel={onCancel}
      footer={
        <>
          <button type="button" className="btn" onClick={onCancel}>
            Cancelar
          </button>
          <button type="button" className="btn pri" disabled={problem !== null} onClick={submit}>
            Agregar
          </button>
        </>
      }
    >
      <div className="var-form" role="group" aria-label="Nueva variable">
        <label className="lbl">
          Nombre
          <input
            className="vin"
            data-autofocus
            aria-label="Nombre de la variable"
            placeholder="ej. titulo_caja"
            aria-invalid={name !== "" && nameProblem(name, doc.variables) !== null}
            aria-describedby="var-problem"
            spellCheck={false}
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                submit();
              }
            }}
          />
        </label>
        <div id="var-problem" className={name === "" ? "hint" : "field-error"}>
          {problem ??
            (init.type === "image"
              ? "Arrastrala a la hoja para crear la imagen o vinculala a una existente."
              : init.type === "color"
                ? "Se vincula al relleno o trazo de cualquier objeto."
                : `Se inserta como {{${name}}} o arrastrándola a la hoja.`)}
        </div>

        <div className="lbl">
          Tipo
          <div className="seg-group" role="radiogroup" aria-label="Tipo">
            {TYPES.map(([t, text]) => (
              <button
                key={t}
                type="button"
                role="radio"
                className="seg-btn"
                aria-checked={init.type === t}
                onClick={() => setInit({ ...init, type: t })}
              >
                {text}
              </button>
            ))}
          </div>
        </div>

        <div className="lbl">
          Valor inicial
          {init.type === "text" && (
            <Field label="Valor inicial" value={init.text} onCommit={(t) => (setInit({ ...init, text: t }), true)} />
          )}
          {init.type === "number" && (
            <Field
              label="Valor inicial"
              number={variableNumber}
              value={variableNumber.format(init.number)}
              onCommit={(t) => {
                const n = variableNumber.parse(t);
                if (n === null) return false;
                setInit({ ...init, number: n });
                return true;
              }}
            />
          )}
          {init.type === "color" && (
            <ColorField
              mode={doc.colorMode}
              colors={[init.color]}
              what="valor inicial"
              noneLabel="Sin color"
              allowNone={false}
              onChange={(update) => {
                const next = update(init.color);
                if (next !== null) setInit({ ...init, color: next });
              }}
              onPreview={() => {}}
            />
          )}
          {init.type === "image" && (
            <ImageValue
              doc={doc}
              path={path}
              value={init.image}
              label="Imagen inicial"
              onPick={(id) => setInit((i) => ({ ...i, image: id }))}
              flows={flows}
            />
          )}
        </div>
      </div>
    </Dialog>
  );
}
