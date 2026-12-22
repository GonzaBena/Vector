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

/** Configuración › IA (MCP)…: wide 2-column studio view of live MCP status, auto-installer, and manual/remote config. */
export function ClaudeDialog({ flows }: { flows: FileFlows }) {
  const { cloud, home } = useSyncExternalStore(flows.subscribe, flows.getSnapshot);
  const { path: activePath } = useDocSnapshot();
  const [info, setInfo] = useState<ServerInfo | null>(null);
  const [mcpAgents, setMcpAgents] = useState<AgentMcpStatus[] | null>(null);
  const [mcpBusy, setMcpBusy] = useState<string | null>(null);
  const [mcpMsg, setMcpMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [copiedRemote, setCopiedRemote] = useState(false);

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
  const remoteCmd = remoteMcpUrl !== null ? `claude mcp add --transport http vector ${remoteMcpUrl}` : null;
  const mcpDocs = (info?.openDocuments ?? []).filter((d) => d.mcpActive === true || d.openedBy === "mcp");
  const hasAutoInstall = mcpAgents !== null && mcpAgents.length > 0 && Boolean(flows.api.terminal?.installMcp);

  const copy = () => {
    void navigator.clipboard?.writeText(snippet).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1800);
      },
      () => {},
    );
  };

  const copyRemote = () => {
    if (!remoteCmd) return;
    void navigator.clipboard?.writeText(remoteCmd).then(
      () => {
        setCopiedRemote(true);
        setTimeout(() => setCopiedRemote(false), 1800);
      },
      () => {},
    );
  };

  const connectedText =
    info === null
      ? "…"
      : info.mcpClients > 0
        ? `Conectado (${info.mcpClients} ${info.mcpClients === 1 ? "cliente" : "clientes"}${
            info.mcpClientNames && info.mcpClientNames.length > 0 ? `: ${info.mcpClientNames.join(", ")}` : ""
          })`
        : "Sin clientes MCP conectados ahora";

  return (
    <Dialog
      title="IA (MCP)"
      subtitle="Colaboración en vivo por Model Context Protocol"
      className={hasAutoInstall ? "xl mcp-dlg" : "wide mcp-dlg"}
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
      <div className="mcp-status-banner">
        <div className="mcp-status-left">
          <span className={`dot ${info && info.mcpClients > 0 ? "tone-ok" : "tone-off"}`} aria-hidden="true" />
          <div>
            <div className="mcp-status-title">{connectedText}</div>
            <div className="mcp-status-sub">
              Las ediciones que haga cualquier IA por MCP aparecen en vivo en el lienzo y se deshacen con{" "}
              <kbd className="kbd-key">{formatShortcut("Ctrl+Z")}</kbd>. Incluye acceso a <b>plantillas globales</b> y{" "}
              <b>proyectos de Mi Nube</b>.
            </div>
          </div>
        </div>
      </div>

      {mcpDocs.length > 0 && (
        <div className="dlg-card">
          <div className="dlg-card-title">Documentos en uso por MCP ({mcpDocs.length})</div>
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

      <div className={hasAutoInstall ? "dlg-cols" : "dlg-col"}>
        {hasAutoInstall && (
          <div className="dlg-card">
            <div className="dlg-card-title">Instalar MCP y skill en agentes locales</div>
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
          </div>
        )}

        <div className="dlg-col">
          <div className="dlg-card">
            <div className="dlg-card-head-row">
              <div className="dlg-card-title">Configuración local (.mcp.json)</div>
              <button type="button" className="btn info-copy-btn" onClick={copy}>
                {copied ? "Copiado" : "Copiar JSON"}
              </button>
            </div>
            <pre className="code-block">{snippet}</pre>
          </div>

          {remoteCmd !== null && (
            <div className="dlg-card">
              <div className="dlg-card-head-row">
                <div className="dlg-card-title">MCP remoto (sin instalar Vector en otra PC)</div>
                <button type="button" className="btn info-copy-btn" onClick={copyRemote}>
                  {copiedRemote ? "Copiado" : "Copiar comando"}
                </button>
              </div>
              <pre className="code-block">{remoteCmd}</pre>
              <div className="hint">
                Con <code>tailscale serve</code> se autentica solo con tu cuenta de Tailscale (o pasá{" "}
                <code>--header &quot;Authorization: Bearer &lt;token&gt;&quot;</code>). Solo accede a archivos dentro de{" "}
                <code>--cloud-dir</code>.
              </div>
            </div>
          )}
        </div>
      </div>
    </Dialog>
  );
}
