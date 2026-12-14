import { useRef, useState } from "react";
import type { ColorMode } from "@vector/core";
import { baseName, joinPath, stem, tildePath, vctName, type FileFlows } from "../../actions/file";
import type { DirEntry } from "../../net/api";
import { Affix, filtered, useRefuse } from "../Field";
import { size } from "../fields";
import { Dialog } from "./Dialog";
import { FolderBrowser, useFolder } from "./FolderBrowser";

const BAD_NAME = /[/\0]/;

/**
 * *Nuevo documento*: name, size in mm (297 × 210), color mode (CMYK), the folder to save it in and,
 * optionally, a template (a `.vct` picked with the same browser; it sets size and mode).
 */
export function NewDialog({ flows }: { flows: FileFlows }) {
  const folder = useFolder(flows);
  const [name, setName] = useState("sin-titulo");
  const [width, setWidth] = useState("297");
  const [height, setHeight] = useState("210");
  const [mode, setMode] = useState<ColorMode>("cmyk");
  const [useTemplate, setUseTemplate] = useState(false);
  const [template, setTemplate] = useState<string | null>(null);
  /** Picking the template: the browser lists `.vct` files to choose from instead of the folder. */
  const [picking, setPicking] = useState(false);
  const [pick, setPick] = useState<DirEntry | null>(null);

  const dir = folder.listing?.dir;
  const fileName = vctName(stem(name.trim()));
  const nameText = stem(name.trim());
  const exists = folder.listing?.entries.some((e) => e.name === fileName) ?? false;
  const nameOk = nameText !== "" && !BAD_NAME.test(nameText) && nameText !== "." && nameText !== ".." && !exists;
  const w = size.parse(width);
  const h = size.parse(height);
  const sizeOk = (n: number | null) => n !== null && n > 0;
  const templateOk = !useTemplate || template !== null;
  const ok = dir !== undefined && nameOk && templateOk && (useTemplate || (sizeOk(w) && sizeOk(h)));

  const create = () => {
    if (!ok || dir === undefined) return;
    void flows.create({
      dir,
      name: nameText,
      width: w ?? 0,
      height: h ?? 0,
      colorMode: mode,
      ...(useTemplate && template !== null ? { template } : {}),
    });
  };

  if (picking) return <TemplatePicker flows={flows} pick={pick} setPick={setPick} done={(t) => {
    if (t !== null) {
      setTemplate(t);
      setUseTemplate(true);
    }
    setPick(null);
    setPicking(false);
  }} />;

  return (
    <Dialog
      title="Nuevo documento"
      onCancel={() => flows.dismiss()}
      onDefault={create}
      canDefault={ok}
      footer={
        <>
          <button type="button" className="btn" onClick={() => flows.dismiss()}>
            Cancelar
          </button>
          <button type="button" className="btn pri" disabled={!ok} onClick={create}>
            Crear
          </button>
        </>
      }
    >
      <label className="lbl">
        Nombre
        <input
          className="vin"
          data-autofocus
          value={name}
          spellCheck={false}
          aria-invalid={!nameOk}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      {exists && <div className="field-error">Ya existe un archivo con ese nombre en esta carpeta</div>}
      <div className="row2">
        <SizeInput label="Ancho" text={width} setText={setWidth} disabled={useTemplate} ok={useTemplate || sizeOk(w)} />
        <SizeInput label="Alto" text={height} setText={setHeight} disabled={useTemplate} ok={useTemplate || sizeOk(h)} />
      </div>
      <div className="lbl" role="group" aria-label="Modo de color">
        Modo de color
        <div className="row2 tight">
          {(["rgb", "cmyk"] as const).map((m) => (
            <button
              key={m}
              type="button"
              className={mode === m ? "btn pri" : "btn"}
              aria-pressed={mode === m}
              disabled={useTemplate}
              onClick={() => setMode(m)}
            >
              {m === "rgb" ? "RGB" : "CMYK"}
            </button>
          ))}
        </div>
      </div>
      <div className="lbl">
        Guardar en
        <FolderBrowser folder={folder} selected={null} onSelect={() => {}} label="Carpeta" />
        {dir !== undefined && nameOk && <span className="hint">Se crea {tildePath(joinPath(dir, fileName), flows.getSnapshot().home)}</span>}
      </div>
      <div className="template-row">
        <label className="chk">
          <input
            type="checkbox"
            checked={useTemplate}
            onChange={(e) => {
              if (e.target.checked && template === null) setPicking(true);
              else setUseTemplate(e.target.checked);
            }}
          />
          {template === null ? "Desde plantilla" : `Desde plantilla: ${baseName(template)}`}
        </label>
        {template !== null && (
          <button type="button" className="btn" onClick={() => setPicking(true)}>
            Elegir otra…
          </button>
        )}
      </div>
    </Dialog>
  );
}

/**
 * A page size in mm: only what can form a size can be typed (a unit too: `20 cm`); leaving the
 * field shows the number in mm.
 */
function SizeInput({ label, text, setText, disabled, ok }: {
  label: string;
  text: string;
  setText(text: string): void;
  disabled: boolean;
  ok: boolean;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useRefuse(ref, size.allowed);
  return (
    <label className="lbl">
      {label}
      <Affix unit={size.unit}>
        <input
          ref={ref}
          className="vin"
          aria-label={label}
          value={text}
          disabled={disabled}
          aria-invalid={!ok}
          onChange={(e) => setText(filtered(e.currentTarget, size.allowed))}
          onBlur={() => {
            const n = size.parse(text);
            if (n !== null) setText(size.format(n));
          }}
        />
      </Affix>
    </label>
  );
}

/** The New dialog's second step: pick the template `.vct`. */
function TemplatePicker({
  flows,
  pick,
  setPick,
  done,
}: {
  flows: FileFlows;
  pick: DirEntry | null;
  setPick(e: DirEntry | null): void;
  done(template: string | null): void;
}) {
  const folder = useFolder(flows);
  const dir = folder.listing?.dir;
  const chosen = pick?.kind === "vct" && dir !== undefined ? joinPath(dir, pick.name) : null;
  return (
    <Dialog
      title="Elegir plantilla"
      className="wide"
      onCancel={() => done(null)}
      onDefault={() => done(chosen)}
      canDefault={chosen !== null}
      footer={
        <>
          <button type="button" className="btn" onClick={() => done(null)}>
            Cancelar
          </button>
          <button type="button" className="btn pri" disabled={chosen === null} onClick={() => done(chosen)}>
            Usar plantilla
          </button>
        </>
      }
    >
      <FolderBrowser
        folder={folder}
        selected={pick?.name ?? null}
        onSelect={setPick}
        onActivate={(e) => dir !== undefined && done(joinPath(dir, e.name))}
      />
    </Dialog>
  );
}
