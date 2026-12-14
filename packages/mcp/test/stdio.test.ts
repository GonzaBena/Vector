import { describe, it, expect } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";

/**
 * Spawns main.ts over stdio. VECTOR_MCP_FAKE_FONTS=1 (test-only) skips the slow system font scan;
 * VECTOR_PORT=1 guarantees no hub is found, so the local backend is used.
 */
describe("main.ts over stdio", () => {
  it("lists the tools", async () => {
    const main = fileURLToPath(new URL("../src/main.ts", import.meta.url));
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ["--import", "tsx", main],
      env: { ...(process.env as Record<string, string>), VECTOR_MCP_FAKE_FONTS: "1", VECTOR_PORT: "1" },
      stderr: "ignore",
    });
    const client = new Client({ name: "test", version: "0" });
    await client.connect(transport);
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(22);
    await client.close();
  }, 30_000);
});
