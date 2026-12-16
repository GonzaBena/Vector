import { useState } from "react";
import type { Point } from "@vector/core";
import type { FileFlows } from "../../actions/file";
import { importPdfBytes, operationError } from "../../actions/import-export";
import type { Selection } from "../../edit/selection";
import type { PdfInfo } from "../../net/api";
import { Dialog } from "./Dialog";

const mm = (n: number) => String(Math.round(n * 10) / 10).replace(".", ",");

/** Page selector for a multi-page PDF dropped directly onto the canvas. */
export function DropPdfDialog({
  flows,
  selection,
  fileName,
  pdfData,
  info,
  center,
}: {
  flows: FileFlows;
  selection: Selection;
  fileName: string;
  pdfData: string;
  info: PdfInfo;
  center?: Point;
}) {
  const [page, setPage] = useState(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const runImport = (chosen: number) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    void importPdfBytes(flows.store, selection, pdfData, fileName, chosen, center)
      .then((done) => {
        if (done) flows.dismiss();
      })
      .catch((e: unknown) => {
        setError(operationError(e));
      })
      .finally(() => {
        setBusy(false);
      });
  };

  return (
    <Dialog
      title="Importar PDF"
      className="wide"
      onCancel={() => flows.dismiss()}
      onDefault={() => runImport(page)}
      canDefault={!busy}
      footer={
        <>
          <button type="button" className="btn" onClick={() => flows.dismiss()}>
            Cancelar
          </button>
          <button type="button" className="btn pri" disabled={busy} onClick={() => runImport(page)}>
            Importar
          </button>
        </>
      }
    >
      <div className="lbl">
        «{fileName}» tiene {info.pageCount} páginas. Elegí cuál importar.
      </div>
      <ul className="files" role="listbox" aria-label="Páginas" tabIndex={0}>
        {info.pages.map((p, i) => (
          <li
            key={i}
            role="option"
            aria-selected={page === i + 1}
            className="file-row"
            onClick={() => setPage(i + 1)}
            onDoubleClick={() => {
              setPage(i + 1);
              runImport(i + 1);
            }}
          >
            <span className="file-name">{`Página ${i + 1}`}</span>
            <span className="file-meta">{`${mm(p.width)} × ${mm(p.height)} mm`}</span>
          </li>
        ))}
      </ul>
      {error && (
        <div role="alert" className="field-error">
          {error}
        </div>
      )}
    </Dialog>
  );
}
