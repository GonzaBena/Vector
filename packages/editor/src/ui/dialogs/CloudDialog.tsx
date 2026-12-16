import { useEffect, useState } from "react";
import type { FileFlows } from "../../actions/file";
import type { CloudIndexEntry, CloudItemKind, CloudSyncState, CloudSyncStatus, ServerInfo } from "../../net/api";
import { Dialog } from "./Dialog";

const STATUS_LABELS: Record<CloudSyncState, string> = {
  synced: "Sincronizado",
  pendingUpload: "Pendiente de subir",
  pendingDelete: "Pendiente de borrar",
  conflict: "Conflicto",
  remoteOnly: "Solo en la nube",
};

const fmtDims = (e: CloudIndexEntry) => `${Math.round(e.widthMm)}×${Math.round(e.heightMm)} mm · ${e.colorMode.toUpperCase()}`;

/** Reusable card gallery for Mi Nube projects and Plantillas globales (works online & offline). */
export function CloudGallery({
  flows,
  kind,
  items,
  loading,
  error,
  selectedId,
  online,
  onSelect,
  onActivate,
}: {
  flows: FileFlows;
  kind: CloudItemKind;
  items: readonly CloudIndexEntry[];
  loading: boolean;
  error: string | null;
  selectedId: string | null;
  online: boolean;
  onSelect(item: CloudIndexEntry): void;
  onActivate(item: CloudIndexEntry): void;
}) {
  const cloud = flows.api.cloud;
  if (loading && items.length === 0) {
    return <div className="cloud-empty">Cargando…</div>;
  }
  if (error !== null) {
    return (
      <div role="alert" className="browser-error">
        {error}
      </div>
    );
  }
  if (items.length === 0) {
    return (
      <div className="cloud-empty">
        {kind === "template"
          ? "Todavía no hay plantillas globales. Guardá una con Archivo › Guardar como plantilla…."
          : "Todavía no hay proyectos en Mi Nube."}
      </div>
    );
  }

  return (
    <div className="cloud-grid" role="listbox" aria-label={kind === "template" ? "Plantillas globales" : "Proyectos en la nube"}>
      {items.map((item) => {
        const unavailable = !online && item.status === "remoteOnly";
        const selected = item.id === selectedId;
        const preview =
          item.hasPreview && cloud !== undefined && (!unavailable)
            ? cloud.previewUrl(kind, item.id, item.localHash ?? item.serverHash)
            : null;
        return (
          <button
            key={item.id}
            type="button"
            role="option"
            aria-selected={selected}
            disabled={unavailable}
            className={`cloud-card${selected ? " selected" : ""}${unavailable ? " offline-only" : ""}`}
            onClick={() => onSelect(item)}
            onDoubleClick={() => !unavailable && onActivate(item)}
          >
            <div className="cloud-thumb">
              {preview !== null ? (
                <img src={preview} alt="" loading="lazy" />
              ) : (
                <span className="cloud-thumb-ph">{kind === "template" ? ".vctt" : ".vct"}</span>
              )}
            </div>
            <div className="cloud-card-body">
              <div className="cloud-card-title" title={item.id}>
                {item.name}
              </div>
              {item.folder !== "" && <div className="cloud-card-sub">{item.folder}/</div>}
              <div className="cloud-card-meta">{fmtDims(item)}</div>
              <div className="cloud-card-badges">
                <span className={`badge cloud-st-${item.status}`}>
                  {unavailable ? "Sin caché (offline)" : STATUS_LABELS[item.status]}
                </span>
              </div>
            </div>
          </button>
        );
      })}
    </div>
  );
}

