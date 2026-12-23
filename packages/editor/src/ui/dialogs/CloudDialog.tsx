import { useCallback, useEffect, useState } from "react";
import type { FileFlows } from "../../actions/file";
import type {
  ActivePairing,
  CloudIndexEntry,
  CloudItemKind,
  CloudServiceMode,
  CloudServiceStatus,
  CloudSyncState,
  CloudSyncStatus,
  DiscoveredCloudServer,
  ServerInfo,
} from "../../net/api";
import { PreviewThumb } from "../PreviewThumb";
import { Dialog } from "./Dialog";

const STATUS_LABELS: Record<CloudSyncState, string> = {
  synced: "Sincronizado",
  pendingUpload: "Pendiente de subir",
  pendingDelete: "Pendiente de borrar",
  conflict: "Conflicto",
  remoteOnly: "Solo en la nube",
};

const VIA_LABELS: Record<DiscoveredCloudServer["via"], string> = {
  local: "Este equipo",
  "tailscale-serve": "Tailscale · 1 clic",
  tailscale: "Tailscale",
  lan: "Red local",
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
            <PreviewThumb className="cloud-thumb" src={preview} fallback={kind === "template" ? ".vctt" : ".vct"} />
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

/**
 * Configuración › Nube…:
 * - Auto-discovers Vector Cloud servers on Tailscale and LAN (1-click connect with Tailscale Serve
 *   or local cloud; 6-digit pairing code over LAN).
 * - On the Linux cloud host, generates a temporary 6-digit code to pair other devices.
 * - Keeps manual URL + token tucked away under "Configuración avanzada".
 */
export function CloudConfigDialog({ flows }: { flows: FileFlows }) {
  const initial = flows.getSnapshot().cloud;
  const [enabled, setEnabled] = useState(initial?.enabled ?? false);
  const [url, setUrl] = useState(initial?.url ?? "");
  const [token, setToken] = useState("");
  const [autoSync, setAutoSync] = useState(initial?.autoSync ?? true);
  const [status, setStatus] = useState<CloudSyncStatus | null>(initial);
  const [serverInfo, setServerInfo] = useState<ServerInfo | null>(null);
  const [service, setService] = useState<CloudServiceStatus | null>(null);
  const [servers, setServers] = useState<DiscoveredCloudServer[]>([]);
  const [scanning, setScanning] = useState(false);
  const [pairingTarget, setPairingTarget] = useState<DiscoveredCloudServer | null>(null);
  const [pairCodeInput, setPairCodeInput] = useState("");
  const [hostedCode, setHostedCode] = useState<ActivePairing | null>(null);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const scan = useCallback(async () => {
    if (!flows.api.cloud?.discover) return;
    setScanning(true);
    try {
      const list = await flows.api.cloud.discover();
      setServers(list);
    } catch {
      // ignore discovery errors
    } finally {
      setScanning(false);
    }
  }, [flows]);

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
    flows.api.cloud?.serviceStatus?.().then(
      (svc) => live && setService(svc),
      () => {},
    );
    void scan();
    return () => {
      live = false;
    };
  }, [flows, scan]);

  const connectPeer = async (peer: DiscoveredCloudServer, code?: string) => {
    setBusy(true);
    setFeedback(null);
    try {
      const st = await flows.pairCloud(peer.url, code);
      if (st !== null) {
        setStatus(st);
        setEnabled(st.enabled);
        setUrl(st.url);
        setPairingTarget(null);
        setPairCodeInput("");
        setFeedback({ ok: true, text: `Conectado a ${peer.name}` });
      }
    } catch (e) {
      setFeedback({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  const generateHostCode = async () => {
    if (!flows.api.cloud?.startPairing) return;
    setBusy(true);
    setFeedback(null);
    try {
      const active = await flows.api.cloud.startPairing();
      setHostedCode(active);
    } catch (e) {
      setFeedback({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  const test = async () => {
    if (!flows.api.cloud) return;
    setBusy(true);
    setFeedback(null);
    try {
      const r = await flows.api.cloud.testConnection(url, token !== "" ? token : undefined);
      setFeedback(
        r.ok
          ? { ok: true, text: `Conexión exitosa${r.version ? ` (Vector Cloud v${r.version})` : ""}` }
          : { ok: false, text: r.error ?? "No se pudo conectar" },
      );
    } finally {
      setBusy(false);
    }
  };

  const saveManual = async () => {
    setBusy(true);
    setFeedback(null);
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
      setFeedback({ ok: false, text: e instanceof Error ? e.message : String(e) });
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

  const setServiceMode = async (mode: CloudServiceMode) => {
    if (!flows.api.cloud?.updateServiceConfig) return;
    setBusy(true);
    setFeedback(null);
    try {
      const next = await flows.api.cloud.updateServiceConfig({ mode });
      setService(next);
      if (next.lastError) {
        setFeedback({ ok: false, text: next.lastError });
      } else {
        const label =
          mode === "system"
            ? "Vector Cloud activado como servicio liviano en segundo plano"
            : mode === "app"
              ? "Vector Cloud configurado para iniciar junto con la app"
              : "Servicio local de Vector Cloud desactivado";
        setFeedback({ ok: true, text: label });
      }
      const st = await flows.refreshCloud();
      if (st !== null) setStatus(st);
      void scan();
    } catch (e) {
      setFeedback({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  const restartLocalService = async () => {
    if (!flows.api.cloud?.restartService) return;
    setBusy(true);
    setFeedback(null);
    try {
      const next = await flows.api.cloud.restartService();
      setService(next);
      setFeedback(
        next.lastError
          ? { ok: false, text: next.lastError }
          : { ok: true, text: "Servicio Vector Cloud reiniciado" },
      );
      const st = await flows.refreshCloud();
      if (st !== null) setStatus(st);
    } catch (e) {
      setFeedback({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  const disconnect = async () => {
    setBusy(true);
    try {
      const st = await flows.updateCloudConfig({ enabled: false });
      if (st !== null) {
        setStatus(st);
        setEnabled(false);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      title="Vector Cloud (Nube personal)"
      className="wide"
      onCancel={() => flows.dismiss()}
      footer={
        <>
          {status?.enabled && (
            <>
              <button type="button" className="btn" disabled={busy} onClick={() => void sync()}>
                Sincronizar ahora
              </button>
              <button type="button" className="btn" disabled={busy} onClick={() => void disconnect()}>
                Desconectar
              </button>
            </>
          )}
          <button type="button" className="btn pri" onClick={() => flows.dismiss()}>
            Cerrar
          </button>
        </>
      }
    >
      {service !== null && (
        <div className="cloud-service-card">
          <div className="cloud-service-head">
            <div>
              <div className="prefs-section">Servicio Vector Cloud en este equipo</div>
              <div className="hint">
                Funciona independiente del editor: elegí si corre en segundo plano con el sistema, solo cuando abrís Vector, o desactivado.
              </div>
            </div>
            <div className="cloud-service-badges">
              <span className={`badge ${service.running ? "is-ok" : ""}`}>
                {service.running
                  ? service.managedBy === "system"
                    ? `Activo · segundo plano (:${service.port})`
                    : service.managedBy === "app"
                      ? `Activo · con la app (:${service.port})`
                      : `Activo (:${service.port})`
                  : "Detenido"}
              </span>
              {service.mode !== "off" && (
                <button type="button" className="btn" disabled={busy} onClick={() => void restartLocalService()}>
                  Reiniciar
                </button>
              )}
            </div>
          </div>
          <div className="cloud-mode-grid" role="radiogroup" aria-label="Modo del servicio Vector Cloud">
            <button
              type="button"
              role="radio"
              aria-checked={service.mode === "system"}
              className={`cloud-mode-btn${service.mode === "system" ? " is-active" : ""}`}
              disabled={busy || !service.systemServiceSupported}
              onClick={() => void setServiceMode("system")}
            >
              <strong>Con el sistema</strong>
              <span>Servicio liviano en segundo plano al iniciar la PC (estilo Creative Cloud).</span>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={service.mode === "app"}
              className={`cloud-mode-btn${service.mode === "app" ? " is-active" : ""}`}
              disabled={busy}
              onClick={() => void setServiceMode("app")}
            >
              <strong>Con la app</strong>
              <span>Arranca al abrir Vector y se apaga al cerrar la aplicación.</span>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={service.mode === "off"}
              className={`cloud-mode-btn${service.mode === "off" ? " is-active" : ""}`}
              disabled={busy}
              onClick={() => void setServiceMode("off")}
            >
              <strong>Desactivado</strong>
              <span>Sin servidor de nube en este equipo (podés seguir usando Vector 100 % local).</span>
            </button>
          </div>
          <div className="hint">Carpeta de nube local: <code>{service.cloudDir}</code></div>
        </div>
      )}

      {(status?.enabled || serverInfo?.cloudEnabled || service?.running) && (
        <div className="cloud-top-grid">
          {status !== null && status.enabled && (
            <div className="cloud-status-card">
              <div className="dlg-card-title">Estado de sincronización</div>
              <dl className="info-dl">
                <dt>Estado</dt>
                <dd>{status.online ? "Conectado" : `Sin conexión${status.lastError ? ` (${status.lastError})` : ""}`}</dd>
                <dt>Pendientes</dt>
                <dd>{status.pendingCount === 0 ? "Todo sincronizado" : `${status.pendingCount} cambio(s) esperando conexión`}</dd>
                <dt>Conflictos</dt>
                <dd>{status.conflictCount}</dd>
              </dl>
            </div>
          )}

          {(serverInfo?.cloudEnabled || service?.running) && (
            <div className="cloud-host-box">
              <div className="cloud-host-head">
                <div>
                  <div className="prefs-section">Este equipo es tu servidor de nube</div>
                  <div className="hint">Generá un código temporal de 6 dígitos para vincular tu MacBook por Wi-Fi o Tailscale.</div>
                </div>
                <button type="button" className="btn" disabled={busy} onClick={() => void generateHostCode()}>
                  {hostedCode ? "Nuevo código" : "Vincular otro equipo"}
                </button>
              </div>
              {hostedCode !== null && (
                <div className="cloud-code-box" role="status">
                  <span className="cloud-code">{hostedCode.code}</span>
                  <span className="hint">Ingresá este código en tu otro equipo (válido por 5 min, un solo uso)</span>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      <div className="cloud-discover-section">
        <div className="cloud-discover-head">
          <span className="prefs-section">Equipos encontrados</span>
          <button type="button" className="btn" disabled={scanning || busy} onClick={() => void scan()}>
            {scanning ? "Buscando…" : "Buscar de nuevo"}
          </button>
        </div>
        {servers.length === 0 ? (
          <div className="hint">
            {scanning
              ? "Buscando servidores de Vector Cloud en Tailscale y red local…"
              : "No se detectaron equipos automáticamente. Asegurate de tener Vector Cloud activo en tu PC Linux o usá Configuración avanzada."}
          </div>
        ) : (
          <div className="cloud-discover-list">
            {servers.map((peer) => {
              const connected = status?.enabled && status.url === peer.url;
              const askingCode = pairingTarget?.url === peer.url;
              return (
                <div key={peer.url} className="cloud-peer">
                  <div className="cloud-peer-main">
                    <div>
                      <b>{peer.name}</b> <span className="badge">{VIA_LABELS[peer.via]}</span>
                    </div>
                    {connected ? (
                      <span className="badge">Conectado</span>
                    ) : (
                      <button
                        type="button"
                        className="btn pri"
                        disabled={busy}
                        onClick={() => {
                          if (peer.oneClick) void connectPeer(peer);
                          else {
                            setPairingTarget(peer);
                            setPairCodeInput("");
                            setFeedback(null);
                          }
                        }}
                      >
                        Conectar
                      </button>
                    )}
                  </div>
                  {askingCode && (
                    <div className="cloud-peer-code">
                      <input
                        className="vin"
                        aria-label="Código de 6 dígitos"
                        placeholder="Código de 6 dígitos (ej. 482-915)"
                        value={pairCodeInput}
                        autoFocus
                        spellCheck={false}
                        onChange={(e) => setPairCodeInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && pairCodeInput.replace(/\D/g, "").length === 6) {
                            void connectPeer(peer, pairCodeInput);
                          }
                        }}
                      />
                      <button
                        type="button"
                        className="btn pri"
                        disabled={busy || pairCodeInput.replace(/\D/g, "").length !== 6}
                        onClick={() => void connectPeer(peer, pairCodeInput)}
                      >
                        Vincular
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {feedback !== null && (
        <div role={feedback.ok ? "status" : "alert"} className={feedback.ok ? "cloud-msg ok" : "browser-error"}>
          {feedback.text}
        </div>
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

      <details className="cloud-advanced">
        <summary>Configuración avanzada (URL y token manual)</summary>
        <div className="cloud-advanced-body">
          <label className="chk">
            <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
            Activar sincronización con mi nube
          </label>
          <label className="lbl">
            URL del servidor de nube
            <input
              className="vin"
              placeholder="https://pc-linux.tailnet.ts.net"
              value={url}
              spellCheck={false}
              onChange={(e) => setUrl(e.target.value)}
            />
          </label>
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
          <div className="cloud-advanced-actions">
            <button type="button" className="btn" disabled={busy || url.trim() === ""} onClick={() => void test()}>
              Probar conexión
            </button>
            <button type="button" className="btn pri" disabled={busy} onClick={() => void saveManual()}>
              Guardar configuración
            </button>
          </div>
        </div>
      </details>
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

/** Confirms deleting a cloud project/template; `reopen` returns to Abrir afterwards (or on cancel). */
export function CloudDeleteDialog({ flows, item, reopen }: { flows: FileFlows; item: CloudIndexEntry; reopen: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const back = () => (reopen ? flows.show({ kind: "open" }) : flows.dismiss());
  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      await flows.deleteCloudItem(item);
      if (reopen) flows.show({ kind: "open" });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      title="Eliminar de la nube"
      onCancel={back}
      footer={
        <>
          <button type="button" className="btn" disabled={busy} onClick={back}>
            Cancelar
          </button>
          <button type="button" className="btn dan" disabled={busy} onClick={() => void run()}>
            Eliminar
          </button>
        </>
      }
    >
      <p>
        <b>{item.name}</b> se borra de la nube y de todos tus equipos. No se puede deshacer.
      </p>
      {error !== null && (
        <div role="alert" className="browser-error">
          {error}
        </div>
      )}
    </Dialog>
  );
}
