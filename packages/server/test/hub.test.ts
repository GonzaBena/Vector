import { afterEach, describe, it, expect } from "vitest";
import { spawn } from "node:child_process";
import { request as httpRequest } from "node:http";
import { mkdtemp, mkdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { canonicalPath } from "../src/paths";
import { SystemFonts } from "../src/fonts/system";
import { Workspace } from "../src/workspace";
import { startServer } from "../src/hub";
import { DEFAULT_PORT, parseArgs } from "../src/cli";

const fontFx = (n: string) => fileURLToPath(new URL(`../../core/test/fixtures/fonts/${n}`, import.meta.url));
const fonts = new SystemFonts([
  { family: "Noto Sans", weight: 400, style: "normal", path: fontFx("NotoSans-Regular.ttf") },
]);
const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));

const createOp = (path: string) =>
  ({ op: "create", path, name: "Caja", width: 300, height: 200, colorMode: "cmyk" }) as const;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Msg = Record<string, unknown> & { type?: string; id?: string };
type Server = Awaited<ReturnType<typeof startServer>>;

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

/** A fresh temp dir, removed after the test (after everything registered later is cleaned up). */
async function tmp(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "vector-hub-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function serve(opts: { editorDir?: string; editorTimeoutMs?: number } = {}) {
  const workspace = new Workspace({ systemFonts: fonts, log: () => {} });
  const server = await startServer({ port: 0, workspace, ...opts });
  cleanups.push(() => server.close());
  return { server, workspace };
}

/**
 * Makes every workspace operation take `ms` longer, so a test can act while one is in flight.
 *
 * Timing margins (M-2): tests using this delay operations by 150 ms and act after 30-40 ms, so a
 * loaded machine has ~110 ms of slack before the operation finishes; message delivery on loopback
 * is well under that. The timeout test accepts [180, 1500) ms for a 200 ms timeout.
 */
function slowDown(workspace: Workspace, ms: number) {
  const orig = workspace.handle.bind(workspace) as (op: unknown) => Promise<unknown>;
  workspace.handle = (async (op: unknown) => {
    await sleep(ms);
    return orig(op);
  }) as typeof workspace.handle;
}

/** Sends hello + opened without waiting for the answer. */
async function rawEditor(server: Server): Promise<Client> {
  const e = new Client(server);
  await e.open();
  e.send({ type: "hello", role: "editor" });
  return e;
}

/** A real `ws` client with a message queue. */
class Client {
  readonly ws: WebSocket;
  private readonly queue: Msg[] = [];
  private readonly waiters: (() => void)[] = [];
  private seq = 0;
  closed: Promise<{ code: number }>;

  constructor(server: Server, headers: Record<string, string> = {}, path = "/hub") {
    this.ws = new WebSocket(`ws://127.0.0.1:${server.port}${path}`, { headers });
    this.ws.on("message", (data) => {
      this.queue.push(JSON.parse(String(data)) as Msg);
      for (const w of this.waiters.splice(0)) w();
    });
    this.ws.on("error", () => {});
    this.closed = new Promise((r) => this.ws.on("close", (code) => r({ code })));
    cleanups.push(() => this.ws.close());
  }

  open(): Promise<void> {
    return new Promise((res, rej) => {
      this.ws.once("open", () => res());
      this.ws.once("error", rej);
    });
  }

  send(m: unknown) {
    this.ws.send(typeof m === "string" ? m : JSON.stringify(m));
  }

  async next(pred: (m: Msg) => boolean = () => true, timeoutMs = 3000): Promise<Msg> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const i = this.queue.findIndex(pred);
      if (i >= 0) return this.queue.splice(i, 1)[0]!;
      const left = deadline - Date.now();
      if (left <= 0) throw new Error("timed out waiting for a message");
      await new Promise<void>((r) => {
        const t = setTimeout(r, left);
        this.waiters.push(() => {
          clearTimeout(t);
          r();
        });
      });
    }
  }

  /** Resolves with no message if none matching arrives within `ms`. */
  async none(pred: (m: Msg) => boolean, ms: number): Promise<void> {
    await sleep(ms);
    expect(this.queue.filter(pred)).toEqual([]);
  }

  async request(operation: unknown): Promise<Msg> {
    const id = `r${++this.seq}`;
    this.send({ type: "request", id, operation });
    return this.next((m) => m.type === "response" && m.id === id);
  }
}

async function mcp(server: Server): Promise<Client> {
  const c = new Client(server);
  await c.open();
  c.send({ type: "hello", role: "mcp" });
  return c;
}

async function editor(server: Server, ...paths: string[]): Promise<Client> {
  const c = new Client(server);
  await c.open();
  c.send({ type: "hello", role: "editor" });
  for (const path of paths) {
    c.send({ type: "opened", path });
    expect(await c.next((m) => m.path === path)).toEqual({ type: "registered", path });
  }
  return c;
}

