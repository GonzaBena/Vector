/// <reference types="node" />
/**
 * Test helpers for the hub tests (node environment): a real server on port 0, temp dirs, a raw
 * MCP client on Node's global WebSocket and bounded waits. Everything registered is undone in
 * `cleanup()` (call it from afterEach).
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startServer, SystemFonts, Workspace } from "@vector/server";

const fontFx = (n: string) => fileURLToPath(new URL(`../../core/test/fixtures/fonts/${n}`, import.meta.url));
const fonts = new SystemFonts([
  { family: "Noto Sans", weight: 400, style: "normal", path: fontFx("NotoSans-Regular.ttf") },
  { family: "Noto Sans", weight: 700, style: "normal", path: fontFx("NotoSans-Bold.ttf") },
]);

export type Server = Awaited<ReturnType<typeof startServer>>;

const cleanups: (() => Promise<void> | void)[] = [];

export async function cleanup(): Promise<void> {
  while (cleanups.length > 0) await cleanups.pop()!();
}

export function onCleanup(fn: () => Promise<void> | void): void {
  cleanups.push(fn);
}

/** A fresh temp dir, removed after the test. */
export async function tmp(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "vector-editor-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/**
 * A server with its own Workspace, serving the built editor from `editorDir` if given. `close()` may
 * be called by the test too (it is idempotent).
 */
export async function serve(port = 0, editorDir?: string): Promise<Server> {
  const workspace = new Workspace({ systemFonts: fonts, log: () => {} });
  const server = await startServer({ port, workspace, ...(editorDir === undefined ? {} : { editorDir }) });
  cleanups.push(() => server.close());
  return server;
}

export const hubUrl = (server: Server) => `ws://127.0.0.1:${server.port}/hub`;

/** Polls `pred` until it holds (or fails after `timeoutMs`). */
export async function until(pred: () => boolean, timeoutMs = 3000, what = "condition"): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

type Msg = Record<string, unknown> & { type?: string; id?: string };

/** A raw MCP client (role `mcp`) with a message queue. */
export class McpClient {
  private readonly ws: WebSocket;
  private readonly queue: Msg[] = [];
  private seq = 0;

  private constructor(url: string) {
    this.ws = new WebSocket(url);
    this.ws.addEventListener("message", (e) => this.queue.push(JSON.parse(String(e.data)) as Msg));
    cleanups.push(() => this.ws.close());
  }

  static async connect(server: Server): Promise<McpClient> {
    const c = new McpClient(hubUrl(server));
    await new Promise<void>((res, rej) => {
      c.ws.addEventListener("open", () => res(), { once: true });
      c.ws.addEventListener("error", () => rej(new Error("mcp client could not connect")), { once: true });
    });
    c.ws.send(JSON.stringify({ type: "hello", role: "mcp" }));
    return c;
  }

  async request(operation: unknown): Promise<Msg> {
    const id = `m${++this.seq}`;
    this.ws.send(JSON.stringify({ type: "request", id, operation }));
    let found: Msg | undefined;
    await until(() => (found = this.queue.find((m) => m.type === "response" && m.id === id)) !== undefined);
    return found!;
  }
}
