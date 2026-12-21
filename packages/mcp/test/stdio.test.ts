import { describe, it, expect } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";

/**
 * Spawns main.ts over stdio. VECTOR_MCP_FAKE_FONTS=1 (test-only) skips the slow system font scan;
 * a free VECTOR_PORT guarantees no hub is found, so the local backend is used.
 */
describe("main.ts over stdio", () => {
  it("lists the tools", async () => {
    const main = fileURLToPath(new URL("../src/main.ts", import.meta.url));
    const probe = createServer();
    await new Promise<void>((r) => probe.listen(0, "127.0.0.1", r));
    const port = (probe.address() as { port: number }).port;
    await new Promise((r) => probe.close(r));
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ["--import", "tsx", main],
      env: { ...(process.env as Record<string, string>), VECTOR_MCP_FAKE_FONTS: "1", VECTOR_PORT: String(port) },
      stderr: "ignore",
    });
    const client = new Client({ name: "test", version: "0" });
    try {
      await client.connect(transport);
      const { tools } = await client.listTools();
      expect(tools).toHaveLength(34);
      expect(client.getInstructions()).toContain("get_selection");
    } finally {
      await client.close();
    }
  }, 30_000);
});
