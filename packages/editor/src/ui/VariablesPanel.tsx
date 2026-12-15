import { useEffect, useState } from "react";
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
import { pendingGuards } from "../actions/registry";
import { useDocSnapshot, useDocStore } from "../doc/store-context";
import { execEdit } from "../edit/run-edit";
import type { Selection } from "../edit/selection";
import { fetchAsset } from "../net/api";
import { ColorField } from "./ColorField";
import { Dialog } from "./dialogs/Dialog";
import { Field } from "./Field";
import { variableNumber } from "./fields";

type Props = { flows: FileFlows; selection: Selection };
type Type = Variable["type"];

const TYPES: [Type, string][] = [["text", "Texto"], ["number", "Número"], ["color", "Color"], ["image", "Imagen"]];
const typeLabel = (t: Type) => TYPES.find(([v]) => v === t)![1];

const black = (mode: ColorMode): Color => (mode === "cmyk" ? cmyk(0, 0, 0, 100) : rgb(0, 0, 0));
const objects = (n: number) => (n === 1 ? "1 objeto" : `${n} objetos`);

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

/** Variables: the document's list with editable values, and the form to add one. */
export function VariablesPanel({ flows, selection }: Props) {
  const store = useDocStore();
  const { document: doc, path } = useDocSnapshot();
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  if (doc === null) return <div className="props" />;

  /** One user action = one exec, after the text being edited on the canvas has committed. */
  const run = async (build: (d: VectorDocument) => Command[], label: string) => {
    await pendingGuards();
    await execEdit(store, build, label);
  };
  const setValue = (name: string, value: Variable["value"]) =>
    void run((d) => (d.variables.some((v) => v.name === name) ? [{ type: "setVariable", name, value }] : []), "Variable");

  const doRemove = (name: string) => {
    setRemoving(null);
    void run((d) => (d.variables.some((v) => v.name === name) ? [removeVariableCommands(d, name)] : []), "Eliminar variable");
  };
  const askRemove = (name: string) => {
    if (variableUsage(doc, name).length === 0) doRemove(name);
    else setRemoving(name);
  };
  const select = (name: string) => {
    selection.set(variableUsage(doc, name).filter((id) => isEditable(doc, id)));
  };
  const rename = (from: string, to: string) =>
    void run((d) => (d.variables.some((v) => v.name === from) ? [renameVariableCommands(d, from, to)] : []), "Renombrar variable");

  const using = removing === null ? 0 : variableUsage(doc, removing).length;
  return (
    <div className="props variables">
      <div className="layers-head">
        <span className="prop-title">Variables</span>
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
      <ul className="var-list">
        {doc.variables.map((v) => (
          <VariableRow
            key={v.name}
            doc={doc}
            path={path}
            flows={flows}
            variable={v}
            used={variableUsage(doc, v.name).length}
            onSelect={() => select(v.name)}
            onSet={(value) => setValue(v.name, value)}
            onRename={(to) => rename(v.name, to)}
            onRemove={() => askRemove(v.name)}
          />
        ))}
      </ul>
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
  doc: VectorDocument;
  path: string | null;
  flows: FileFlows;
  variable: Variable;
  used: number;
  onSelect(): void;
  onSet(value: Variable["value"]): void;
  onRename(to: string): void;
  onRemove(): void;
};

function VariableRow({ doc, path, flows, variable: v, used, onSelect, onSet, onRename, onRemove }: RowProps) {
  const [renaming, setRenaming] = useState<string | null>(null);
  const problem = renaming === null ? null : nameProblem(renaming, doc.variables, v.name);
  const finish = (accept: boolean) => {
    const to = renaming;
    setRenaming(null);
    if (accept && to !== null && to !== v.name && nameProblem(to, doc.variables, v.name) === null) onRename(to);
  };
  return (
    <li className="var-row">
      <div className="var-head">
        {renaming === null ? (
          <span className="var-name" title="Doble clic para renombrar" onDoubleClick={() => setRenaming(v.name)}>
            {v.name}
          </span>
        ) : (
          <input
            className="vin"
            aria-label={`Renombrar ${v.name}`}
            aria-invalid={problem !== null}
            autoFocus
            value={renaming}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => setRenaming(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                finish(true);
              } else if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                finish(false);
              }
            }}
            onBlur={() => finish(true)}
          />
        )}
        <span className="var-type">{typeLabel(v.type)}</span>
        <button type="button" className="btn" aria-label={`Eliminar variable ${v.name}`} title="Eliminar variable" onClick={onRemove}>
          ✕
        </button>
      </div>
      {problem !== null && <div className="field-error">{problem}</div>}
      <button type="button" className="var-usage" onClick={onSelect} disabled={used === 0}>
        {`usada en ${objects(used)}`}
      </button>
      <ValueEditor doc={doc} path={path} flows={flows} variable={v} onSet={onSet} />
    </li>
  );
}

