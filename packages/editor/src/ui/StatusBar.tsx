import { useEffect, useId, useRef, useState } from "react";
import { useDocSnapshot } from "../doc/store-context";
import type { CloudIndexEntry, CloudSyncStatus, ServerInfo } from "../net/api";
import { mm2, mmShort } from "../view/format";
import { useCursor, useViewSnapshot } from "../view/view-state";
import { useAnimatedOpen } from "./motion";

type Props = {
  /** The hub's port (the server always listens on 127.0.0.1). */
  port: string;
  server?: ServerInfo | null;
  cloud?: CloudSyncStatus | null;
  onOpenServer?: () => void;
  onOpenCloud?: () => void;
  onSyncCloud?: () => void | Promise<unknown>;
  onResolveCloudConflict?: (item: CloudIndexEntry) => void;
};

type HealthTone = "ok" | "warn" | "err" | "off";

const hhmm = (ms: number) => new Date(ms).toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit" });

function shortHost(url: string): string {
  return url.replace(/^https?:\/\//i, "").replace(/\/+$/, "");
}

function worstTone(a: HealthTone, b: HealthTone): HealthTone {
  const rank: Record<HealthTone, number> = { off: 0, ok: 1, warn: 2, err: 3 };
  return rank[a] >= rank[b] ? a : b;
}

/** Page size and color mode, pointer position, zoom, last autosave, and unified Server + Cloud status button. */
export function StatusBar({
  port,
  server = null,
  cloud = null,
  onOpenServer,
  onOpenCloud,
  onSyncCloud,
  onResolveCloudConflict,
}: Props) {
  const { document: doc, connection, autosavedAt } = useDocSnapshot();
  const { zoom } = useViewSnapshot();
  const cursor = useCursor();
  const [popoverOpen, setPopoverOpen] = useState(false);
  const popover = useAnimatedOpen(popoverOpen);
  const [syncingClick, setSyncingClick] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverId = useId();

  useEffect(() => {
    if (!popoverOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setPopoverOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      setPopoverOpen(false);
      triggerRef.current?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [popoverOpen]);

  const serverPort = server?.port ? String(server.port) : port;
  const serverTone: HealthTone = connection === "open" ? "ok" : connection === "connecting" ? "warn" : "err";
  const serverBadge = connection === "open" ? "Conectado" : connection === "connecting" ? "Conectando…" : "Sin conexión";

  const cloudEnabled = cloud !== null && cloud.enabled;
  const cloudSyncing = Boolean(cloud?.syncing) || syncingClick;
  const cloudTone: HealthTone = !cloudEnabled
    ? "off"
    : cloud.conflictCount > 0
      ? "err"
      : !cloud.online || cloud.pendingCount > 0 || cloudSyncing
        ? "warn"
        : "ok";

  const cloudBadge = !cloudEnabled
    ? "Desactivada"
    : cloud.conflictCount > 0
      ? `${cloud.conflictCount} ${cloud.conflictCount === 1 ? "conflicto" : "conflictos"}`
      : !cloud.online
        ? "Sin conexión"
        : cloudSyncing
          ? "Sincronizando…"
          : cloud.pendingCount > 0
            ? `${cloud.pendingCount} pend.`
            : "Conectada";

  const combinedTone: HealthTone = cloudEnabled ? worstTone(serverTone, cloudTone) : serverTone;

  const serverPart =
    connection === "closed"
      ? "Sin conexión · reintentando"
      : connection === "connecting"
        ? "Conectando…"
        : cloudEnabled
          ? "Servidor"
          : `Servidor 127.0.0.1:${serverPort}`;

  const cloudPart = !cloudEnabled
    ? null
    : cloud.conflictCount > 0
      ? `Nube · ${cloud.conflictCount} ${cloud.conflictCount === 1 ? "conflicto" : "conflictos"}`
      : !cloud.online
        ? cloud.pendingCount > 0
          ? `Nube offline · ${cloud.pendingCount} pend.`
          : "Nube offline"
        : cloudSyncing
          ? "Sincronizando…"
          : cloud.pendingCount > 0
            ? `Nube · ${cloud.pendingCount} pend.`
            : "Nube";

  const triggerLabel = cloudPart !== null ? `${serverPart} · ${cloudPart}` : serverPart;

  const triggerTitle = cloudEnabled
    ? `Servidor local (${serverBadge}) · Vector Cloud (${cloudBadge}) — clic para ver detalles`
    : `Servidor local 127.0.0.1:${serverPort} (${serverBadge}) — clic para ver estado de servidor y nube`;

  const handleSync = async () => {
    if (!onSyncCloud || cloudSyncing) return;
    setSyncingClick(true);
    try {
      await onSyncCloud();
    } finally {
      setSyncingClick(false);
    }
  };

  return (
    <footer className="statusbar">
      {doc !== null && (
        <>
          <span>
            {mmShort(doc.page.width)} × {mmShort(doc.page.height)} mm · {doc.colorMode.toUpperCase()}
          </span>
          {cursor !== null && (
            <span>
              X {mm2(cursor.x)} · Y {mm2(cursor.y)} mm
            </span>
          )}
          <span>{Math.round(zoom * 100)}%</span>
        </>
      )}
      <span className="spacer" />
      {autosavedAt !== null && <span>Autoguardado {hhmm(autosavedAt)}</span>}
      <div className="status-conn-wrap" ref={wrapRef}>
        <button
          ref={triggerRef}
          type="button"
          className={`status-conn-btn tone-${combinedTone}${popoverOpen ? " is-open" : ""}`}
          aria-expanded={popoverOpen}
          aria-controls={popoverId}
          title={triggerTitle}
          onClick={() => setPopoverOpen((v) => !v)}
        >
          <span className={`dot tone-${combinedTone}`} aria-hidden="true" />
          <span className="status-conn-label">{triggerLabel}</span>
          <svg
            className="status-conn-chevron"
            width="10"
            height="10"
            viewBox="0 0 12 12"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M3 7.5 6 4.5l3 3" />
          </svg>
        </button>

        {popover.mounted && (
          <div
            ref={popover.ref}
            id={popoverId}
            className="status-popover"
            role={popover.closing ? undefined : "region"}
            aria-label="Estado del servidor y la nube"
            data-closing={popover.closing ? "" : undefined}
            aria-hidden={popover.closing || undefined}
            inert={popover.closing || undefined}
          >
            <section className="status-pop-section">
              <div className="status-pop-head">
                <span className="status-pop-title">
                  <span className={`dot tone-${serverTone}`} aria-hidden="true" />
                  Servidor local
                </span>
                <span className={`status-pop-badge tone-${serverTone}`}>{serverBadge}</span>
              </div>
              <div className="status-pop-meta">
                <code>127.0.0.1:{serverPort}</code>
                {server?.version && <span> · v{server.version}</span>}
              </div>
              {server !== null && (
                <div className="status-pop-meta">
                  {server.openDocuments.length} {server.openDocuments.length === 1 ? "doc." : "docs."} · {server.mcpClients} MCP
                  {server.mcpClientNames && server.mcpClientNames.length > 0 ? ` (${server.mcpClientNames.join(", ")})` : ""}
                </div>
              )}
              {onOpenServer && (
                <div className="status-pop-actions">
                  <button
                    type="button"
                    className="btn status-pop-btn"
                    onClick={() => {
                      setPopoverOpen(false);
                      onOpenServer();
                    }}
                  >
                    Detalles del servidor…
                  </button>
                </div>
              )}
            </section>

            <div className="status-pop-sep" role="separator" />

            <section className="status-pop-section">
              <div className="status-pop-head">
                <span className="status-pop-title">
                  <span className={`dot tone-${cloudTone}`} aria-hidden="true" />
                  Vector Cloud
                </span>
                <span className={`status-pop-badge tone-${cloudTone}`}>{cloudBadge}</span>
              </div>
              {cloudEnabled ? (
                <>
                  {cloud.url && (
                    <div className="status-pop-meta status-pop-url" title={cloud.url}>
                      {shortHost(cloud.url)}
                    </div>
                  )}
                  <div className="status-pop-meta">
                    {cloud.conflictCount > 0
                      ? "Hay cambios en conflicto sin resolver."
                      : !cloud.online
                        ? `${cloud.lastError ? cloud.lastError : "Trabajando sin conexión"}${cloud.pendingCount > 0 ? ` · ${cloud.pendingCount} pend.` : ""}`
                        : cloudSyncing
                          ? "Sincronizando cambios…"
                          : cloud.pendingCount > 0
                            ? `${cloud.pendingCount} ${cloud.pendingCount === 1 ? "cambio pendiente" : "cambios pendientes"}`
                            : cloud.lastSyncAt !== null
                              ? `Última sinc. ${hhmm(cloud.lastSyncAt)}`
                              : "Todo sincronizado"}
                  </div>
                </>
              ) : (
                <div className="status-pop-meta">
                  Sincronizá proyectos y plantillas entre tus equipos.
                </div>
              )}
              <div className="status-pop-actions">
                {cloudEnabled && cloud.conflicts.length > 0 && onResolveCloudConflict && (
                  <button
                    type="button"
                    className="btn dan status-pop-btn"
                    onClick={() => {
                      setPopoverOpen(false);
                      onResolveCloudConflict(cloud.conflicts[0]!);
                    }}
                  >
                    Resolver conflicto…
                  </button>
                )}
                {cloudEnabled && onSyncCloud && (
                  <button
                    type="button"
                    className="btn status-pop-btn"
                    disabled={cloudSyncing}
                    onClick={() => void handleSync()}
                  >
                    {cloudSyncing ? "Sincronizando…" : "Sincronizar"}
                  </button>
                )}
                {onOpenCloud && (
                  <button
                    type="button"
                    className="btn status-pop-btn"
                    onClick={() => {
                      setPopoverOpen(false);
                      onOpenCloud();
                    }}
                  >
                    {cloudEnabled ? "Configurar…" : "Conectar nube…"}
                  </button>
                )}
              </div>
            </section>
          </div>
        )}
      </div>
    </footer>
  );
}