function rawGet(
  port: number,
  path: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: string; type: string | undefined }> {
  return new Promise((res, rej) => {
    const req = httpRequest({ host: "127.0.0.1", port, path, method: "GET", headers }, (r) => {
      let body = "";
      r.on("data", (c) => (body += String(c)));
      r.on("end", () => res({ status: r.statusCode ?? 0, body, type: r.headers["content-type"] }));
    });
    req.on("error", rej);
    req.end();
  });
}

describe("HTTP", () => {
  it("GET /health answers ok", async () => {
    const { server } = await serve();
    const r = await fetch(`http://127.0.0.1:${server.port}/health`);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toMatch(/^application\/json/);
    expect(await r.json()).toEqual({ ok: true, name: "vector", version: "0.1.0" });
    expect(server.url).toBe(`http://127.0.0.1:${server.port}`);
  });

  it("serves a placeholder page without editorDir", async () => {
    const { server } = await serve();
    const r = await fetch(`http://127.0.0.1:${server.port}/`);
    expect(r.status).toBe(200);
    const html = await r.text();
    expect(html).toContain("<title>Vector</title>");
    expect(html).toContain("Vector — el editor llega en el plan 3");
  });

  it("serves editorDir statically and refuses path traversal", async () => {
    const root = await tmp();
    const editorDir = join(root, "editor");
    await mkdir(join(editorDir, "assets"), { recursive: true });
    await writeFile(join(editorDir, "index.html"), "<h1>editor</h1>");
    await writeFile(join(editorDir, "assets", "app.js"), "console.log(1)");
    await writeFile(join(root, "package.json"), "{\"secret\":true}");
    const { server } = await serve({ editorDir });

    const index = await rawGet(server.port, "/");
    expect(index).toMatchObject({ status: 200, body: "<h1>editor</h1>" });
    expect(index.type).toMatch(/^text\/html/);
    const js = await rawGet(server.port, "/assets/app.js");
    expect(js.status).toBe(200);
    expect(js.type).toMatch(/javascript/);

    expect((await rawGet(server.port, "/../package.json")).status).toBe(404);
    expect((await rawGet(server.port, "/%2e%2e/package.json")).status).toBe(404);
    expect((await rawGet(server.port, "/missing.js")).status).toBe(404);

    // A symlink inside editorDir that leads outside it.
    await symlink(join(root, "package.json"), join(editorDir, "leak.json"));
    expect((await rawGet(server.port, "/leak.json")).status).toBe(404);
    await symlink(root, join(editorDir, "up"));
    expect((await rawGet(server.port, "/up/package.json")).status).toBe(404);

    await writeFile(join(editorDir, "m.mjs"), "export {}");
    await writeFile(join(editorDir, "w.wasm"), "");
    expect((await rawGet(server.port, "/m.mjs")).type).toMatch(/javascript/);
    expect((await rawGet(server.port, "/w.wasm")).type).toBe("application/wasm");
  });

  it("refuses a foreign Host header with 403 (DNS rebinding)", async () => {
    const { server } = await serve();
    expect((await rawGet(server.port, "/health", { Host: "evil.example" })).status).toBe(403);
    expect((await rawGet(server.port, "/health", { Host: `evil.example:${server.port}` })).status).toBe(403);
    expect((await rawGet(server.port, "/health", { Host: `localhost:${server.port}` })).status).toBe(200);
  });

  it("answers other methods with 405", async () => {
    const { server } = await serve();
    const r = await fetch(`http://127.0.0.1:${server.port}/health`, { method: "POST" });
    expect(r.status).toBe(405);
  });
});

