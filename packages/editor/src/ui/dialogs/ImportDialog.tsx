import { useState } from "react";
import { joinPath, type FileFlows } from "../../actions/file";
import { IMPORT_DIR_KEY, importImageAsset, importImageFile, importPdfPage, importSvgFile, operationError } from "../../actions/import-export";
import type { Selection } from "../../edit/selection";
import type { DirEntry, PdfInfo } from "../../net/api";
import type { ViewState } from "../../view/view-state";
import { Dialog } from "./Dialog";
import { FolderBrowser, useFolder } from "./FolderBrowser";

type Pages = { path: string; info: PdfInfo };

const mm = (n: number) => String(Math.round(n * 10) / 10).replace(".", ",");

/**
 * *Importar*: an image (placed at the center of the view, 300 dpi) or a PDF page (a locked
 * reference) from the server's disk. A PDF of several pages asks which one.
 */
export function ImportDialog({
  flows,
  view,
  selection,
  pickImage,
  title,
  confirmLabel,
}: {
  flows: FileFlows;
  view: ViewState;
  selection: Selection;
  /** Set (from a variable's "Importar imagen…" or replacing an image): lists images only and, instead of placing one, adds it as an asset and hands its id over. */
  pickImage?: (assetId: string) => void;
  title?: string;
  confirmLabel?: string;
}) {
  const folder = useFolder(flows, flows.getItem(IMPORT_DIR_KEY) ?? undefined, {
    kinds: pickImage ? ["image"] : ["image", "svg", "pdf"],
    remember: (d) => flows.setItem(IMPORT_DIR_KEY, d),
  });
  const [selected, setSelected] = useState<string | null>(null);
  const [pages, setPages] = useState<Pages | null>(null);
  const [page, setPage] = useState(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dir = folder.listing?.dir;
  const entry = folder.listing?.entries.find((e) => e.name === selected && e.kind !== "dir") ?? null;

  const attempt = async (job: () => Promise<boolean>) => {
    setBusy(true);
    setError(null);
    try {
      if (await job()) flows.dismiss();
    } catch (e) {
      setError(operationError(e));
    } finally {
      setBusy(false);
    }
  };

  const importEntry = (e: DirEntry | null) => {
    if (e === null || dir === undefined || busy) return;
    const path = joinPath(dir, e.name);
    void attempt(async () => {
      if (pickImage) {
        const id = await importImageAsset(flows.store, path);
        if (id === null) return false;
        pickImage(id);
        return true;
      }
      if (e.kind === "image") {
        return importImageFile(flows.store, selection, view.viewport, path);
      }
      if (e.kind === "svg") {
        return importSvgFile(flows.store, selection, view.viewport, path);
      }
      const info = await flows.api.pdfInfo(path);
      if (info.pageCount <= 1) {
        return importPdfPage(flows.store, selection, path, 1);
      }
      setPages({ path, info });
      setPage(1);
      return false;
    });
  };

  const importPage = () => {
    if (pages === null || busy) return;
    void attempt(async () => {
      return importPdfPage(flows.store, selection, pages.path, page);
    });
  };

  const back = () => {
    setPages(null);
    setError(null);
  };
  const ready = pages !== null || entry !== null;

  return (
    <Dialog
      title={title ?? (pickImage ? "Importar imagen" : "Importar")}
      className="wide"
      onCancel={() => flows.dismiss()}
      onDefault={() => (pages === null ? importEntry(entry) : importPage())}
      canDefault={ready && !busy}
      footer={
        <>
          {pages !== null && (
            <button type="button" className="btn push-left" onClick={back}>
              Volver
            </button>
          )}
          <button type="button" className="btn" onClick={() => flows.dismiss()}>
            Cancelar
          </button>
          <button
            type="button"
            className="btn pri"
            disabled={!ready || busy}
            onClick={() => (pages === null ? importEntry(entry) : importPage())}
          >
            {confirmLabel ?? "Importar"}
          </button>
        </>
      }
    >
      {pages === null ? (
        <>
          <FolderBrowser
            folder={folder}
            selected={entry?.name ?? null}
            onSelect={(e) => setSelected(e.kind === "dir" ? null : e.name)}
            onActivate={importEntry}
          />
          <div className="hint">{pickImage ? "Imágenes (PNG, JPG, WebP)." : "Imágenes (PNG, JPG, WebP), SVG (objetos editables) y PDF (referencia)."}</div>
        </>
      ) : (
        <>
          <div className="lbl">El PDF tiene {pages.info.pageCount} páginas. Elegí cuál importar.</div>
          <ul className="files" role="listbox" aria-label="Páginas" tabIndex={0}>
            {pages.info.pages.map((p, i) => (
              <li
                key={i}
                role="option"
                aria-selected={page === i + 1}
                className="file-row"
                onClick={() => setPage(i + 1)}
                onDoubleClick={() => {
                  setPage(i + 1);
                  void attempt(async () => {
                    return importPdfPage(flows.store, selection, pages.path, i + 1);
                  });
                }}
              >
                <span className="file-name">{`Página ${i + 1}`}</span>
                <span className="file-meta">{`${mm(p.width)} × ${mm(p.height)} mm`}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {error && (
        <div role="alert" className="field-error">
          {error}
        </div>
      )}
    </Dialog>
  );
}
