import { baseName, type FileFlows } from "../../actions/file";
import { Dialog } from "./Dialog";

/** *Hay cambios sin guardar*: the file has autosaved changes; Recuperar or Descartar them. */
export function RecoveryDialog({ flows, path }: { flows: FileFlows; path: string }) {
  const name = baseName(path);
  return (
    <Dialog
      title="Hay cambios sin guardar"
      // No way out but an answer: dismissed, the pending recovery would never come back.
      onCancel={() => {}}
      onDefault={() => void flows.recover(true)}
      footer={
        <>
          <button type="button" className="btn" onClick={() => void flows.recover(false)}>
            Descartar
          </button>
          <button type="button" className="btn pri" data-autofocus onClick={() => void flows.recover(true)}>
            Recuperar
          </button>
        </>
      }
    >
      <p>
        <b>{name}</b> tiene cambios autoguardados que no llegaron a guardarse (el editor o el servidor se cerró).
      </p>
      <p>
        Si los descartás, quedan en <code>{`${name}.autosave.discarded`}</code>.
      </p>
    </Dialog>
  );
}