describe("WebSocket security", () => {
  it("rejects an upgrade with a foreign Origin (403)", async () => {
    const { server } = await serve();
    const c = new Client(server, { Origin: "https://evil.example" });
    const status = await new Promise<number>((res) => {
      c.ws.on("unexpected-response", (_req, r) => res(r.statusCode ?? 0));
      c.ws.on("error", () => res(-1));
    });
    expect(status).toBe(403);
  });

  it("accepts the local origin and an absent Origin", async () => {
    const { server } = await serve();
    await new Client(server, { Origin: `http://localhost:${server.port}` }).open();
    await new Client(server, { Origin: `http://127.0.0.1:${server.port}` }).open();
    await new Client(server).open();
  });

  it("rejects an upgrade with a foreign Host (403)", async () => {
    const { server } = await serve();
    const c = new Client(server, { Host: `rebind.example:${server.port}` });
    const status = await new Promise<number>((res) => {
      c.ws.on("unexpected-response", (_req, r) => res(r.statusCode ?? 0));
      c.ws.on("error", () => res(-1));
    });
    expect(status).toBe(403);
  });

  it("refuses a second hello with another role", async () => {
    const { server } = await serve();
    const c = await mcp(server);
    c.send({ type: "hello", role: "mcp" });
    c.send({ type: "hello", role: "editor" });
    expect(await c.next()).toMatchObject({ type: "error", code: "INVALID_OPERATION" });
    c.send({ type: "opened", path: "/tmp/x.vct" });
    expect(await c.next()).toMatchObject({ type: "error", code: "INVALID_OPERATION" });
  });

  it("answers another upgrade path with 404", async () => {
    const { server } = await serve();
    const c = new Client(server, {}, "/other");
    const status = await new Promise<number>((res) => {
      c.ws.on("unexpected-response", (_req, r) => res(r.statusCode ?? 0));
      c.ws.on("error", () => res(-1));
    });
    expect(status).toBe(404);
  });

  it("closes with 1008 on an unknown role", async () => {
    const { server } = await serve();
    const c = new Client(server);
    await c.open();
    c.send({ type: "hello", role: "admin" });
    expect((await c.next()).type).toBe("error");
    expect((await c.closed).code).toBe(1008);
  });

  it("refuses editor-only messages from a non-editor", async () => {
    const { server } = await serve();
    const c = await mcp(server);
    c.send({ type: "opened", path: "/tmp/x.vct" });
    expect(await c.next()).toMatchObject({ type: "error", code: "INVALID_OPERATION" });
  });
});

describe("routing without an editor", () => {
  it("the workspace answers create + createNode + summary", async () => {
    const { server } = await serve();
    const p = join(await tmp(), "a.vct");
    const c = await mcp(server);
    expect(await c.request(createOp(p))).toMatchObject({ ok: true });
    const created = await c.request({ op: "createNode", path: p, node: { type: "rect" } });
    expect(created).toMatchObject({ ok: true });
    const s = await c.request({ op: "summary", path: p });
    expect(s.ok).toBe(true);
    expect(JSON.stringify(s.result)).toContain("rect");
  });

  it("treats a request before hello as mcp", async () => {
    const { server } = await serve();
    const p = join(await tmp(), "a.vct");
    const c = new Client(server);
    await c.open();
    expect(await c.request(createOp(p))).toMatchObject({ ok: true });
  });

  it("answers a malformed operation with INVALID_OPERATION", async () => {
    const { server } = await serve();
    const c = await mcp(server);
    const r = await c.request({ op: "nope", path: "/tmp/a.vct" });
    expect(r).toMatchObject({ type: "response", ok: false, error: { code: "INVALID_OPERATION" } });
    const rel = await c.request({ op: "summary", path: "a.vct" });
    expect(rel).toMatchObject({ ok: false, error: { code: "INVALID_PATH" } });
  });

  it("survives invalid JSON and messages without type", async () => {
    const { server } = await serve();
    const c = await mcp(server);
    c.send("{not json");
    c.send({ id: "x1" });
    expect(await c.next((m) => m.id === "x1")).toMatchObject({
      type: "response",
      ok: false,
      error: { code: "INVALID_OPERATION" },
    });
    const p = join(await tmp(), "a.vct");
    expect(await c.request(createOp(p))).toMatchObject({ ok: true });
  });
});

