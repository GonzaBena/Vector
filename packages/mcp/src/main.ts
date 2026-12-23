import { pathToFileURL } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { SystemFonts } from "@vector/server";
import { connectBackend } from "./backend";
import { registerTools, VECTOR_MCP_INSTRUCTIONS } from "./tools";

const log = (m: string) => process.stderr.write(`${m}\n`);

export async function main(): Promise<void> {
  // VECTOR_MCP_FAKE_FONTS=1 is test-only: skips the slow system font scan.
  const loadFonts = process.env.VECTOR_MCP_FAKE_FONTS === "1" ? async () => new SystemFonts([]) : undefined;
  const backend = await connectBackend({ log, ...(loadFonts ? { loadFonts } : {}) });
  const server = new McpServer({ name: "vector", version: "1.0.0" }, { instructions: VECTOR_MCP_INSTRUCTIONS });
  server.server.oninitialized = () => {
    const client = server.server.getClientVersion();
    if (client?.name) backend.setClientName?.(client.name);
  };
  registerTools(server, backend);

  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    backend.close().then(
      () => process.exit(0),
      (e: unknown) => {
        log(`error al cerrar: ${e instanceof Error ? e.message : String(e)}`);
        process.exit(1);
      },
    );
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  // The terminal was closed: the last autosave may not be written yet.
  process.on("SIGHUP", stop);
  process.stdin.on("close", stop);

  await server.connect(new StdioServerTransport());
  log(`vector-mcp listo (${backend.kind})`);
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e: unknown) => {
    log(`vector-mcp: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  });
}
