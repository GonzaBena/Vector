import { useEffect, useMemo, useRef, useState } from "react";
import { gridColumns, MAX_ARTBOARDS, type ArtboardLayoutSpec, type Bleed, type ColorMode } from "@vector/core";
import { baseName, joinPath, stem, type FileFlows } from "../../actions/file";
import type { CloudIndexEntry, DirEntry } from "../../net/api";
import { BleedFields, hasBleed, NO_BLEED } from "../BleedFields";
import { Affix, filtered, useRefuse } from "../Field";
import { formatLength, size } from "../fields";
import {
  DEFAULT_RECENT_PRESETS,
  findNewDocPreset,
  NEW_DOC_PRESETS,
  presetName,
  readRecentPresets,
  rememberPreset,
  type NewDocPreset,
} from "../page-presets";
import { Dialog } from "./Dialog";
import { FolderBrowser, useFolder } from "./FolderBrowser";

const BAD_NAME = /[/\0]/;
const TOL = 0.1;

type Tab = "recent" | "print" | "pack" | "screen" | "tpl";
const TABS: readonly { id: Tab; label: string }[] = [
  { id: "recent", label: "Recientes" },
  { id: "print", label: "Impresión" },
  { id: "pack", label: "Packaging" },
  { id: "screen", label: "Pantalla" },
  { id: "tpl", label: "Plantillas" },
];
const SECTION_TITLE: Record<Tab, string> = {
  recent: "Usados recientemente",
  print: "Papel e impresión",
  pack: "Etiquetas y cartones",
  screen: "Pantalla y redes (px a 96 ppi)",
  tpl: "Plantillas globales y locales",
};

/** `w × h mm` with the app's number format (297 × 210 mm). */
const dims = (w: number, h: number) => `${formatLength(w)} × ${formatLength(h)} mm`;

