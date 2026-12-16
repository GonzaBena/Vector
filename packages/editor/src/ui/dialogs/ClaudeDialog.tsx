import { useEffect, useState } from "react";
import type { FileFlows } from "../../actions/file";
import { serverInfo, type ServerInfo } from "../../net/api";
import { formatShortcut } from "../../actions/registry";
import { Dialog } from "./Dialog";

const DEFAULT_PORT = 7431;

function mcpSnippet(port: number): string {
  const entry: Record<string, unknown> = {
    command: "pnpm",
    args: ["vector-mcp"],
    ...(port !== DEFAULT_PORT ? { env: { VECTOR_PORT: String(port) } } : {}),
  };
  return JSON.stringify({ mcpServers: { vector: entry } }, null, 2);
}

/** Configuración › Claude…: live MCP connection status and `.mcp.json` configuration snippet. */
export function ClaudeDialog({ flows }: { flows: FileFlows }) {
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
  const snippet = mcpSnippet(port);
  const copy = () => {
    void navigator.clipboard?.writeText(snippet).then(
      () => setCopied(true),
      () => {},
    );
  };

  return (
    <Dialog
      title="Claude (MCP)"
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
        <kbd>{formatShortcut("Ctrl+Z")}</kbd>.
      </p>
      <div className="prefs-section">Configuración para .mcp.json</div>
      <pre className="code-block">{snippet}</pre>
    </Dialog>
  );
}
