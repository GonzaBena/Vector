import { useState, useSyncExternalStore } from "react";
import { joinPath, tildePath, vctName, vcttName, type FileFlows } from "../../actions/file";
import { Dialog } from "./Dialog";
import { FolderBrowser, useFolder } from "./FolderBrowser";

const BAD_NAME = /[/\0]/;
const BAD_FOLDER = /(^\/|\/$|\.\.|\\|\0)/;

/** *Guardar como* (or *Guardar como plantilla* when `asTemplate` is set): saves to Local or Mi Nube / Plantillas globales. */
export function SaveAsDialog({
  flows,
  dir,
  name: initial,
  asTemplate = false,
  afterSave,
}: {
  flows: FileFlows;
  dir?: string;
  name?: string;
  asTemplate?: boolean;
  afterSave?: "close";
}) {
  const snap = useSyncExternalStore(flows.subscribe, flows.getSnapshot);
  const cloudEnabled = flows.api.cloud !== undefined && snap.cloud?.enabled === true;

  const folder = useFolder(flows, dir);
  const [dest, setDest] = useState<"local" | "cloud">(asTemplate && cloudEnabled ? "cloud" : "local");
  const [cloudFolder, setCloudFolder] = useState("");
  const [name, setName] = useState(initial ?? "");

  const trimmed = name.trim();
  const valid = trimmed !== "" && !BAD_NAME.test(trimmed) && trimmed !== "." && trimmed !== "..";
  const formatted = asTemplate ? vcttName(trimmed) : vctName(trimmed);
  const cleanCloudFolder = cloudFolder.trim().replace(/^\/+|\/+$/g, "");
  const cloudFolderOk = asTemplate || cleanCloudFolder === "" || !BAD_FOLDER.test(cleanCloudFolder);
  const cloudId = !asTemplate && cleanCloudFolder !== "" ? `${cleanCloudFolder}/${formatted}` : formatted;

  const at = folder.listing?.dir;
  const localTarget = at !== undefined && valid ? joinPath(at, formatted) : null;
  const canSave = dest === "cloud" ? cloudEnabled && valid && cloudFolderOk : localTarget !== null;

  const save = () => {
    if (!canSave) return;
    if (dest === "cloud") {
      void flows.saveToCloud(asTemplate ? "template" : "project", cloudId, false, asTemplate, afterSave);
    } else if (localTarget !== null) {
      void flows.saveAs(localTarget, false, asTemplate, afterSave);
    }
  };

  return (
    <Dialog
      title={asTemplate ? "Guardar como plantilla" : "Guardar como"}
      className="wide"
      onCancel={() => flows.dismiss()}
      onDefault={save}
      canDefault={canSave}
      footer={
        <>
          <button type="button" className="btn" onClick={() => flows.dismiss()}>
            Cancelar
          </button>
          <button type="button" className="btn pri" disabled={!canSave} onClick={save}>
            {asTemplate ? "Guardar plantilla" : "Guardar"}
          </button>
        </>
      }
    >
      {cloudEnabled && (
        <div className="tabs" role="tablist" aria-label="Destino">
          <button
            type="button"
            role="tab"
            className={`tab${dest === "local" ? " active" : ""}`}
            aria-selected={dest === "local"}
            onClick={() => setDest("local")}
          >
            Local
          </button>
          <button
            type="button"
            role="tab"
            className={`tab${dest === "cloud" ? " active" : ""}`}
            aria-selected={dest === "cloud"}
            onClick={() => setDest("cloud")}
          >
            {asTemplate ? "Plantillas globales (Nube)" : "Mi Nube"}
          </button>
        </div>
      )}

      {dest === "local" ? (
        <FolderBrowser
          folder={folder}
          selected={null}
          onSelect={(e) => {
            if (e.kind === "vct" || e.kind === "vctt") setName(e.name);
          }}
          onActivate={(e) => setName(e.name)}
        />
      ) : (
        !asTemplate && (
          <label className="lbl">
            Carpeta en la nube (opcional)
            <input
              className="vin"
              placeholder="ej. funko"
              value={cloudFolder}
              aria-invalid={!cloudFolderOk}
              spellCheck={false}
              onChange={(e) => setCloudFolder(e.target.value)}
            />
          </label>
        )
      )}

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

      {dest === "local" && localTarget !== null && (
        <div className="hint">
          {asTemplate
            ? `Se guarda una plantilla .vctt en ${tildePath(localTarget, flows.getSnapshot().home)} (el documento abierto no cambia)`
            : `Se guarda en ${tildePath(localTarget, flows.getSnapshot().home)}`}
        </div>
      )}
      {dest === "cloud" && valid && cloudFolderOk && (
        <div className="hint">
          {asTemplate
            ? `Se guarda como plantilla global en la nube: ${cloudId} (disponible en Linux y MacBook, incluso sin internet)`
            : `Se guarda en Mi Nube: ${cloudId} (se sincroniza automáticamente)`}
        </div>
      )}
    </Dialog>
  );
}
