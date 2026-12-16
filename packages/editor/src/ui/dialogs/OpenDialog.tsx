import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { joinPath, type FileFlows } from "../../actions/file";
import type { CloudIndexEntry, CloudItemKind, DirEntry } from "../../net/api";
import { CloudGallery } from "./CloudDialog";
import { Dialog } from "./Dialog";
import { FolderBrowser, useFolder } from "./FolderBrowser";

type OpenTab = "local" | "cloud" | "templates";

/**
 * *Abrir documento*:
 * - Local: browse the server's folders (`.vct` opens directly; `.vctt` defaults to creating a new document).
 * - Mi Nube / Plantillas globales (when Vector Cloud is enabled): gallery with thumbnails & offline cache.
 */
export function OpenDialog({ flows }: { flows: FileFlows }) {
  const snap = useSyncExternalStore(flows.subscribe, flows.getSnapshot);
  const cloudAvailable = flows.api.cloud !== undefined && (snap.cloud?.enabled === true);
  const [tab, setTab] = useState<OpenTab>("local");
  const folder = useFolder(flows);
  const [selected, setSelected] = useState<DirEntry | null>(null);

  const [cloudItems, setCloudItems] = useState<CloudIndexEntry[]>([]);
  const [cloudLoading, setCloudLoading] = useState(false);
  const [cloudError, setCloudError] = useState<string | null>(null);
  const [selectedCloud, setSelectedCloud] = useState<CloudIndexEntry | null>(null);

  const cloudKind: CloudItemKind | null = tab === "cloud" ? "project" : tab === "templates" ? "template" : null;

  const loadCloud = useCallback(
    async (kind: CloudItemKind) => {
      if (!flows.api.cloud) return;
      setCloudLoading(true);
      setCloudError(null);
      try {
        const list = await flows.api.cloud.listItems(kind);
        setCloudItems(list);
      } catch (e) {
        setCloudError(e instanceof Error ? e.message : String(e));
      } finally {
        setCloudLoading(false);
      }
    },
    [flows],
  );

  useEffect(() => {
    if (cloudKind === null) return;
    setSelectedCloud(null);
    void loadCloud(cloudKind);
  }, [cloudKind, loadCloud]);

  const dir = folder.listing?.dir;
  const entry = selected && folder.listing?.entries.find((e) => e.name === selected.name) ? selected : null;
  const isLocalTemplate = entry?.kind === "vctt";

  const cloudEntry =
    selectedCloud && cloudItems.find((i) => i.id === selectedCloud.id && i.kind === selectedCloud.kind)
      ? selectedCloud
      : null;

  const activateLocal = (e: DirEntry | null) => {
    if (e === null || dir === undefined) return;
    if (e.kind === "dir") folder.go(joinPath(dir, e.name));
    else if (e.kind === "vctt") flows.show({ kind: "new", template: joinPath(dir, e.name) });
    else void flows.openPath(joinPath(dir, e.name));
  };

  const editLocalTemplate = () => {
    if (entry === null || entry.kind !== "vctt" || dir === undefined) return;
    void flows.openPath(joinPath(dir, entry.name));
  };

  const activateCloud = (item: CloudIndexEntry | null) => {
    if (item === null) return;
    if (item.status === "conflict") {
      flows.show({ kind: "cloudConflict", item });
      return;
    }
    if (item.kind === "template") void flows.useCloudTemplate(item.id);
    else void flows.openCloudItem("project", item.id);
  };

  const editCloudTemplate = () => {
    if (cloudEntry === null || cloudEntry.kind !== "template") return;
    void flows.openCloudItem("template", cloudEntry.id);
  };

  const deleteCloud = async () => {
    if (cloudEntry === null || !flows.api.cloud || cloudKind === null) return;
    try {
      await flows.api.cloud.deleteItem(cloudEntry.kind, cloudEntry.id);
      setSelectedCloud(null);
      await loadCloud(cloudKind);
      void flows.refreshCloud();
    } catch (e) {
      setCloudError(e instanceof Error ? e.message : String(e));
    }
  };

  const syncCloud = async () => {
    if (cloudKind === null) return;
    setCloudLoading(true);
    await flows.syncCloud();
    await loadCloud(cloudKind);
  };

  const online = snap.cloud?.online ?? false;
  const canDefault = tab === "local" ? entry !== null : cloudEntry !== null && (online || cloudEntry.status !== "remoteOnly");

  const primaryLabel = () => {
    if (tab === "local") return isLocalTemplate ? "Usar plantilla…" : "Abrir";
    if (cloudEntry?.status === "conflict") return "Resolver conflicto…";
    return tab === "templates" ? "Usar plantilla…" : "Abrir";
  };

  return (
    <Dialog
      title="Abrir documento"
      className="wide"
      onCancel={() => flows.dismiss()}
      onDefault={() => (tab === "local" ? activateLocal(entry) : activateCloud(cloudEntry))}
      canDefault={canDefault}
      footer={
        <>
          {tab !== "local" && (
            <button type="button" className="btn" disabled={cloudLoading} onClick={() => void syncCloud()}>
              Sincronizar
            </button>
          )}
          {tab !== "local" && cloudEntry !== null && (
            <button type="button" className="btn dan" onClick={() => void deleteCloud()}>
              Eliminar
            </button>
          )}
          <button type="button" className="btn" onClick={() => flows.dismiss()}>
            Cancelar
          </button>
          {tab === "local" && isLocalTemplate && (
            <button type="button" className="btn" onClick={editLocalTemplate}>
              Editar plantilla
            </button>
          )}
          {tab === "templates" && cloudEntry !== null && cloudEntry.status !== "conflict" && (
            <button type="button" className="btn" onClick={editCloudTemplate}>
              Editar plantilla
            </button>
          )}
          <button
            type="button"
            className="btn pri"
            disabled={!canDefault}
            onClick={() => (tab === "local" ? activateLocal(entry) : activateCloud(cloudEntry))}
          >
            {primaryLabel()}
          </button>
        </>
      }
    >
      {cloudAvailable && (
        <div className="tabs" role="tablist" aria-label="Origen de archivos">
          <button
            type="button"
            role="tab"
            className={`tab${tab === "local" ? " active" : ""}`}
            aria-selected={tab === "local"}
            onClick={() => setTab("local")}
          >
            Local
          </button>
          <button
            type="button"
            role="tab"
            className={`tab${tab === "cloud" ? " active" : ""}`}
            aria-selected={tab === "cloud"}
            onClick={() => setTab("cloud")}
          >
            Mi Nube
          </button>
          <button
            type="button"
            role="tab"
            className={`tab${tab === "templates" ? " active" : ""}`}
            aria-selected={tab === "templates"}
            onClick={() => setTab("templates")}
          >
            Plantillas globales
          </button>
        </div>
      )}

      {tab === "local" ? (
        <>
          <FolderBrowser folder={folder} selected={entry?.name ?? null} onSelect={setSelected} onActivate={activateLocal} />
          <div className="hint">Solo se listan carpetas, documentos .vct y plantillas .vctt.</div>
        </>
      ) : (
        <>
          <CloudGallery
            flows={flows}
            kind={cloudKind!}
            items={cloudItems}
            loading={cloudLoading}
            error={cloudError}
            selectedId={cloudEntry?.id ?? null}
            online={online}
            onSelect={setSelectedCloud}
            onActivate={activateCloud}
          />
          <div className="hint">
            {online
              ? tab === "templates"
                ? "Plantillas globales sincronizadas con tu PC Linux (disponibles también sin internet)."
                : "Proyectos de Mi Nube (los cambios se guardan en caché local y se sincronizan solos)."
              : "Sin conexión con la nube: solo se pueden abrir archivos ya cacheados en este equipo."}
          </div>
        </>
      )}
    </Dialog>
  );
}
