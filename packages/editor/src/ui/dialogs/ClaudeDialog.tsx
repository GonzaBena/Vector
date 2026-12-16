import { useEffect, useState, useSyncExternalStore } from "react";
import type { FileFlows } from "../../actions/file";
import { serverInfo, type ServerInfo } from "../../net/api";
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

/** Configuración › Claude…: live MCP connection status, local stdio snippet, and remote Cloud MCP endpoint. */
export function ClaudeDialog({ flows }: { flows: FileFlows }) {
  const { cloud } = useSyncExternalStore(flows.subscribe, flows.getSnapshot);
  const [info, setInfo] = useState<ServerInfo | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let live = true;
    const load = flows.api.serverInfo ?? serverInfo;
    load().then(
      (data) => live && setInfo(data),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [flows]);

  const port = info?.port ?? (Number(location.port) || DEFAULT_PORT);
  const snippet = mcpSnippet(port, info?.projectDir);
  const remoteBase = cloud?.url && !/^https?:\/\/127\.0\.0\.1/.test(cloud.url) ? cloud.url : null;
  const remoteMcpUrl = remoteBase !== null ? `${remoteBase}/api/cloud/mcp` : info?.cloudMcpEnabled ? `https://<tu-pc>.ts.net/api/cloud/mcp` : null;

  const copy = () => {
    void navigator.clipboard?.writeText(snippet).then(
      () => setCopied(true),
      () => {},
    );
  };

  return (
    <Dialog
      title="Claude (MCP)"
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
              ? `Conectado (${info.mcpClients} ${info.mcpClients === 1 ? "cliente" : "clientes"})`
              : "Sin clientes MCP conectados ahora"}
        </dd>
      </dl>
      <p>
        Las ediciones que haga Claude por MCP aparecen en vivo en el lienzo y se deshacen con{" "}
        <kbd>{formatShortcut("Ctrl+Z")}</kbd>. Incluye herramientas para listar y usar tus <b>plantillas globales</b> y{" "}
        <b>proyectos de Mi Nube</b>.
      </p>
      <div className="prefs-section">Configuración local (para .mcp.json o Claude global)</div>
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
