import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ColorMode } from "@vector/core";
import { baseName, joinPath, stem, tildePath, vctName, type FileFlows } from "../../actions/file";
import type { CloudIndexEntry, DirEntry } from "../../net/api";
import { Affix, filtered, useRefuse } from "../Field";
import { formatLength, size } from "../fields";
import { matchingPresetId, PAGE_PRESETS } from "../page-presets";
import { Dialog } from "./Dialog";
import { FolderBrowser, useFolder } from "./FolderBrowser";

const QUICK_NEW_PRESETS = ["a4-l", "a4-p", "a3-l", "a5-p", "letter-p", "sq-200"] as const;

const BAD_NAME = /[/\0]/;
const BAD_FOLDER = /(^\/|\/$|\.\.|\\|\0)/;

/**
 * *Nuevo documento*: name, size in mm (297 × 210), color mode (CMYK), destination (Local or Mi Nube)
 * and, optionally, a global cloud template or local `.vctt`/`.vct` template.
 */
export function NewDialog({
  flows,
  initialTemplate,
  initialPreset,
}: {
  flows: FileFlows;
  initialTemplate?: string;
  initialPreset?: string;
}) {
  const snap = useSyncExternalStore(flows.subscribe, flows.getSnapshot);
  const cloudEnabled = flows.api.cloud !== undefined && snap.cloud?.enabled === true;
  const startPreset = initialPreset ? PAGE_PRESETS.find((p) => p.id === initialPreset) : undefined;

  const folder = useFolder(flows);
  const [dest, setDest] = useState<"local" | "cloud">("local");
  const [cloudFolder, setCloudFolder] = useState("");
  const [name, setName] = useState("sin-titulo");
  const [width, setWidth] = useState(() => (startPreset ? formatLength(startPreset.width) : "297"));
  const [height, setHeight] = useState(() => (startPreset ? formatLength(startPreset.height) : "210"));
  const [mode, setMode] = useState<ColorMode>("cmyk");
  const [useTemplate, setUseTemplate] = useState(initialTemplate !== undefined);
  const [template, setTemplate] = useState<string | null>(initialTemplate ?? null);
  /** Picking a local template file. */
  const [picking, setPicking] = useState(false);
  const [pick, setPick] = useState<DirEntry | null>(null);
  const [globalTemplates, setGlobalTemplates] = useState<CloudIndexEntry[]>([]);

  useEffect(() => {
    if (!flows.api.cloud) return;
    let live = true;
    flows.api.cloud.listItems("template").then(
      (list) => live && setGlobalTemplates(list.filter((t) => t.localPath !== undefined)),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [flows]);

  const dir = folder.listing?.dir;
  const nameText = stem(name.trim());
  const fileName = vctName(nameText);
  const cleanCloudFolder = cloudFolder.trim().replace(/^\/+|\/+$/g, "");
  const cloudFolderOk = cleanCloudFolder === "" || !BAD_FOLDER.test(cleanCloudFolder);
  const cloudId = cleanCloudFolder === "" ? fileName : `${cleanCloudFolder}/${fileName}`;

  const existsLocal = dest === "local" && (folder.listing?.entries.some((e) => e.name === fileName) ?? false);
  const nameOk = nameText !== "" && !BAD_NAME.test(nameText) && nameText !== "." && nameText !== ".." && !existsLocal;
  const w = size.parse(width);
  const h = size.parse(height);
  const sizeOk = (n: number | null) => n !== null && n > 0;
  const templateOk = !useTemplate || template !== null;
  const destOk = dest === "cloud" ? cloudEnabled && cloudFolderOk : dir !== undefined;
  const ok = destOk && nameOk && templateOk && (useTemplate || (sizeOk(w) && sizeOk(h)));

  const create = () => {
    if (!ok) return;
    void flows.create({
      ...(dest === "cloud" ? { cloudId } : { dir: dir! }),
      name: nameText,
      width: w ?? 0,
      height: h ?? 0,
      colorMode: mode,
      ...(useTemplate && template !== null ? { template } : {}),
    });
  };

  if (picking) {
    return (
      <TemplatePicker
        flows={flows}
        pick={pick}
        setPick={setPick}
        done={(t) => {
          if (t !== null) {
            setTemplate(t);
            setUseTemplate(true);
          }
          setPick(null);
          setPicking(false);
        }}
      />
    );
  }

  const activePreset = sizeOk(w) && sizeOk(h) ? matchingPresetId({ width: w!, height: h! }) : "custom";

  return (
    <Dialog
      title="Nuevo documento"
      className="xl"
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
      <div className="dlg-cols">
        <div className="dlg-col">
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
          {existsLocal && <div className="field-error">Ya existe un archivo con ese nombre en esta carpeta</div>}

          <div className="dlg-card">
            <div className="dlg-card-title">Página y color</div>
            <div className="preset-pills" role="group" aria-label="Formatos rápidos">
              {QUICK_NEW_PRESETS.map((id) => {
                const p = PAGE_PRESETS.find((x) => x.id === id);
                if (!p) return null;
                return (
                  <button
                    key={p.id}
                    type="button"
                    disabled={useTemplate}
                    className={activePreset === p.id ? "preset-pill active" : "preset-pill"}
                    onClick={() => {
                      setWidth(formatLength(p.width));
                      setHeight(formatLength(p.height));
                    }}
                  >
                    {p.label.split(" (")[0]}
                  </button>
                );
              })}
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr auto", gap: 8, alignItems: "end" }}>
              <SizeInput label="Ancho" text={width} setText={setWidth} disabled={useTemplate} ok={useTemplate || sizeOk(w)} />
              <SizeInput label="Alto" text={height} setText={setHeight} disabled={useTemplate} ok={useTemplate || sizeOk(h)} />
              <button
                type="button"
                className="btn"
                style={{ height: 30, padding: "0 9px" }}
                aria-label="Invertir orientación"
                title="Invertir orientación"
                disabled={useTemplate || width === height}
                onClick={() => {
                  const prevW = width;
                  setWidth(height);
                  setHeight(prevW);
                }}
              >
                ⇄
              </button>
            </div>
            <div className="lbl" role="group" aria-label="Modo de color">
              Modo de color
              <div className="seg-group">
                {(["rgb", "cmyk"] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    className="seg-btn"
                    aria-pressed={mode === m}
                    disabled={useTemplate}
                    onClick={() => setMode(m)}
                  >
                    {m === "rgb" ? "RGB" : "CMYK"}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {globalTemplates.length > 0 && (
            <div className="lbl">
              Plantillas globales
              <div className="cloud-tpl-strip" role="listbox" aria-label="Plantillas globales">
                {globalTemplates.map((t) => {
                  const active = useTemplate && template === t.localPath;
                  const preview = t.hasPreview && flows.api.cloud ? flows.api.cloud.previewUrl("template", t.id, t.localHash) : null;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      role="option"
                      aria-selected={active}
                      className={`cloud-tpl-chip${active ? " selected" : ""}`}
                      onClick={() => {
                        if (active) {
                          setUseTemplate(false);
                          setTemplate(null);
                        } else if (t.localPath) {
                          setTemplate(t.localPath);
                          setUseTemplate(true);
                        }
                      }}
                    >
                      {preview && <img src={preview} alt="" loading="lazy" decoding="async" />}
                      <span>
                        <b>{stem(t.name)}</b>
                        <small>
                          {Math.round(t.widthMm)}×{Math.round(t.heightMm)} mm · {t.colorMode.toUpperCase()}
                        </small>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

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
        </div>

        <div className="dlg-col">
          <div className="lbl">
            Guardar en
            {cloudEnabled && (
              <div className="seg-group">
                <button
                  type="button"
                  className="seg-btn"
                  aria-pressed={dest === "local"}
                  onClick={() => setDest("local")}
                >
                  Local
                </button>
                <button
                  type="button"
                  className="seg-btn"
                  aria-pressed={dest === "cloud"}
                  onClick={() => setDest("cloud")}
                >
                  Mi Nube
                </button>
              </div>
            )}
            {dest === "local" ? (
              <>
                <FolderBrowser folder={folder} selected={null} onSelect={() => {}} label="Carpeta" />
                {dir !== undefined && nameOk && (
                  <span className="hint">Se crea {tildePath(joinPath(dir, fileName), flows.getSnapshot().home)}</span>
                )}
              </>
            ) : (
              <>
                <input
                  className="vin"
                  aria-label="Carpeta en la nube (opcional)"
                  placeholder="Carpeta en la nube (opcional, ej. funko)"
                  value={cloudFolder}
                  aria-invalid={!cloudFolderOk}
                  spellCheck={false}
                  onChange={(e) => setCloudFolder(e.target.value)}
                />
                {nameOk && cloudFolderOk && (
                  <span className="hint">Se crea en Mi Nube: {cloudId} (disponible offline en caché local)</span>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </Dialog>
  );
}

/**
 * A page size in mm: only what can form a size can be typed (a unit too: `20 cm`); leaving the
 * field shows the number in mm.
 */
function SizeInput({
  label,
  text,
  setText,
  disabled,
  ok,
}: {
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

/** The New dialog's second step: pick a local `.vctt` or `.vct` template. */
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
  const chosen = (pick?.kind === "vctt" || pick?.kind === "vct") && dir !== undefined ? joinPath(dir, pick.name) : null;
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
