import { createServer } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { SystemFonts } from "@vector/server";
import type { Backend } from "../src/backend";
import { registerTools } from "../src/tools";

export const fontFx = (n: string) => fileURLToPath(new URL(`../../core/test/fixtures/fonts/${n}`, import.meta.url));
export const fonts = () =>
  new SystemFonts([
    { family: "Noto Sans", weight: 400, style: "normal", path: fontFx("NotoSans-Regular.ttf") },
    { family: "Noto Sans", weight: 700, style: "normal", path: fontFx("NotoSans-Bold.ttf") },
  ]);

/** A port that was free a moment ago (fetch refuses some low ports such as 1). */
export async function freePort(): Promise<number> {
  const srv = createServer();
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const port = (srv.address() as { port: number }).port;
  await new Promise((r) => srv.close(r));
  return port;
}

/** Each test file runs `afterEach(runCleanups)`. */
export const cleanups: Array<() => Promise<void>> = [];
export async function runCleanups(): Promise<void> {
  while (cleanups.length) await cleanups.pop()!();
}

/** A fresh temp dir, removed by `runCleanups`. */
export async function tmp(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "vector-mcp-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

export async function connect(backend: Backend) {
  const server = new McpServer({ name: "vector", version: "0.1.0" });
  registerTools(server, backend);
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  cleanups.push(async () => {
    await client.close();
    await backend.close();
  });
  return client;
}

export type Content = Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
export async function call(client: Client, name: string, args: Record<string, unknown>) {
  const r = await client.callTool({ name, arguments: args });
  const content = r.content as Content;
  const text = content.find((c) => c.type === "text")?.text ?? "";
  return { isError: r.isError === true, content, text };
}
export const json = (r: { text: string }) => JSON.parse(r.text);
