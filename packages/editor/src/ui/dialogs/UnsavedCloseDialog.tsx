import { baseName, type FileFlows } from "../../actions/file";
import { Dialog } from "./Dialog";

/** Closing a document with unsaved changes or never saved to disk: Guardar / Guardar…, No guardar or Cancelar. */
export function UnsavedCloseDialog({
  flows,
  path,
  name,
  persisted,
}: {
  flows: FileFlows;
  path: string;
  name: string;
  persisted: boolean;
}) {
  const displayName = persisted ? baseName(path) : name;
  return (
    <Dialog
      title={persisted ? "¿Guardar los cambios?" : "¿Guardar antes de cerrar?"}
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
            {persisted ? "Guardar" : "Guardar…"}
          </button>
        </>
      }
    >
      {persisted ? (
        <>
          <p>
            <b>{displayName}</b> tiene cambios sin guardar.
          </p>
          <p>
            Si no los guardás, quedan solo en <code>{`${displayName}.autosave.discarded`}</code>.
          </p>
        </>
      ) : (
        <>
          <p>
            <b>{displayName}</b> todavía no fue guardado en disco.
          </p>
          <p>Si lo cerrás sin guardar, el documento se perderá.</p>
        </>
      )}
    </Dialog>
  );
}