describe("editor authority", () => {
  it("forwards operations on a registered path to the editor; the file is untouched", async () => {
    const { server, workspace } = await serve();
    const p = join(await tmp(), "a.vct");
    const c = await mcp(server);
    await c.request(createOp(p));
    const before = (await stat(p)).mtimeMs;

    // The workspace session is clean: it is closed and the editor gets the path.
    const e = await editor(server, join(p, "..", ".", "a.vct"));
    expect(workspace.isOpen(p)).toBe(false);

    const pending = c.request({ op: "summary", path: p });
    const fwd = await e.next((m) => m.type === "request");
    expect(fwd.operation).toEqual({ op: "summary", path: p });
    e.send({ type: "response", id: fwd.id, ok: true, result: { from: "editor" } });
    expect(await pending).toMatchObject({ ok: true, result: { from: "editor" } });

    const create = c.request(createOp(p));
    const fwd2 = await e.next((m) => m.type === "request");
    e.send({ type: "response", id: fwd2.id, ok: false, error: { code: "FILE_EXISTS", detail: "x" } });
    expect(await create).toMatchObject({ ok: false, error: { code: "FILE_EXISTS", detail: "x" } });

    const bad = c.request({ op: "summary", path: p });
    const fwd3 = await e.next((m) => m.type === "request");
    e.send({ type: "response", id: fwd3.id, ok: false, error: "boom" });
    expect(await bad).toMatchObject({ ok: false, error: { code: "EDITOR_UNAVAILABLE" } });

    expect((await stat(p)).mtimeMs).toBe(before);
  });

  it("times out a silent editor: unregisters its paths and closes its socket", async () => {
    const { server, workspace } = await serve({ editorTimeoutMs: 200 });
    const dir = await tmp();
    const p = join(dir, "a.vct");
    const q = join(dir, "b.vct");
    const c = await mcp(server);
    await c.request(createOp(p));
    await c.request(createOp(q));
    const e = await editor(server, p, q);

    const t0 = Date.now();
    const pending = c.request({ op: "summary", path: p });
    const fwd = await e.next((m) => m.type === "request");
    const r = await pending;
    const elapsed = Date.now() - t0;
    expect(r).toMatchObject({ ok: false, error: { code: "EDITOR_UNAVAILABLE" } });
    expect(elapsed).toBeGreaterThanOrEqual(180);
    expect(elapsed).toBeLessThan(1500);

    // The editor is told it lost its paths: its socket is closed.
    await e.closed;
    expect(fwd.id).toBeDefined();
    await c.none((m) => m.type === "response", 50);

    // Both paths went back to the workspace, which answers (reopening the files from disk).
    expect(await c.request({ op: "summary", path: p })).toMatchObject({ ok: true });
    expect(await c.request({ op: "summary", path: q })).toMatchObject({ ok: true });
    expect(workspace.isOpen(p)).toBe(true);
    expect(workspace.isOpen(q)).toBe(true);

    // A reconnecting editor must register again, through the conflict check.
    await c.request({ op: "createNode", path: p, node: { type: "rect" } });
    const e2 = await rawEditor(server);
    e2.send({ type: "opened", path: p });
    expect(await e2.next()).toEqual({ type: "conflict", path: p });
  });

  it("an editor disconnect fails pending requests and hands paths back to the workspace", async () => {
    const { server } = await serve();
    const p = join(await tmp(), "a.vct");
    const c = await mcp(server);
    await c.request(createOp(p));
    const e = await editor(server, p);

    const pending = c.request({ op: "summary", path: p });
    await e.next((m) => m.type === "request");
    e.ws.close();
    expect(await pending).toMatchObject({ ok: false, error: { code: "EDITOR_UNAVAILABLE" } });

    expect(await c.request({ op: "open", path: p })).toMatchObject({ ok: true });
    expect(await c.request({ op: "summary", path: p })).toMatchObject({ ok: true });
  });

  it("drops the response when the MCP socket closed mid-request", async () => {
    const { server } = await serve();
    const p = join(await tmp(), "a.vct");
    const c = await mcp(server);
    await c.request(createOp(p));
    const e = await editor(server, p);

    c.send({ type: "request", id: "gone", operation: { op: "summary", path: p } });
    const fwd = await e.next((m) => m.type === "request");
    c.ws.close();
    await c.closed;
    e.send({ type: "response", id: fwd.id, ok: true, result: {} });
    e.send({ type: "response", id: "unknown", ok: true, result: {} });

    const c2 = await mcp(server);
    const again = c2.request({ op: "summary", path: p });
    const fwd2 = await e.next((m) => m.type === "request");
    e.send({ type: "response", id: fwd2.id, ok: true, result: { still: "alive" } });
    expect(await again).toMatchObject({ ok: true, result: { still: "alive" } });
  });

  it("answers conflict when the workspace has unsaved changes on the path", async () => {
    const { server, workspace } = await serve();
    const p = join(await tmp(), "a.vct");
    const c = await mcp(server);
    await c.request(createOp(p));
    await c.request({ op: "createNode", path: p, node: { type: "rect" } });
    expect(workspace.isDirty(p)).toBe(true);

    const e = new Client(server);
    await e.open();
    e.send({ type: "hello", role: "editor" });
    e.send({ type: "opened", path: p });
    expect(await e.next()).toEqual({ type: "conflict", path: p });
    // Not registered: the workspace keeps answering.
    expect(await c.request({ op: "summary", path: p })).toMatchObject({ ok: true });
  });

  it("conflicts on unsaved MCP changes reached through a symlinked directory, by either path", async () => {
    const { server, workspace } = await serve();
    const dir = await tmp();
    await mkdir(join(dir, "real"));
    await symlink(join(dir, "real"), join(dir, "link"));
    const viaLink = join(dir, "link", "a.vct");
    const c = await mcp(server);
    await c.request(createOp(viaLink));
    await c.request({ op: "createNode", path: viaLink, node: { type: "rect" } });
    const real = await canonicalPath(viaLink);
    expect(workspace.isDirty(real)).toBe(true);

    for (const path of [real, viaLink]) {
      const e = new Client(server);
      await e.open();
      e.send({ type: "hello", role: "editor" });
      e.send({ type: "opened", path });
      expect(await e.next()).toEqual({ type: "conflict", path: real });
    }
  });

  it("a second editor opening the same path gets a conflict", async () => {
    const { server } = await serve();
    const p = join(await tmp(), "a.vct");
    await editor(server, p);
    const e2 = new Client(server);
    await e2.open();
    e2.send({ type: "hello", role: "editor" });
    e2.send({ type: "opened", path: p });
    expect(await e2.next()).toEqual({ type: "conflict", path: p });
  });

  it("rejects invalid paths in opened", async () => {
    const { server } = await serve();
    const e = new Client(server);
    await e.open();
    e.send({ type: "hello", role: "editor" });
    e.send({ type: "opened", path: "rel.vct" });
    expect(await e.next()).toEqual({ type: "error", path: "rel.vct", code: "INVALID_PATH" });
    e.send({ type: "opened", path: "/tmp/a.txt" });
    expect(await e.next()).toEqual({ type: "error", path: "/tmp/a.txt", code: "INVALID_PATH" });
  });

  it("closed unregisters the path", async () => {
    const { server, workspace } = await serve();
    const p = join(await tmp(), "a.vct");
    const c = await mcp(server);
    await c.request(createOp(p));
    const e = await editor(server, p);
    e.send({ type: "closed", path: p });
    await sleep(50);
    expect(workspace.isOpen(p)).toBe(false);
    expect(await c.request({ op: "summary", path: p })).toMatchObject({ ok: true });
    expect(workspace.isOpen(p)).toBe(true);
    await e.none((m) => m.type === "request", 20);
  });

  it("closed fails the requests still pending on that path", async () => {
    const { server } = await serve();
    const p = join(await tmp(), "a.vct");
    const e = await editor(server, p);
    const c = await mcp(server);
    const pending = c.request({ op: "summary", path: p });
    await e.next((m) => m.type === "request");
    e.send({ type: "closed", path: p });
    expect(await pending).toMatchObject({ ok: false, error: { code: "EDITOR_UNAVAILABLE" } });
  });

  it("race: opened right after an MCP edit is a busy conflict; the workspace keeps the file", async () => {
    // The reviewer's sequence: createNode, then immediately opened.
    const { server, workspace } = await serve();
    const p = join(await tmp(), "a.vct");
    const c = await mcp(server);
    await c.request(createOp(p));
    const e = await rawEditor(server);
    await sleep(20);
    const edit = c.request({ op: "createNode", path: p, node: { type: "rect" } });
    e.send({ type: "opened", path: p });
    expect(await e.next()).toMatchObject({ type: "conflict", path: p });
    expect(await edit).toMatchObject({ ok: true });
    expect(workspace.isOpen(p)).toBe(true);
    expect(workspace.isDirty(p)).toBe(true);
    const s = await c.request({ op: "summary", path: p });
    expect(s).toMatchObject({ ok: true });
    await e.none((m) => m.type === "request", 20);
  });

  for (const closedFirst of [false, true]) {
    it(`race (deterministic, closedFirst=${closedFirst}): an in-flight op makes opened busy`, async () => {
      const { server, workspace } = await serve();
      const p = join(await tmp(), "a.vct");
      const c = await mcp(server);
      await c.request(createOp(p));
      if (closedFirst) await c.request({ op: "close", path: p });
      slowDown(workspace, 150);
      const e = await rawEditor(server);
      const edit = c.request({ op: "createNode", path: p, node: { type: "rect" } });
      await sleep(40); // the request reached the hub and is in flight
      e.send({ type: "opened", path: p });
      expect(await e.next()).toEqual({ type: "conflict", path: p, reason: "busy" });
      expect(await edit).toMatchObject({ ok: true });
      expect(workspace.isDirty(p)).toBe(true);
    });
  }

  it("race: an op queued behind the hub's close makes opened busy", async () => {
    const { server, workspace } = await serve();
    const p = join(await tmp(), "a.vct");
    const c = await mcp(server);
    await c.request(createOp(p));
    slowDown(workspace, 150);
    const e = await rawEditor(server);
    e.send({ type: "opened", path: p });
    await sleep(40); // the hub is closing the clean session
    const s = c.request({ op: "summary", path: p });
    expect(await e.next()).toEqual({ type: "conflict", path: p, reason: "busy" });
    expect(await s).toMatchObject({ ok: true });
    expect(workspace.isOpen(p)).toBe(true);
  });

  it("two opened in a row from the same editor both get a clean answer", async () => {
    const { server, workspace } = await serve();
    const p = join(await tmp(), "a.vct");
    const c = await mcp(server);
    await c.request(createOp(p));
    const e = await rawEditor(server);
    e.send({ type: "opened", path: p });
    e.send({ type: "opened", path: p });
    expect(await e.next()).toEqual({ type: "registered", path: p });
    expect(await e.next()).toEqual({ type: "registered", path: p });
    expect(workspace.isOpen(p)).toBe(false);
  });

  it("forwarded saveAs onto a path open elsewhere is FILE_EXISTS", async () => {
    const { server } = await serve();
    const dir = await tmp();
    const [a, b, w] = ["a.vct", "b.vct", "w.vct"].map((n) => join(dir, n)) as [string, string, string];
    const c = await mcp(server);
    await c.request(createOp(w)); // open (clean) in the workspace
    const e1 = await editor(server, a);
    await editor(server, b);
    expect(await c.request({ op: "save", path: a, saveAs: b })).toMatchObject({
      ok: false,
      error: { code: "FILE_EXISTS" },
    });
    expect(await c.request({ op: "save", path: a, saveAs: w })).toMatchObject({
      ok: false,
      error: { code: "FILE_EXISTS" },
    });
    await e1.none((m) => m.type === "request", 20);
  });

  it("N-1: the target of a pending forwarded saveAs is reserved (editor and workspace)", async () => {
    const { server, workspace } = await serve({ editorTimeoutMs: 5000 });
    const dir = await tmp();
    const [a, b, c3] = ["a.vct", "b.vct", "c.vct"].map((n) => join(dir, n)) as [string, string, string];
    const c = await mcp(server);
    await c.request(createOp(a));
    await c.request(createOp(b));
    await c.request({ op: "close", path: a });
    await c.request({ op: "close", path: b });
    const e1 = await editor(server, a);

    // Window 1: another editor opens the target, the workspace touches it.
    const saveAs = c.request({ op: "save", path: a, saveAs: b });
    const fwd = await e1.next((m) => m.type === "request");
    const e2 = await rawEditor(server);
    e2.send({ type: "opened", path: b });
    expect(await e2.next()).toEqual({ type: "conflict", path: b, reason: "busy" });
    expect(await c.request({ op: "summary", path: b })).toMatchObject({
      ok: false,
      error: { code: "BUSY", detail: `${b} is being written by the editor` },
    });
    expect(workspace.isOpen(b)).toBe(false);
    e1.send({ type: "response", id: fwd.id, ok: true, result: { path: b, bytes: 1 } });
    expect(await saveAs).toMatchObject({ ok: true });

    // Window 2: the workspace creates the target of a pending forward.
    const saveAs2 = c.request({ op: "save", path: b, saveAs: c3 });
    const fwd2 = await e1.next((m) => m.type === "request");
    expect(fwd2.operation).toMatchObject({ op: "save", path: b, saveAs: c3 });
    expect(await c.request(createOp(c3))).toMatchObject({ ok: false, error: { code: "BUSY" } });
    expect(workspace.isOpen(c3)).toBe(false);
    e1.send({ type: "response", id: fwd2.id, ok: false, error: { code: "WRITE_FAILED", detail: "disk" } });
    expect(await saveAs2).toMatchObject({ ok: false, error: { code: "WRITE_FAILED" } });
    // A failed forward releases the target: the workspace may use it now.
    expect(await c.request(createOp(c3))).toMatchObject({ ok: true });
  });

  it("N-1: a successful forwarded saveAs moves the editor's registration to the new path", async () => {
    const { server, workspace } = await serve();
    const dir = await tmp();
    const [a, b] = ["a.vct", "b.vct"].map((n) => join(dir, n)) as [string, string];
    const c = await mcp(server);
    const e = await editor(server, a);

    const saveAs = c.request({ op: "save", path: a, saveAs: b });
    const fwd = await e.next((m) => m.type === "request");
    e.send({ type: "response", id: fwd.id, ok: true, result: { path: b, bytes: 1 } });
    expect(await saveAs).toMatchObject({ ok: true });

    // b now goes to the editor; a goes back to the workspace.
    const onB = c.request({ op: "summary", path: b });
    const fwdB = await e.next((m) => m.type === "request");
    expect(fwdB.operation).toEqual({ op: "summary", path: b });
    e.send({ type: "response", id: fwdB.id, ok: true, result: { at: "b" } });
    expect(await onB).toMatchObject({ ok: true, result: { at: "b" } });
    expect((await c.request({ op: "summary", path: a })).error).toMatchObject({ code: "FILE_NOT_FOUND" });
    expect(workspace.isOpen(b)).toBe(false);
  });

  it("N-1: the editor may send closed(old)/opened(new) itself before its saveAs response", async () => {
    const { server } = await serve();
    const dir = await tmp();
    const [a, b] = ["a.vct", "b.vct"].map((n) => join(dir, n)) as [string, string];
    const c = await mcp(server);
    const e = await editor(server, a);

    const saveAs = c.request({ op: "save", path: a, saveAs: b });
    const fwd = await e.next((m) => m.type === "request");
    e.send({ type: "closed", path: a });
    e.send({ type: "opened", path: b });
    expect(await e.next()).toEqual({ type: "registered", path: b });
    e.send({ type: "response", id: fwd.id, ok: true, result: { path: b, bytes: 1 } });
    expect(await saveAs).toMatchObject({ ok: true });

    const onB = c.request({ op: "summary", path: b });
    const fwdB = await e.next((m) => m.type === "request");
    e.send({ type: "response", id: fwdB.id, ok: true, result: {} });
    expect(await onB).toMatchObject({ ok: true });
    // Re-sent afterwards: still idempotent.
    e.send({ type: "opened", path: b });
    expect(await e.next()).toEqual({ type: "registered", path: b });
  });

  it("a successful forwarded newFromTemplate registers the new path for that editor", async () => {
    const { server, workspace } = await serve();
    const dir = await tmp();
    const [tpl, out] = ["tpl.vct", "new.vct"].map((n) => join(dir, n)) as [string, string];
    const c = await mcp(server);
    const e = await editor(server, tpl);

    const nft = c.request({ op: "newFromTemplate", path: out, templatePath: tpl, name: "n" });
    const fwd = await e.next((m) => m.type === "request");
    e.send({ type: "response", id: fwd.id, ok: true, result: { summary: {} } });
    expect(await nft).toMatchObject({ ok: true });

    const edit = c.request({ op: "createNode", path: out, node: { type: "rect" } });
    const fwdEdit = await e.next((m) => m.type === "request");
    expect(fwdEdit.operation).toMatchObject({ op: "createNode", path: out });
    e.send({ type: "response", id: fwdEdit.id, ok: true, result: { ids: ["x"] } });
    expect(await edit).toMatchObject({ ok: true, result: { ids: ["x"] } });
    expect(workspace.isOpen(out)).toBe(false);
    // The template stays the editor's.
    const onTpl = c.request({ op: "summary", path: tpl });
    const fwdTpl = await e.next((m) => m.type === "request");
    expect(fwdTpl.operation).toEqual({ op: "summary", path: tpl });
    e.send({ type: "response", id: fwdTpl.id, ok: true, result: {} });
    await onTpl;
  });

  it("closed(target) before the saveAs reply is not undone by the re-key", async () => {
    const { server, workspace } = await serve();
    const dir = await tmp();
    const [a, b] = ["a.vct", "b.vct"].map((n) => join(dir, n)) as [string, string];
    const c = await mcp(server);
    await c.request(createOp(b)); // so the workspace can answer for b afterwards
    await c.request({ op: "close", path: b });
    const e = await editor(server, a);

    const saveAs = c.request({ op: "save", path: a, saveAs: b });
    const fwd = await e.next((m) => m.type === "request");
    e.send({ type: "opened", path: b });
    expect(await e.next()).toEqual({ type: "registered", path: b });
    e.send({ type: "closed", path: b });
    e.send({ type: "response", id: fwd.id, ok: true, result: { path: b, bytes: 1 } });
    expect(await saveAs).toMatchObject({ ok: true });

    expect(await c.request({ op: "summary", path: b })).toMatchObject({ ok: true });
    expect(workspace.isOpen(b)).toBe(true);
    await e.none((m) => m.type === "request", 30);
  });

  it("N-1: a timed-out forward releases its target", async () => {
    const { server } = await serve({ editorTimeoutMs: 150 });
    const dir = await tmp();
    const [a, b] = ["a.vct", "b.vct"].map((n) => join(dir, n)) as [string, string];
    const c = await mcp(server);
    await editor(server, a);
    expect(await c.request({ op: "save", path: a, saveAs: b })).toMatchObject({
      ok: false,
      error: { code: "EDITOR_UNAVAILABLE" },
    });
    expect(await c.request(createOp(b))).toMatchObject({ ok: true });
  });

  it("N-2: a repeated opened + disconnect leaves no dead registration", async () => {
    const { server, workspace } = await serve({ editorTimeoutMs: 300 });
    const p = join(await tmp(), "a.vct");
    const c = await mcp(server);
    await c.request(createOp(p));
    slowDown(workspace, 150);
    const e = await rawEditor(server);
    e.send({ type: "opened", path: p });
    e.send({ type: "opened", path: p });
    await sleep(30);
    e.ws.terminate();
    await sleep(400);

    // The workspace answers at once (no forward to a dead socket, no timeout).
    expect(await c.request({ op: "summary", path: p })).toMatchObject({ ok: true });
    await c.request({ op: "close", path: p });
    const e2 = await rawEditor(server);
    e2.send({ type: "opened", path: p });
    expect(await e2.next()).toEqual({ type: "registered", path: p });
  });

  it("saveAs or newFromTemplate onto an editor's path is FILE_EXISTS", async () => {
    const { server } = await serve();
    const dir = await tmp();
    const p = join(dir, "a.vct");
    const q = join(dir, "b.vct");
    const c = await mcp(server);
    await c.request(createOp(p));
    await c.request(createOp(q));
    await editor(server, q);
    expect(await c.request({ op: "save", path: p, saveAs: q })).toMatchObject({
      ok: false,
      error: { code: "FILE_EXISTS" },
    });
    expect(await c.request({ op: "newFromTemplate", path: q, templatePath: p })).toMatchObject({
      ok: false,
      error: { code: "FILE_EXISTS" },
    });
    // A template the editor has open: the editor handles it.
    const e = await editor(server, p);
    const r = join(dir, "c.vct");
    const fromTpl = c.request({ op: "newFromTemplate", path: r, templatePath: p });
    const fwd = await e.next((m) => m.type === "request");
    expect(fwd.operation).toMatchObject({ op: "newFromTemplate", path: r, templatePath: p });
    e.send({ type: "response", id: fwd.id, ok: true, result: { ok: 1 } });
    expect(await fromTpl).toMatchObject({ ok: true });
  });
});

