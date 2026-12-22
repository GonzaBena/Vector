import { useState } from "react";
import { baseName, dirName, joinPath, stem, tildePath, type FileFlows } from "../../actions/file";
import {
  DPI_PRESETS,
  MAX_DPI,
  MIN_DPI,
  exportDirKey,
  operationError,
  pngPixels,
  withExt,
  type ExportFormat,
  type PdfColorProfileOption,
  type PdfStandardOption,
} from "../../actions/import-export";
import type { FileKind } from "../../net/api";
import { Dialog } from "./Dialog";
import { FolderBrowser, useFolder } from "./FolderBrowser";

const BAD_NAME = /[/\0]/;
const FORMATS: { id: ExportFormat; label: string; desc: string; kind: FileKind }[] = [
  { id: "pdf", label: "PDF", desc: "Imprenta", kind: "pdf" },
  { id: "svg", label: "SVG", desc: "Vectorial", kind: "svg" },
  { id: "png", label: "PNG", desc: "Imagen", kind: "image" },
];

/** *Exportar*: PDF, SVG or PNG of the page, written by the server into a folder of its disk. */
export function ExportDialog({ flows }: { flows: FileFlows }) {
  const store = flows.store;
  const snap = store.getSnapshot();
  const [format, setFormat] = useState<ExportFormat>("pdf");
  const docPath = snap.path ?? "";
  const persisted = snap.persisted && docPath !== "";
  const artboards = snap.document?.artboards ?? [];
  const several = artboards.length > 1;
  // PDF takes any set of artboards (one page each); SVG and PNG take exactly one.
  const [picked, setPicked] = useState<string[]>(() => artboards.map((a) => a.id));
  const [single, setSingle] = useState<string>(() => artboards[0]?.id ?? "");
  const target = artboards.find((a) => a.id === single) ?? artboards[0];
  const page = sizeOf(snap.document?.page, target);
  const [pdfStandard, setPdfStandard] = useState<PdfStandardOption>("pdf-x4");
  const [colorProfile, setColorProfile] = useState<PdfColorProfileOption>("swop-v2");
  const [convertImagesToCmyk, setConvertImagesToCmyk] = useState(true);
  const [dpiText, setDpiText] = useState("150");
  const [refs, setRefs] = useState(false);
  const bleedMm = snap.document?.bleed;
  const canBleed = bleedMm !== undefined && (bleedMm.top > 0 || bleedMm.right > 0 || bleedMm.bottom > 0 || bleedMm.left > 0);
  const [withBleed, setWithBleed] = useState(canBleed);
  const [marks, setMarks] = useState(false);
  const [name, setName] = useState(() =>
    withExt(persisted ? stem(baseName(docPath)) : (snap.document?.name?.trim() || "sin-titulo"), "pdf"),
  );
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const kind = FORMATS.find((f) => f.id === format)!.kind;
  const initialDir = persisted ? (flows.getItem(exportDirKey(docPath)) ?? dirName(docPath)) : flows.lastDir;
  const folder = useFolder(flows, initialDir, {
    kinds: [kind],
    remember: () => {},
  });

  const pdfPicks = picked.length;
  const picksOk = !several || format !== "pdf" || pdfPicks > 0;
  const togglePick = (id: string, on: boolean) => setPicked((p) => (on ? [...p, id] : p.filter((x) => x !== id)));

  const dpi = Number(dpiText);
  const dpiOk = dpiText.trim() !== "" && Number.isFinite(dpi) && dpi >= MIN_DPI && dpi <= MAX_DPI;
  const trimmed = name.trim();
  const nameOk = trimmed !== "" && !BAD_NAME.test(trimmed) && trimmed !== "." && trimmed !== "..";
  const fileName = nameOk ? withExt(trimmed, format) : null;
  const dir = folder.listing?.dir;
  const listed = folder.listedKinds === kind;
  const ready = fileName !== null && dir !== undefined && listed && (format !== "png" || dpiOk) && picksOk && !busy;
  const exists = fileName !== null && folder.listing?.entries.some((e) => e.name === fileName) === true;
  const px = format === "png" && dpiOk ? pngPixels(page.width, page.height, dpi) : null;

  const pickFormat = (f: ExportFormat) => {
    setFormat(f);
    setName((n) => withExt(n, f));
  };

  const run = async () => {
    if (fileName === null || dir === undefined) return;
    const outPath = joinPath(dir, fileName);
    setConfirming(false);
    setBusy(true);
    setError(null);
    try {
      const r = await store.op<{ outPath?: string; bytes: number }>({
        op: "export",
        format,
        outPath,
        ...(format === "png" ? { dpi } : {}),
        ...(format === "pdf"
          ? {
              pdfStandard,
              ...(pdfStandard === "pdf-x4"
                ? { colorProfile, ...(colorProfile !== "srgb" ? { convertImagesToCmyk } : {}) }
                : {}),
            }
          : {}),
        includeReferences: refs,
        ...(several && format === "pdf" && picked.length < artboards.length
          ? { artboards: artboards.filter((a) => picked.includes(a.id)).map((a) => a.id) }
          : {}),
        ...(several && format !== "pdf" && target !== undefined ? { artboards: [target.id] } : {}),
        ...(canBleed && withBleed && format !== "png" ? { includeBleed: true, ...(format === "pdf" && marks ? { cropMarks: true } : {}) } : {}),
      });
      // The document may have been replaced while exporting: then the dialog is not ours to close.
      if (store.getSnapshot().path === docPath) {
        flows.setItem(exportDirKey(docPath), dir);
        flows.dismiss();
      }
      store.report({ kind: "exported", path: r.outPath ?? outPath, bytes: r.bytes });
    } catch (e) {
      setError(operationError(e));
      setBusy(false);
    }
  };

  const start = () => {
    if (!ready) return;
    if (exists) setConfirming(true);
    else void run();
  };

  if (confirming && fileName !== null) {
    return (
      <Dialog
        title={`Ya existe «${fileName}». ¿Reemplazarlo?`}
        onCancel={() => setConfirming(false)}
        footer={
          <>
            <button type="button" className="btn" data-autofocus onClick={() => setConfirming(false)}>
              Cancelar
            </button>
            <button type="button" className="btn dan" onClick={() => void run()}>
              Reemplazar
            </button>
          </>
        }
      >
        <p>
          <b>{fileName}</b> ya está en esa carpeta. Si lo reemplazás, se pierde su contenido anterior.
        </p>
      </Dialog>
    );
  }

  return (
    <Dialog
      title="Exportar"
      className="xl"
      onCancel={() => flows.dismiss()}
      onDefault={start}
      canDefault={ready}
      footer={
        <>
          <button type="button" className="btn" onClick={() => flows.dismiss()}>
            Cancelar
          </button>
          <button type="button" className="btn pri" disabled={!ready} onClick={start}>
            Exportar
          </button>
        </>
      }
    >
      <div className="dlg-cols">
        <div className="dlg-col">
          <div className="dlg-card">
            <div className="dlg-card-title">Formato</div>
            <div className="format-cards" role="radiogroup" aria-label="Formato">
              {FORMATS.map((f) => (
                <label key={f.id} className={format === f.id ? "format-card active" : "format-card"}>
                  <input
                    type="radio"
                    name="export-format"
                    aria-label={f.label}
                    checked={format === f.id}
                    onChange={() => pickFormat(f.id)}
                  />
                  <strong>{f.label}</strong>
                  <span>{f.desc}</span>
                </label>
              ))}
            </div>
          </div>

          {format === "pdf" && (
            <div className="dlg-card">
              <div className="dlg-card-title">Estándar PDF</div>
              <label className="lbl">
                Estándar
                <select
                  className="vin"
                  value={pdfStandard}
                  onChange={(e) => setPdfStandard(e.target.value as PdfStandardOption)}
                >
                  <option value="pdf-x4">PDF/X-4:2008 (Imprenta)</option>
                  <option value="standard">PDF estándar (1.7)</option>
                </select>
              </label>
              {pdfStandard === "pdf-x4" && (
                <>
                  <label className="lbl">
                    Perfil de color
                    <select
                      className="vin"
                      value={colorProfile}
                      onChange={(e) => setColorProfile(e.target.value as PdfColorProfileOption)}
                    >
                      <option value="swop-v2">CMYK — SWOP 2006 Coated #3 v2 (Por defecto)</option>
                      <option value="us-swop-v2">CMYK — U.S. Web Coated (SWOP) v2</option>
                      <option value="fogra39">CMYK — FOGRA39 (ISO Coated v2)</option>
                      <option value="srgb">RGB — sRGB</option>
                    </select>
                  </label>
                  {colorProfile !== "srgb" && (
                    <label className="chk">
                      <input
                        type="checkbox"
                        checked={convertImagesToCmyk}
                        onChange={(e) => setConvertImagesToCmyk(e.target.checked)}
                      />
                      Convertir imágenes a CMYK
                    </label>
                  )}
                  <span className="hint">
                    {colorProfile !== "srgb" && convertImagesToCmyk
                      ? "Pre-convierte fotos y efectos a DeviceCMYK con el perfil ICC elegido."
                      : "Conserva transparencias vivas y perfil ICC para imprenta."}
                  </span>
                </>
              )}
            </div>
          )}

          {format === "png" && (
            <div className="dlg-card">
              <div className="dlg-card-title">Resolución</div>
              <div className="row2 tight" role="radiogroup" aria-label="Resolución">
                {DPI_PRESETS.map((d) => (
                  <label key={d} className="chk">
                    <input type="radio" name="export-dpi" checked={dpi === d} onChange={() => setDpiText(String(d))} />
                    {`${d} dpi`}
                  </label>
                ))}
              </div>
              <label className="lbl">
                Otra resolución (dpi)
                <input
                  className="vin"
                  inputMode="numeric"
                  value={dpiText}
                  aria-invalid={!dpiOk}
                  spellCheck={false}
                  onChange={(e) => setDpiText(e.target.value)}
                />
              </label>
              {px !== null ? (
                <span className="hint">{`${px.width} × ${px.height} px`}</span>
              ) : (
                <span className="field-error">{`Entre ${MIN_DPI} y ${MAX_DPI} dpi`}</span>
              )}
            </div>
          )}

          {several && (
            <div className="dlg-card">
              <div className="dlg-card-title">Mesas de trabajo</div>
              {format === "pdf" ? (
                <>
                  {artboards.map((a) => (
                    <label key={a.id} className="chk">
                      <input
                        type="checkbox"
                        aria-label={`Exportar ${a.name}`}
                        checked={picked.includes(a.id)}
                        onChange={(e) => togglePick(a.id, e.target.checked)}
                      />
                      {a.name}
                    </label>
                  ))}
                  <span className="hint">
                    {pdfPicks === 0 ? "Elegí al menos una mesa." : `${pdfPicks} ${pdfPicks === 1 ? "página" : "páginas"}, una por mesa.`}
                  </span>
                </>
              ) : (
                <>
                  <div role="radiogroup" aria-label="Mesa a exportar">
                    {artboards.map((a) => (
                      <label key={a.id} className="chk">
                        <input
                          type="radio"
                          name="export-artboard"
                          aria-label={`Exportar ${a.name}`}
                          checked={single === a.id}
                          onChange={() => setSingle(a.id)}
                        />
                        {a.name}
                      </label>
                    ))}
                  </div>
                  <span className="hint">{`${format.toUpperCase()} guarda una mesa por archivo.`}</span>
                </>
              )}
            </div>
          )}

          <div className="dlg-card">
            <div className="dlg-card-title">Opciones</div>
            <label className="chk">
              <input type="checkbox" checked={refs} onChange={(e) => setRefs(e.target.checked)} />
              Incluir capas de referencia
            </label>
            {canBleed && format !== "png" && (
              <label className="chk">
                <input type="checkbox" checked={withBleed} onChange={(e) => setWithBleed(e.target.checked)} />
                Incluir sangrado
              </label>
            )}
            {canBleed && format === "pdf" && withBleed && (
              <label className="chk">
                <input type="checkbox" checked={marks} onChange={(e) => setMarks(e.target.checked)} />
                Marcas de corte
              </label>
            )}
          </div>
        </div>

        <div className="dlg-col">
          <FolderBrowser folder={folder} selected={null} onSelect={(e) => e.kind !== "dir" && setName(e.name)} onActivate={(e) => setName(e.name)} />
          <label className="lbl">
            Nombre
            <input className="vin" data-autofocus value={name} aria-invalid={name !== "" && !nameOk} spellCheck={false} onChange={(e) => setName(e.target.value)} />
          </label>
          {fileName !== null && dir !== undefined && <div className="hint">Se exporta a {tildePath(joinPath(dir, fileName), flows.getSnapshot().home)}</div>}
          {error && (
            <div role="alert" className="field-error">
              {error}
            </div>
          )}
        </div>
      </div>
    </Dialog>
  );
}

/** Size of the artboard being exported (falls back to the page while the document loads). */
function sizeOf(page: { width: number; height: number } | undefined, a: { width: number; height: number } | undefined) {
  return a ?? page ?? { width: 0, height: 0 };
}
