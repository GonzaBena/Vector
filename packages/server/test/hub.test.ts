import { afterEach, describe, it, expect } from "vitest";
import { spawn } from "node:child_process";
import { request as httpRequest } from "node:http";
import { mkdtemp, mkdir, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { SystemFonts } from "../src/fonts/system";
import { Workspace } from "../src/workspace";
import { startServer } from "../src/hub";
import { DEFAULT_PORT, parseArgs } from "../src/cli";

const fontFx = (n: string) => fileURLToPath(new URL(`../../core/test/fixtures/fonts/${n}`, import.meta.url));
const fonts = new SystemFonts([
  { family: "Noto Sans", weight: 400, style: "normal", path: fontFx("NotoSans-Regular.ttf") },
]);
const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));

const tmp = () => mkdtemp(join(tmpdir(), "vector-hub-"));
const createOp = (path: string) =>
  ({ op: "create", path, name: "Caja", width: 300, height: 200, colorMode: "cmyk" }) as const;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Msg = Record<string, unknown> & { type?: string; id?: string };
type Server = Awaited<ReturnType<typeof startServer>>;

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

async function serve(opts: { editorDir?: string; editorTimeoutMs?: number } = {}) {
  const workspace = new Workspace({ systemFonts: fonts, log: () => {} });
  const server = await startServer({ port: 0, workspace, ...opts });
  cleanups.push(() => server.close());
  return { server, workspace };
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

function rawGet(port: number, path: string): Promise<{ status: number; body: string; type: string | undefined }> {
  return new Promise((res, rej) => {
    const req = httpRequest({ host: "127.0.0.1", port, path, method: "GET" }, (r) => {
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

  it("times out a silent editor, unregisters its paths and drops the late reply", async () => {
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

    e.send({ type: "response", id: fwd.id, ok: true, result: { late: true } });
    await c.none((m) => m.type === "response", 100);

    // Both paths went back to the workspace, which answers (reopening the file from disk).
    expect(await c.request({ op: "summary", path: q })).toMatchObject({ ok: true });
    expect(workspace.isOpen(q)).toBe(true);
    await e.none((m) => m.type === "request", 50);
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
      });
      const exited = new Promise<number | null>((r) => child.on("exit", (code) => r(code)));
      let out = "";
      const url = await new Promise<string>((res, rej) => {
        child.stdout.on("data", (d) => {
          out += String(d);
          const m = /Vector en (http:\/\/127\.0\.0\.1:\d+)/.exec(out);
          if (m) res(m[1]!);
        });
        child.on("exit", () => rej(new Error(`exited early: ${out}`)));
      });
      const r = await fetch(`${url}/health`);
      expect(await r.json()).toMatchObject({ ok: true, name: "vector" });
      child.kill("SIGINT");
      expect(await exited).toBe(0);
    },
    60_000,
  );
});