describe("close()", () => {
  it("terminates clients and closes the workspace", async () => {
    const workspace = new Workspace({ systemFonts: fonts, log: () => {} });
    const server = await startServer({ port: 0, workspace });
    const p = join(await tmp(), "a.vct");
    const c = await mcp(server);
    await c.request(createOp(p));
    await server.close();
    await c.closed;
    expect(workspace.openPaths()).toEqual([]);
  });
});

describe("cli", () => {
  it("parses serve arguments", () => {
    expect(parseArgs(["serve"], {})).toEqual({ port: DEFAULT_PORT });
    expect(parseArgs(["serve"], { VECTOR_PORT: "9000" })).toEqual({ port: 9000 });
    expect(parseArgs(["serve", "--port", "0", "--editor-dir", "/x/ed"], {})).toEqual({ port: 0, editorDir: "/x/ed" });
    expect(() => parseArgs(["serve", "--port", "abc"], {})).toThrow();
    expect(() => parseArgs(["other"], {})).toThrow();
  });

  it(
    "vector serve --port 0 starts, answers /health and exits 0 on SIGINT",
    async () => {
      // `pnpm vector` (the root script, `tsx packages/server/src/cli.ts`) rather than `pnpm exec tsx`:
      // `pnpm exec` dies from the SIGINT itself (exit null/SIGINT) instead of reporting the CLI's
      // exit code, while `pnpm run` relays it.
      const child = spawn("pnpm", ["vector", "serve", "--port", "0"], {
        cwd: repoRoot,
        stdio: ["ignore", "pipe", "pipe"],
        detached: true, // own process group, so cleanup can kill pnpm, tsx and node together
      });
      let done = false;
      const exited = new Promise<number | null>((r) =>
        child.on("exit", (code) => {
          done = true;
          r(code);
        }),
      );
      cleanups.push(() => {
        if (!done && child.pid !== undefined) {
          try {
            process.kill(-child.pid, "SIGKILL");
          } catch {
            // already gone
          }
        }
      });
      let out = "";
      const url = await new Promise<string>((res, rej) => {
        const t = setTimeout(() => rej(new Error(`no "Vector en" line within 15 s: ${out}`)), 15_000);
        child.stdout.on("data", (d) => {
          out += String(d);
          const m = /Vector en (http:\/\/127\.0\.0\.1:\d+)/.exec(out);
          if (m) {
            clearTimeout(t);
            res(m[1]!);
          }
        });
        child.on("exit", () => {
          clearTimeout(t);
          rej(new Error(`exited early: ${out}`));
        });
      });
      const r = await fetch(`${url}/health`);
      expect(await r.json()).toMatchObject({ ok: true, name: "vector" });
      child.kill("SIGINT");
      expect(await exited).toBe(0);
    },
    60_000,
  );

  it(
    "a startup failure (fc-list fails) prints a clean Spanish message and exits 1",
    async () => {
      const bin = await tmp();
      const fake = join(bin, "fc-list");
      await writeFile(fake, "#!/bin/sh\necho 'fontconfig roto' >&2\nexit 3\n", { mode: 0o755 });
      const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
      const child = spawn(process.execPath, ["--import", "tsx", cli, "serve", "--port", "0"], {
        cwd: repoRoot,
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}` },
      });
      cleanups.push(() => void child.kill("SIGKILL"));
      let err = "";
      child.stderr.on("data", (d) => (err += String(d)));
      const code = await new Promise<number | null>((r) => child.on("exit", (c) => r(c)));
      expect(code).toBe(1);
      expect(err).toMatch(/^no se pudo iniciar el servidor: /);
      expect(err).toContain("fuentes");
      expect(err).not.toMatch(/Unhandled|    at /);
      expect(err.trim().split("\n")).toHaveLength(1);
    },
    30_000,
  );
});
