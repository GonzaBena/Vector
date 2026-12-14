import { baseName, dirName, stem, type FileFlows } from "../../actions/file";
import { Dialog } from "./Dialog";

/** *El archivo cambió en disco*: Cancelar, Guardar como… or Sobrescribir (`force`). */
export function FileChangedDialog({ flows, path }: { flows: FileFlows; path: string }) {
  return (
    <Dialog
      title="El archivo cambió en disco"
      onCancel={() => flows.dismiss()}
      footer={
        <>
          <button type="button" className="btn" data-autofocus onClick={() => flows.dismiss()}>
            Cancelar
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => flows.show({ kind: "saveAs", dir: dirName(path), name: stem(baseName(path)) })}
          >
            Guardar como…
          </button>
          <button type="button" className="btn dan" onClick={() => void flows.overwriteChanged()}>
            Sobrescribir
          </button>
        </>
      }
    >
      <p>
        Otro proceso guardó <b>{baseName(path)}</b> desde que lo abriste. Si guardás ahora, se pisa esa versión.
      </p>
      <p>Tus cambios siguen en el autoguardado.</p>
    </Dialog>
  );
}
