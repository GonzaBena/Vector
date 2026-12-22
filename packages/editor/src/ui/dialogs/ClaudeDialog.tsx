import { useEffect, useState, useSyncExternalStore } from "react";
import { baseName, dirName, tildePath, type FileFlows } from "../../actions/file";
import { useDocSnapshot } from "../../doc/store-context";
import { serverInfo, type AgentMcpStatus, type ServerInfo } from "../../net/api";
import { formatShortcut } from "../../actions/registry";
import { Dialog } from "./Dialog";

const DEFAULT_PORT = 7431;

function mcpSnippet(port: number, projectDir?: string): string {
  const args = projectDir ? ["--dir", projectDir, "vector-mcp"] : ["vector-mcp"];
  const entry: Record<string, unknown> = {
    command: "pnpm",
    args,
    ...(port !== DEFAULT_PORT ? { env: { VECTOR_PORT: String(port) } } : {}),
  };
  return JSON.stringify({ mcpServers: { vector: entry } }, null, 2);
}

/** Configuración › IA (MCP)…: live MCP status, active MCP documents, local stdio snippet, and remote Cloud MCP endpoint. */
export function ClaudeDialog({ flows }: { flows: FileFlows }) {
  const { cloud, home } = useSyncExternalStore(flows.subscribe, flows.getSnapshot);
  const { path: activePath } = useDocSnapshot();
  const [info, setInfo] = useState<ServerInfo | null>(null);
  const [mcpAgents, setMcpAgents] = useState<AgentMcpStatus[] | null>(null);
  const [mcpBusy, setMcpBusy] = useState<string | null>(null);
  const [mcpMsg, setMcpMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let live = true;
    const load = flows.api.serverInfo ?? serverInfo;
    load().then(
      (data) => live && setInfo(data),
      () => {},
    );
    flows.api.terminal?.listMcpStatus?.().then(
      (list) => live && setMcpAgents(list),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [flows]);

  const toggleAgentMcp = async (agentId: string, action: "install" | "uninstall") => {
    const fn = action === "install" ? flows.api.terminal?.installMcp : flows.api.terminal?.uninstallMcp;
    if (!fn) return;
    setMcpBusy(agentId);
    setMcpMsg(null);
    try {
      const updated = await fn(agentId);
      setMcpAgents((prev) => (prev ? prev.map((a) => (a.agentId === updated.agentId ? updated : a)) : [updated]));
      setMcpMsg({
        kind: "ok",
        text: action === "install" ? `MCP y skill instalados en ${updated.label}.` : `MCP y skill quitados de ${updated.label}.`,
      });
    } catch (e) {
      setMcpMsg({ kind: "err", text: e instanceof Error ? e.message : "Error al actualizar MCP" });
    } finally {
      setMcpBusy(null);
    }
  };

  const port = info?.port ?? (Number(location.port) || DEFAULT_PORT);
  const snippet = mcpSnippet(port, info?.projectDir);
  const remoteBase = cloud?.url && !/^https?:\/\/127\.0\.0\.1/.test(cloud.url) ? cloud.url : null;
  const remoteMcpUrl = remoteBase !== null ? `${remoteBase}/api/cloud/mcp` : info?.cloudMcpEnabled ? `https://<tu-pc>.ts.net/api/cloud/mcp` : null;
  const mcpDocs = (info?.openDocuments ?? []).filter((d) => d.mcpActive === true || d.openedBy === "mcp");

  const copy = () => {
    void navigator.clipboard?.writeText(snippet).then(
      () => setCopied(true),
      () => {},
    );
  };

  return (
    <Dialog
      title="IA (MCP)"
      className="wide"
      onCancel={() => flows.dismiss()}
      onDefault={() => flows.dismiss()}
      footer={
        <>
          <button type="button" className="btn" onClick={copy}>
            {copied ? "Copiado" : "Copiar configuración"}
          </button>
          <button type="button" className="btn pri" data-autofocus onClick={() => flows.dismiss()}>
            Cerrar
          </button>
        </>
      }
    >
      <dl className="info-dl">
        <dt>Estado MCP</dt>
        <dd>
          {info === null
            ? "…"
            : info.mcpClients > 0
              ? `Conectado (${info.mcpClients} ${info.mcpClients === 1 ? "cliente" : "clientes"}${
                  info.mcpClientNames && info.mcpClientNames.length > 0 ? `: ${info.mcpClientNames.join(", ")}` : ""
                })`
              : "Sin clientes MCP conectados ahora"}
        </dd>
      </dl>

      {mcpDocs.length > 0 && (
        <div className="info-docs">
          <div className="prefs-section">Documentos en uso por MCP ({mcpDocs.length})</div>
          <ul className="info-list">
            {mcpDocs.map((d) => {
              const isCurrent = d.path === activePath;
              return (
                <li key={d.path} title={d.path}>
                  <span className="info-doc-name">
                    <span>{baseName(d.path)}</span>
                    <span className="badge claude">{d.mcpClient ? `${d.mcpClient} (MCP)` : "IA (MCP)"}</span>
                    <span className="meta">{tildePath(dirName(d.path), home)}</span>
                  </span>
                  <span className="info-doc-right">
                    {isCurrent ? (
                      <span className="badge">viendo</span>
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
        </div>
      )}

      <p>
        Las ediciones que haga cualquier IA por MCP aparecen en vivo en el lienzo y se deshacen con{" "}
        <kbd>{formatShortcut("Ctrl+Z")}</kbd>. Incluye herramientas para listar y usar tus <b>plantillas globales</b> y{" "}
        <b>proyectos de Mi Nube</b>.
      </p>
      {mcpAgents !== null && mcpAgents.length > 0 && flows.api.terminal?.installMcp && (
        <>
          <div className="prefs-section">Instalar MCP y skill automáticamente en tus agentes locales</div>
          {mcpMsg !== null && (
            <div className={`mcp-notice ${mcpMsg.kind}`} role="status">
              {mcpMsg.text}
            </div>
          )}
          <div className="mcp-install-list">
            {mcpAgents.map((a) => (
              <div key={a.agentId} className="mcp-install-row">
                <div className="mcp-install-info">
                  <div className="mcp-install-top">
                    <span className={`agent-dot ${a.installed ? "running" : "exited"}`} aria-hidden="true" />
                    <span className="mcp-install-name">{a.label}</span>
                    <span className={`mcp-badge ${a.mcpConfigured ? "ok" : "off"}`}>
                      {a.mcpConfigured ? "MCP instalado" : "Sin MCP"}
                    </span>
                    {a.skillInstalled ? (
                      <span className="mcp-badge ok">Skill</span>
                    ) : a.mcpConfigured && a.skillInstalled === false ? (
                      <span className="mcp-badge off">Sin skill</span>
                    ) : null}
                  </div>
                  <div
                    className="mcp-install-path"
                    title={a.skillPath ? `${a.configPath}\nSkill: ${a.skillPath}` : a.configPath}
                  >
                    {tildePath(a.configPath, home)}
                    {a.skillInstalled && a.skillPath ? ` · Skill: ${tildePath(a.skillPath, home)}` : ""}
                  </div>
                </div>
                <div className="mcp-install-actions">
                  {a.mcpConfigured ? (
                    <>
                      <button
                        type="button"
                        className="btn"
                        disabled={mcpBusy !== null}
                        onClick={() => void toggleAgentMcp(a.agentId, "install")}
                      >
                        Actualizar
                      </button>
                      <button
                        type="button"
                        className="btn"
                        disabled={mcpBusy !== null}
                        onClick={() => void toggleAgentMcp(a.agentId, "uninstall")}
                      >
                        Quitar
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="btn pri"
                      disabled={mcpBusy !== null}
                      onClick={() => void toggleAgentMcp(a.agentId, "install")}
                    >
                      {mcpBusy === a.agentId ? "Instalando…" : "Instalar MCP"}
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </>
      )}
      <div className="prefs-section">Configuración local (para .mcp.json o cualquier cliente MCP)</div>
      <pre className="code-block">{snippet}</pre>
      {remoteMcpUrl !== null && (
        <>
          <div className="prefs-section">MCP remoto (sin instalar Vector en otra PC)</div>
          <pre className="code-block">{`claude mcp add --transport http vector ${remoteMcpUrl}`}</pre>
          <div className="hint">
            Con <code>tailscale serve</code> se autentica solo con tu cuenta de Tailscale (o pasá{" "}
            <code>--header &quot;Authorization: Bearer &lt;token&gt;&quot;</code>). Solo accede a archivos dentro de{" "}
            <code>--cloud-dir</code>.
          </div>
        </>
      )}
    </Dialog>
  );
}
