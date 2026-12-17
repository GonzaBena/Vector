import { baseName, dirName, stem, type FileFlows } from "../../actions/file";
import { Dialog } from "./Dialog";

/** *Ya existe un archivo con ese nombre*: Elegir otro nombre (back to Guardar como) or Reemplazar. */
export function FileExistsDialog({
  flows,
  target,
  copy = false,
  afterSave,
}: {
  flows: FileFlows;
  target: string;
  copy?: boolean;
  afterSave?: "close";
}) {
  const back = () =>
    flows.show({
      kind: "saveAs",
      dir: dirName(target),
      name: stem(baseName(target)),
      ...(copy ? { asTemplate: true } : {}),
      ...(afterSave ? { afterSave } : {}),
    });
  return (
    <Dialog
      title="Ya existe un archivo con ese nombre"
      onCancel={back}
      footer={
        <>
          <button type="button" className="btn" data-autofocus onClick={back}>
            Elegir otro nombre
          </button>
          <button type="button" className="btn dan" onClick={() => void flows.saveAs(target, true, copy, afterSave)}>
            Reemplazar
          </button>
        </>
      }
    >
      <p>
        <b>{baseName(target)}</b> ya existe en esta carpeta. Si lo reemplazás, sus datos de recuperación pasan a{" "}
        <code>.discarded</code>.
      </p>
    </Dialog>
  );
}
