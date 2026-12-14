import { useState } from "react";
import { joinPath, tildePath, vctName, type FileFlows } from "../../actions/file";
import { Dialog } from "./Dialog";
import { FolderBrowser, useFolder } from "./FolderBrowser";

const BAD_NAME = /[/\0]/;

/** *Guardar como*: a folder and a name; saves there (`save({saveAs})`). */
export function SaveAsDialog({ flows, dir, name: initial }: { flows: FileFlows; dir?: string; name?: string }) {
  const folder = useFolder(flows, dir);
  const [name, setName] = useState(initial ?? "");
  const trimmed = name.trim();
  const valid = trimmed !== "" && !BAD_NAME.test(trimmed) && trimmed !== "." && trimmed !== "..";
  const at = folder.listing?.dir;
  const target = at !== undefined && valid ? joinPath(at, vctName(trimmed)) : null;
  const save = () => {
    if (target !== null) void flows.saveAs(target);
  };

  return (
    <Dialog
      title="Guardar como"
      className="wide"
      onCancel={() => flows.dismiss()}
      onDefault={save}
      canDefault={target !== null}
      footer={
        <>
          <button type="button" className="btn" onClick={() => flows.dismiss()}>
            Cancelar
          </button>
          <button type="button" className="btn pri" disabled={target === null} onClick={save}>
            Guardar
          </button>
        </>
      }
    >
      <FolderBrowser
        folder={folder}
        selected={null}
        onSelect={(e) => {
          if (e.kind === "vct") setName(e.name);
        }}
        onActivate={(e) => setName(e.name)}
      />
      <label className="lbl">
        Nombre
        <input
          className="vin"
          data-autofocus
          value={name}
          aria-invalid={name !== "" && !valid}
          spellCheck={false}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      {target !== null && <div className="hint">Se guarda en {tildePath(target, flows.getSnapshot().home)}</div>}
    </Dialog>
  );
}
