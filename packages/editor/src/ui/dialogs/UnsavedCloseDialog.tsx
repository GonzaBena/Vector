import { baseName, type FileFlows } from "../../actions/file";
import { Dialog } from "./Dialog";

/** Closing (or leaving) a document with unsaved changes: Guardar, No guardar (`close(true)`) or Cancelar. */
export function UnsavedCloseDialog({ flows, path }: { flows: FileFlows; path: string }) {
  const name = baseName(path);
  return (
    <Dialog
      title="¿Guardar los cambios?"
      onCancel={() => flows.dismiss()}
      onDefault={() => void flows.closeSaving()}
      footer={
        <>
          <button type="button" className="btn dan push-left" onClick={() => void flows.closeDiscarding()}>
            No guardar
          </button>
          <button type="button" className="btn" onClick={() => flows.dismiss()}>
            Cancelar
          </button>
          <button type="button" className="btn pri" data-autofocus onClick={() => void flows.closeSaving()}>
            Guardar
          </button>
        </>
      }
    >
      <p>
        <b>{name}</b> tiene cambios sin guardar.
      </p>
      <p>
        Si no los guardás, quedan solo en <code>{`${name}.autosave.discarded`}</code>.
      </p>
    </Dialog>
  );
}