function ValueEditor({ doc, path, flows, variable: v, onSet }: { doc: VectorDocument; path: string | null; flows: FileFlows; variable: Variable; onSet(value: Variable["value"]): void }) {
  const store = useDocStore();
  const label = `Valor de ${v.name}`;
  switch (v.type) {
    case "text":
      return <Field label={label} value={v.value} style={{ width: "100%" }} onCommit={(t) => (onSet(t), true)} />;
    case "number":
      return (
        <Field label={label} number={variableNumber} value={variableNumber.format(v.value)} style={{ width: "100%" }}
          onCommit={(t) => {
            const n = variableNumber.parse(t);
            if (n === null) return false;
            onSet(n);
            return true;
          }} />
      );
    case "color": {
      const preview = (update: ((c: Color | null) => Color | null) | null) => {
        const next = update?.(v.value) ?? null;
        store.setPreview(next === null ? null : [{ type: "setVariable", name: v.name, value: next }]);
      };
      return (
        <ColorField
          mode={doc.colorMode}
          colors={[v.value]}
          what={`variable ${v.name}`}
          noneLabel="Sin color"
          allowNone={false}
          onChange={(update) => {
            const next = update(v.value);
            if (next !== null) onSet(next);
          }}
          onPreview={preview}
        />
      );
    }
    case "image":
      return <ImageValue doc={doc} path={path} value={v.value} label={label} onPick={onSet} flows={flows} />;
  }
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
    <div className="prop-group var-form" role="group" aria-label="Nueva variable">
      <input
        className="vin"
        aria-label="Nombre de la variable"
        placeholder="nombre"
        aria-invalid={name !== "" && nameProblem(name, doc.variables) !== null}
        aria-describedby="var-problem"
        autoFocus
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            submit();
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onCancel();
          }
        }}
      />
      <div id="var-problem" className={name === "" ? "hint" : "field-error"}>{problem}</div>
      <select className="vin" aria-label="Tipo" value={init.type} onChange={(e) => setInit({ ...init, type: e.target.value as Type })}>
        {TYPES.map(([t, text]) => (
          <option key={t} value={t}>{text}</option>
        ))}
      </select>
      {init.type === "text" && <Field label="Valor inicial" value={init.text} onCommit={(t) => (setInit({ ...init, text: t }), true)} />}
      {init.type === "number" && (
        <Field label="Valor inicial" number={variableNumber} value={variableNumber.format(init.number)}
          onCommit={(t) => {
            const n = variableNumber.parse(t);
            if (n === null) return false;
            setInit({ ...init, number: n });
            return true;
          }} />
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
        <ImageValue doc={doc} path={path} value={init.image} label="Imagen inicial" onPick={(id) => setInit((i) => ({ ...i, image: id }))} flows={flows} />
      )}
      <div className="confirm-actions">
        <button type="button" className="btn" onClick={onCancel}>
          Cancelar
        </button>
        <button type="button" className="btn pri" disabled={problem !== null} onClick={submit}>
          Agregar
        </button>
      </div>
    </div>
  );
}
