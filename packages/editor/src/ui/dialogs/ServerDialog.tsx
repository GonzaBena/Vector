import { useEffect, useState } from "react";
import { baseName, type FileFlows } from "../../actions/file";
import { useDocSnapshot } from "../../doc/store-context";
import { serverInfo, type ServerInfo } from "../../net/api";
import { Dialog } from "./Dialog";

const CONN_LABEL = {
  open: "Conectado",
  connecting: "Conectando…",
  closed: "Sin conexión (reintentando…)",
} as const;

const CONN_TONE = {
  open: "ok",
  connecting: "warn",
  closed: "err",
} as const;

/** Configuración › Servidor…: wide studio view of server health, port, version, hub file and open documents. */
export function ServerDialog({ flows }: { flows: FileFlows }) {
  const { connection, path: activePath } = useDocSnapshot();
  const [info, setInfo] = useState<ServerInfo | null>(null);
  const [failed, setFailed] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);

  useEffect(() => {
    let live = true;
    const load = flows.api.serverInfo ?? serverInfo;
    load().then(
      (data) => live && setInfo(data),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [flows]);

  const addr = info ? `http://127.0.0.1:${info.port}` : location.origin;

  const copyAddr = () => {
    void navigator.clipboard?.writeText(addr).then(
      () => {
        setCopiedUrl(true);
        setTimeout(() => setCopiedUrl(false), 1800);
      },
      () => {},
    );
  };

  return (
    <Dialog
      title="Servidor"
      subtitle={info ? `127.0.0.1:${info.port}` : undefined}
      className="wide server-dlg"
      onCancel={() => flows.dismiss()}
      onDefault={() => flows.dismiss()}
      footer={
        <button type="button" className="btn pri" data-autofocus onClick={() => flows.dismiss()}>
          Cerrar
        </button>
      }
    >
      <div className="dlg-cols equal">
        <div className="dlg-card">
          <div className="dlg-card-head-row">
            <div className="dlg-card-title">Estado y conexión</div>
            <span className={`status-pop-badge tone-${CONN_TONE[connection]}`}>{CONN_LABEL[connection]}</span>
          </div>
          <dl className="info-dl">
            <dt>Dirección</dt>
            <dd className="info-dd-copy">
              <code>{addr}</code>
              <button type="button" className="btn info-copy-btn" onClick={copyAddr}>
                {copiedUrl ? "Copiado" : "Copiar"}
              </button>
            </dd>
            <dt>Versión</dt>
            <dd>{failed ? "No disponible" : (info?.version ?? "…")}</dd>
            {info && (
              <>
                <dt>Proceso (PID)</dt>
                <dd>{info.pid}</dd>
              </>
            )}
          </dl>
        </div>

        <div className="dlg-card">
          <div className="dlg-card-title">Clientes y descubrimiento</div>
          <dl className="info-dl">
            <dt>Clientes conectados</dt>
            <dd>
              {info ? (
                <>
                  {info.editorClients} editor · {info.mcpClients} MCP
                  {info.mcpClientNames && info.mcpClientNames.length > 0 ? ` (${info.mcpClientNames.join(", ")})` : ""}
                </>
              ) : (
                "…"
              )}
            </dd>
            {info?.hubFile && (
              <>
                <dt>Archivo del hub</dt>
                <dd>
                  <code>{info.hubFile}</code>
                </dd>
              </>
            )}
          </dl>
          <p className="hint">El servidor escucha solo en loopback local para el editor y los agentes MCP.</p>
        </div>
      </div>

      {info && (
        <div className="dlg-card">
          <div className="dlg-card-head-row">
            <div className="dlg-card-title">Documentos abiertos en el servidor ({info.openDocuments.length})</div>
          </div>
          {info.openDocuments.length === 0 ? (
            <p className="hint">No hay documentos abiertos.</p>
          ) : (
            <ul className="info-list">
              {info.openDocuments.map((d) => {
                const isMcp = d.mcpActive === true || d.openedBy === "mcp";
                const actor = isMcp ? (d.mcpClient ? `${d.mcpClient} (MCP)` : "IA (MCP)") : d.openedBy === "editor" ? "editor" : null;
                const isCurrent = d.path === activePath;
                const label = d.unsaved ? (d.name ?? "Sin título") : baseName(d.path);
                return (
                  <li key={d.path} title={d.unsaved ? `${label} (en memoria)` : d.path}>
                    <span className="info-doc-name">
                      <span>{label}</span>
                      {isMcp && <span className="badge claude">{actor}</span>}
                    </span>
                    <span className="info-doc-right">
                      <span className="meta">
                        {d.unsaved ? "en memoria · sin guardar" : d.dirty ? "sin guardar" : "guardado"}
                        {!isMcp && actor ? ` · ${actor}` : ""}
                      </span>
                      {isCurrent ? (
                        <span className="badge">viendo</span>
                      ) : d.unsaved ? (
                        <button type="button" className="btn info-doc-open" onClick={() => void flows.store.attach(d.path, { activate: true })}>
                          Abrir
                        </button>
                      ) : (
                        <button type="button" className="btn info-doc-open" onClick={() => void flows.openPath(d.path)}>
                          Abrir
                        </button>
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </Dialog>
  );
}