/** Configuración › Nube…: configure the Linux Vector Cloud server URL, token, and inspect sync status. */
export function CloudConfigDialog({ flows }: { flows: FileFlows }) {
  const initial = flows.getSnapshot().cloud;
  const [enabled, setEnabled] = useState(initial?.enabled ?? false);
  const [url, setUrl] = useState(initial?.url ?? "");
  const [token, setToken] = useState("");
  const [autoSync, setAutoSync] = useState(initial?.autoSync ?? true);
  const [status, setStatus] = useState<CloudSyncStatus | null>(initial);
  const [serverInfo, setServerInfo] = useState<ServerInfo | null>(null);
  const [testMsg, setTestMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    void flows.refreshCloud().then((st) => {
      if (!live || st === null) return;
      setStatus(st);
      setEnabled(st.enabled);
      setUrl(st.url);
      setAutoSync(st.autoSync);
    });
    flows.api.serverInfo?.().then(
      (info) => live && setServerInfo(info),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [flows]);

  const test = async () => {
    if (!flows.api.cloud) return;
    setBusy(true);
    setTestMsg(null);
    try {
      const r = await flows.api.cloud.testConnection(url, token !== "" ? token : undefined);
      setTestMsg(
        r.ok
          ? { ok: true, text: `Conexión exitosa${r.version ? ` (Vector Cloud v${r.version})` : ""}` }
          : { ok: false, text: r.error ?? "No se pudo conectar" },
      );
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    setBusy(true);
    try {
      const st = await flows.updateCloudConfig({
        enabled,
        url,
        autoSync,
        ...(token !== "" ? { token } : {}),
      });
      if (st !== null) setStatus(st);
      flows.dismiss();
    } catch (e) {
      setTestMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  const sync = async () => {
    setBusy(true);
    try {
      const st = await flows.syncCloud();
      if (st !== null) setStatus(st);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      title="Vector Cloud (Nube personal)"
      className="wide"
      onCancel={() => flows.dismiss()}
      onDefault={() => void save()}
      canDefault={!busy}
      footer={
        <>
          <button type="button" className="btn" disabled={busy || url.trim() === ""} onClick={() => void test()}>
            Probar conexión
          </button>
          {status?.enabled && (
            <button type="button" className="btn" disabled={busy} onClick={() => void sync()}>
              Sincronizar ahora
            </button>
          )}
          <button type="button" className="btn" onClick={() => flows.dismiss()}>
            Cancelar
          </button>
          <button type="button" className="btn pri" disabled={busy} onClick={() => void save()}>
            Guardar
          </button>
        </>
      }
    >
      <label className="chk">
        <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
        Activar sincronización con mi nube (PC Linux)
      </label>

      <label className="lbl">
        URL del servidor de nube
        <input
          className="vin"
          data-autofocus
          placeholder="https://pc-linux.tailnet.ts.net"
          value={url}
          spellCheck={false}
          onChange={(e) => setUrl(e.target.value)}
        />
      </label>
      {serverInfo?.cloudEnabled && (
        <div className="hint">
          Este servidor local tiene la nube activa en <code>http://127.0.0.1:{serverInfo.port}</code>.
        </div>
      )}

      <label className="lbl">
        Token de acceso
        <input
          className="vin"
          type="password"
          placeholder={status?.hasToken ? "Token guardado (dejá vacío para mantenerlo)" : "Pegá el contenido de cloud.token"}
          value={token}
          spellCheck={false}
          onChange={(e) => setToken(e.target.value)}
        />
      </label>

      <label className="chk">
        <input type="checkbox" checked={autoSync} onChange={(e) => setAutoSync(e.target.checked)} />
        Sincronizar automáticamente proyectos pendientes, plantillas globales y fuentes
      </label>

      {testMsg !== null && (
        <div role={testMsg.ok ? "status" : "alert"} className={testMsg.ok ? "cloud-msg ok" : "browser-error"}>
          {testMsg.text}
        </div>
      )}

      {status !== null && status.enabled && (
        <dl className="info-dl">
          <dt>Estado</dt>
          <dd>{status.online ? "Conectado" : `Sin conexión${status.lastError ? ` (${status.lastError})` : ""}`}</dd>
          <dt>Pendientes</dt>
          <dd>{status.pendingCount === 0 ? "Todo sincronizado" : `${status.pendingCount} cambio(s) esperando conexión`}</dd>
          <dt>Conflictos</dt>
          <dd>{status.conflictCount}</dd>
        </dl>
      )}

      {status !== null && status.conflicts.length > 0 && (
        <div className="cloud-conflicts-box">
          <div className="prefs-section">Conflictos pendientes</div>
          {status.conflicts.map((c) => (
            <div key={`${c.kind}:${c.id}`} className="cloud-conflict-row">
              <span>
                <b>{c.id}</b> ({c.kind === "template" ? "plantilla" : "proyecto"})
              </span>
              <button
                type="button"
                className="btn"
                onClick={() => flows.show({ kind: "cloudConflict", item: c })}
              >
                Resolver…
              </button>
            </div>
          ))}
        </div>
      )}
    </Dialog>
  );
}

/** Shown when a cloud file changed both locally and on the Linux server (`409 CLOUD_CONFLICT`). */
export function CloudConflictDialog({ flows, item }: { flows: FileFlows; item: CloudIndexEntry }) {
  const [busy, setBusy] = useState(false);
  const run = async (strategy: "overwriteCloud" | "useCloud" | "saveAsCopy") => {
    setBusy(true);
    try {
      await flows.resolveCloudConflict(item.kind, item.id, strategy);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      title="Conflicto de sincronización"
      onCancel={() => flows.dismiss()}
      footer={
        <>
          <button type="button" className="btn" disabled={busy} onClick={() => flows.dismiss()}>
            Más tarde
          </button>
          <button type="button" className="btn" disabled={busy} onClick={() => void run("useCloud")}>
            Traer versión de la nube
          </button>
          <button type="button" className="btn" disabled={busy} onClick={() => void run("saveAsCopy")}>
            Guardar como copia nueva
          </button>
          <button type="button" className="btn pri" disabled={busy} onClick={() => void run("overwriteCloud")}>
            Sobrescribir la nube
          </button>
        </>
      }
    >
      <p>
        <b>{item.id}</b> fue modificado en la nube mientras trabajabas en esta máquina. Elegí cómo resolverlo sin perder
        trabajo:
      </p>
      <ul className="cloud-conflict-help">
        <li>
          <b>Sobrescribir la nube:</b> sube tu versión local y reemplaza la del servidor.
        </li>
        <li>
          <b>Traer versión de la nube:</b> descarta los cambios locales y descarga la versión del servidor.
        </li>
        <li>
          <b>Guardar como copia nueva:</b> guarda tus cambios como un archivo nuevo en la nube y restaura el original.
        </li>
      </ul>
    </Dialog>
  );
}