/**
 * *Nuevo documento*: pick a format from the catalog (or a global/local template) on the left,
 * adjust name, size in mm, orientation and color mode (CMYK) on the right. Creates the document in
 * RAM (no disk file until the user saves).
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
  const startPreset = initialPreset ? NEW_DOC_PRESETS.find((p) => p.id === initialPreset) : undefined;

  const [name, setName] = useState(() => flows.store.nextUntitledName());
  const [width, setWidth] = useState(() => (startPreset ? formatLength(startPreset.width) : "297"));
  const [height, setHeight] = useState(() => (startPreset ? formatLength(startPreset.height) : "210"));
  const [mode, setModeState] = useState<ColorMode>("cmyk");
  /** Once the user picks a color mode by hand, formats stop suggesting one. */
  const modeManual = useRef(false);
  const setMode = (m: ColorMode) => {
    modeManual.current = true;
    setModeState(m);
  };
  const [useTemplate, setUseTemplate] = useState(initialTemplate !== undefined);
  const [template, setTemplate] = useState<string | null>(initialTemplate ?? null);
  const [bleed, setBleed] = useState<Bleed>(NO_BLEED);
  const [bleedOk, setBleedOk] = useState(true);
  const [count, setCount] = useState(1);
  const [arrange, setArrange] = useState<"grid" | "row" | "col">("grid");
  const [gapText, setGapText] = useState("20");
  const gap = size.parse(gapText);
  const gapOk = gap !== null && gap >= 0;
  const columns = arrange === "row" ? count : arrange === "col" ? 1 : gridColumns(count);
  const layout: ArtboardLayoutSpec | undefined = count > 1 && gapOk ? { count, columns, gap } : undefined;
  const [tab, setTab] = useState<Tab>(initialTemplate !== undefined ? "tpl" : startPreset?.category ?? "print");
  const [query, setQuery] = useState("");
  /** Picking a local template file. */
  const [picking, setPicking] = useState(false);
  const [pick, setPick] = useState<DirEntry | null>(null);
  const [globalTemplates, setGlobalTemplates] = useState<CloudIndexEntry[]>([]);
  const recent = useMemo(() => readRecentPresets(), []);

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

  const nameText = stem(name.trim());
  const nameOk = nameText !== "" && !BAD_NAME.test(nameText) && nameText !== "." && nameText !== "..";
  const w = size.parse(width);
  const h = size.parse(height);
  const sizeOk = (n: number | null) => n !== null && n > 0;
  const templateOk = !useTemplate || template !== null;
  const ok = nameOk && templateOk && (useTemplate || (sizeOk(w) && sizeOk(h) && bleedOk && (count === 1 || gapOk)));

  const create = () => {
    if (!ok) return;
    if (!useTemplate && w !== null && h !== null) {
      const hit = findNewDocPreset({ width: w, height: h });
      if (hit) rememberPreset(hit.id);
    }
    void flows.create({
      name: nameText,
      width: w ?? 0,
      height: h ?? 0,
      colorMode: mode,
      ...(!useTemplate && hasBleed(bleed) ? { bleed } : {}),
      ...(!useTemplate && layout ? { artboards: layout } : {}),
      ...(useTemplate && template !== null ? { template } : {}),
    });
  };

  const choosePreset = (p: NewDocPreset) => {
    setUseTemplate(false);
    setWidth(formatLength(p.width));
    setHeight(formatLength(p.height));
    if (!modeManual.current) setModeState(p.category === "screen" ? "rgb" : "cmyk");
  };

  const chooseGlobalTemplate = (t: CloudIndexEntry) => {
    if (!t.localPath) return;
    if (useTemplate && template === t.localPath) {
      setUseTemplate(false);
      setTemplate(null);
      return;
    }
    setTemplate(t.localPath);
    setUseTemplate(true);
    setWidth(formatLength(t.widthMm));
    setHeight(formatLength(t.heightMm));
    setModeState(t.colorMode as ColorMode);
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
            setTab("tpl");
          }
          setPick(null);
          setPicking(false);
        }}
      />
    );
  }

  const q = query.trim().toLowerCase();
  const visible: NewDocPreset[] = (() => {
    if (q !== "") {
      const compact = q.replace(/[×\s]/g, "x").replace(",", ".");
      return NEW_DOC_PRESETS.filter(
        (p) => p.label.toLowerCase().includes(q) || `${p.width}x${p.height}`.includes(compact),
      );
    }
    if (tab === "recent") {
      const ids = recent.length > 0 ? recent : DEFAULT_RECENT_PRESETS;
      return ids.flatMap((id) => NEW_DOC_PRESETS.filter((p) => p.id === id));
    }
    return tab === "tpl" ? [] : NEW_DOC_PRESETS.filter((p) => p.category === tab);
  })();
  const showTemplates = q === "" && tab === "tpl";
  const sameSize = (p: { width: number; height: number }) =>
    !useTemplate && w !== null && h !== null && Math.abs(p.width - w) <= TOL && Math.abs(p.height - h) <= TOL;
  const localOnly = template !== null && !globalTemplates.some((t) => t.localPath === template);

  const flip = () => {
    setWidth(height);
    setHeight(width);
  };
  const orient: "p" | "l" | null = sizeOk(w) && sizeOk(h) ? (h! > w! ? "p" : w! > h! ? "l" : null) : null;
  const setOrient = (o: "p" | "l") => {
    if (sizeOk(w) && sizeOk(h) && orient !== o && w !== h) flip();
  };

  const onTabsKey = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    e.preventDefault();
    const i = TABS.findIndex((t) => t.id === tab);
    const next = TABS[(i + (e.key === "ArrowRight" ? 1 : TABS.length - 1)) % TABS.length]!;
    setTab(next.id);
    setQuery("");
    (e.currentTarget.querySelector(`[data-tab="${next.id}"]`) as HTMLElement | null)?.focus();
  };

  return (
    <Dialog
      title="Nuevo documento"
      className="new-dlg"
      onCancel={() => flows.dismiss()}
      onDefault={create}
      canDefault={ok}
      footer={
        <>
          <span className="hint new-foot-hint">Doble clic en un formato crea el documento</span>
          <button type="button" className="btn" onClick={() => flows.show({ kind: "open" })}>
            Abrir archivo existente…
          </button>
          <button type="button" className="btn" onClick={() => flows.dismiss()}>
            Cancelar
          </button>
          <button type="button" className="btn pri" disabled={!ok} onClick={create}>
            Crear
          </button>
        </>
      }
    >
      <div className="new-shell">
        <section className="new-left">
          <div className="new-tabs" role="tablist" aria-label="Categorías de formato" onKeyDown={onTabsKey}>
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                data-tab={t.id}
                aria-selected={q === "" && tab === t.id}
                tabIndex={q === "" && tab === t.id ? 0 : -1}
                className="new-tab"
                onClick={() => {
                  setTab(t.id);
                  setQuery("");
                }}
              >
                {t.label}
              </button>
            ))}
          </div>
          <input
            className="vin new-search"
            type="search"
            aria-label="Buscar formato"
            placeholder="Buscar formato… (A4, etiqueta, 200×200)"
            value={query}
            spellCheck={false}
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className="new-section">{q !== "" ? `Resultados (${visible.length})` : SECTION_TITLE[tab]}</div>
          <div className="new-grid" role="group" aria-label="Formatos">
            {visible.map((p) => (
              <button
                key={p.id}
                type="button"
                className="new-card"
                aria-pressed={sameSize(p)}
                onClick={() => choosePreset(p)}
                onDoubleClick={() => {
                  choosePreset(p);
                  // The state update is async: create from the preset's own values.
                  if (nameOk) {
                    rememberPreset(p.id);
                    const m: ColorMode = modeManual.current ? mode : p.category === "screen" ? "rgb" : "cmyk";
                    void flows.create({ name: nameText, width: p.width, height: p.height, colorMode: m, ...(hasBleed(bleed) && bleedOk ? { bleed } : {}) });
                  }
                }}
              >
                <span className="new-thumb">
                  <PageBox w={p.width} h={p.height} max={72} />
                </span>
                <span className="new-meta">
                  <b>{presetName(p)}</b>
                  <small>{p.px ? `${p.px[0]} × ${p.px[1]} px` : dims(p.width, p.height)}</small>
                </span>
              </button>
            ))}
            {showTemplates && (
              <>
                {localOnly && (
                  <button
                    type="button"
                    role="option"
                    aria-selected={useTemplate}
                    className="new-card"
                    onClick={() => setUseTemplate(!useTemplate)}
                  >
                    <span className="new-thumb">
                      <span className="new-plus">▤</span>
                    </span>
                    <span className="new-meta">
                      <b>{baseName(template)}</b>
                      <small>Plantilla local</small>
                    </span>
                  </button>
                )}
                {globalTemplates.map((t) => {
                  const active = useTemplate && template === t.localPath;
                  const preview =
                    t.hasPreview && flows.api.cloud ? flows.api.cloud.previewUrl("template", t.id, t.localHash) : null;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      role="option"
                      aria-selected={active}
                      className="new-card"
                      onClick={() => chooseGlobalTemplate(t)}
                    >
                      <span className="new-thumb">
                        {preview ? (
                          <img src={preview} alt="" loading="lazy" decoding="async" />
                        ) : (
                          <PageBox w={t.widthMm} h={t.heightMm} max={72} />
                        )}
                      </span>
                      <span className="new-meta">
                        <b>{stem(t.name)}</b>
                        <small>
                          {Math.round(t.widthMm)}×{Math.round(t.heightMm)} mm · {t.colorMode.toUpperCase()}
                        </small>
                      </span>
                    </button>
                  );
                })}
                <button type="button" className="new-card" onClick={() => setPicking(true)}>
                  <span className="new-thumb">
                    <span className="new-plus">+</span>
                  </span>
                  <span className="new-meta">
                    <b>Elegir archivo…</b>
                    <small>.vctt / .vct del disco</small>
                  </span>
                </button>
              </>
            )}
            {visible.length === 0 && !showTemplates && (
              <div className="new-empty">Sin resultados para “{query.trim()}”. Escribí el tamaño a mano en el panel.</div>
            )}
          </div>
        </section>

        <aside className="new-side">
          <div className="dlg-card-title">Detalles</div>
          <div className="new-preview" aria-hidden="true">
            {sizeOk(w) && sizeOk(h) ? <PageBox w={w!} h={h!} max={78} bleed={useTemplate ? undefined : bleed} /> : null}
            <span className="new-dims">{sizeOk(w) && sizeOk(h) ? dims(w!, h!) : "Tamaño no válido"}</span>
          </div>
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
          <div className="new-wh">
            <SizeInput label="Ancho" text={width} setText={setWidth} disabled={useTemplate} ok={useTemplate || sizeOk(w)} />
            <button
              type="button"
              className="btn new-flip"
              aria-label="Invertir orientación"
              title="Invertir orientación"
              disabled={useTemplate || width === height}
              onClick={flip}
            >
              ⇄
            </button>
            <SizeInput label="Alto" text={height} setText={setHeight} disabled={useTemplate} ok={useTemplate || sizeOk(h)} />
          </div>
          <div className="lbl" role="group" aria-label="Orientación">
            Orientación
            <div className="seg-group">
              {(
                [
                  ["p", "Vertical"],
                  ["l", "Horizontal"],
                ] as const
              ).map(([o, label]) => (
                <button
                  key={o}
                  type="button"
                  className="seg-btn"
                  aria-pressed={orient === o}
                  disabled={useTemplate}
                  onClick={() => setOrient(o)}
                >
                  {label}
                </button>
              ))}
            </div>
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
          <details className="new-adv" open={count > 1 ? true : undefined}>
            <summary>Mesas de trabajo{count > 1 ? ` · ${count}` : ""}</summary>
            <div className="new-boards">
              <div className="prop-row">
                <span>Cantidad</span>
                <span className="stepper">
                  <button type="button" className="btn" aria-label="Menos mesas" disabled={useTemplate || count <= 1} onClick={() => setCount((n) => n - 1)}>
                    −
                  </button>
                  <output aria-label="Cantidad de mesas">{count}</output>
                  <button type="button" className="btn" aria-label="Más mesas" disabled={useTemplate || count >= MAX_ARTBOARDS} onClick={() => setCount((n) => n + 1)}>
                    +
                  </button>
                </span>
              </div>
              {count > 1 && !useTemplate && (
                <>
                  <div className="seg" role="group" aria-label="Disposición">
                    {([["grid", "Cuadrícula"], ["row", "Fila"], ["col", "Columna"]] as const).map(([id, label]) => (
                      <button key={id} type="button" className="btn" aria-pressed={arrange === id} onClick={() => setArrange(id)}>
                        {label}
                      </button>
                    ))}
                  </div>
                  <label className="lbl">
                    Separación (mm)
                    <input className="vin" value={gapText} aria-invalid={!gapOk} spellCheck={false} onChange={(e) => setGapText(e.target.value)} onFocus={(e) => e.currentTarget.select()} />
                  </label>
                  <span className="hint">{`${columns} ${columns === 1 ? "columna" : "columnas"} × ${Math.ceil(count / columns)} ${Math.ceil(count / columns) === 1 ? "fila" : "filas"}`}</span>
                </>
              )}
            </div>
          </details>
          <details className="new-adv">
            <summary>Sangrado</summary>
            <BleedFields value={bleed} onChange={setBleed} onValidity={setBleedOk} disabled={useTemplate} />
          </details>
          {useTemplate && template !== null ? (
            <div className="new-tpl-note">
              <span>Desde plantilla: {baseName(template)}</span>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setUseTemplate(false);
                  setTemplate(null);
                }}
              >
                Quitar
              </button>
            </div>
          ) : (
            <span className="hint">Se crea en memoria sin escribir en disco hasta que elijas Guardar.</span>
          )}
        </aside>
      </div>
    </Dialog>
  );
}

/** A white page drawn to scale inside a `max`-px square, with its bleed (red outline) when it has one. */
function PageBox({ w, h, max, bleed }: { w: number; h: number; max: number; bleed?: Bleed | undefined }) {
  const k = max / Math.max(w, h, 1);
  return (
    <i className="new-page" style={{ width: Math.max(10, w * k), height: Math.max(10, h * k) }}>
      {hasBleed(bleed) && (
        <i
          className="new-bleed"
          style={{ left: -bleed.left * k, top: -bleed.top * k, right: -bleed.right * k, bottom: -bleed.bottom * k }}
        />
      )}
    </i>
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
