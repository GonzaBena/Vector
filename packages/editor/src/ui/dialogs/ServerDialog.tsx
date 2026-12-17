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

/** Configuración › Servidor…: connection state, port, version, discovery file and open documents. */
export function ServerDialog({ flows }: { flows: FileFlows }) {
  const { connection, path: activePath } = useDocSnapshot();
  const [info, setInfo] = useState<ServerInfo | null>(null);
  const [failed, setFailed] = useState(false);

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

  return (
    <Dialog
      title="Servidor"
      onCancel={() => flows.dismiss()}
      onDefault={() => flows.dismiss()}
      footer={
        <button type="button" className="btn pri" data-autofocus onClick={() => flows.dismiss()}>
          Cerrar
        </button>
      }
    >
      <dl className="info-dl">
        <dt>Estado</dt>
        <dd>{CONN_LABEL[connection]}</dd>
        <dt>Dirección</dt>
        <dd>
          <code>{info ? `http://127.0.0.1:${info.port}` : location.origin}</code>
        </dd>
        <dt>Versión</dt>
        <dd>{failed ? "No disponible" : (info?.version ?? "…")}</dd>
        {info && (
          <>
            <dt>Proceso (PID)</dt>
            <dd>{info.pid}</dd>
            {info.hubFile && (
              <>
                <dt>Archivo del hub</dt>
                <dd>
                  <code>{info.hubFile}</code>
                </dd>
              </>
            )}
            <dt>Clientes conectados</dt>
            <dd>
              {info.editorClients} editor · {info.mcpClients} MCP
              {info.mcpClientNames && info.mcpClientNames.length > 0 ? ` (${info.mcpClientNames.join(", ")})` : ""}
            </dd>
          </>
        )}
      </dl>
      {info && (
        <div className="info-docs">
          <div className="prefs-section">Documentos abiertos en el servidor ({info.openDocuments.length})</div>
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
