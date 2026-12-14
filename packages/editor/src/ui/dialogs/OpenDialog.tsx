import { useState } from "react";
import { joinPath, type FileFlows } from "../../actions/file";
import type { DirEntry } from "../../net/api";
import { Dialog } from "./Dialog";
import { FolderBrowser, useFolder } from "./FolderBrowser";

/** *Abrir documento*: browse the server's folders; double click (or Abrir) opens a `.vct`. */
export function OpenDialog({ flows }: { flows: FileFlows }) {
  const folder = useFolder(flows);
  const [selected, setSelected] = useState<DirEntry | null>(null);
  const dir = folder.listing?.dir;
  const entry = selected && folder.listing?.entries.find((e) => e.name === selected.name) ? selected : null;

  const activate = (e: DirEntry | null) => {
    if (e === null || dir === undefined) return;
    if (e.kind === "dir") folder.go(joinPath(dir, e.name));
    else void flows.openPath(joinPath(dir, e.name));
  };

  return (
    <Dialog
      title="Abrir documento"
      className="wide"
      onCancel={() => flows.dismiss()}
      onDefault={() => activate(entry)}
      canDefault={entry !== null}
      footer={
        <>
          <button type="button" className="btn" onClick={() => flows.dismiss()}>
            Cancelar
          </button>
          <button type="button" className="btn pri" disabled={entry === null} onClick={() => activate(entry)}>
            Abrir
          </button>
        </>
      }
    >
      <FolderBrowser folder={folder} selected={entry?.name ?? null} onSelect={setSelected} onActivate={activate} />
      <div className="hint">Solo se listan carpetas y archivos .vct.</div>
    </Dialog>
  );
}
