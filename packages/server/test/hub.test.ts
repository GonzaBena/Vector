import { afterEach, describe, it, expect } from "vitest";
import { spawn } from "node:child_process";
import { request as httpRequest } from "node:http";
import { mkdtemp, mkdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRect } from "@vector/core";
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

async function serve(opts: { editorDir?: string } = {}) {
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

describe("subscriptions", () => {
  async function editorClient(server: Server): Promise<Client> {
    const c = new Client(server);
    await c.open();
    c.send({ type: "hello", role: "editor" });
    return c;
  }
  const isEvent = (m: Msg) => m.type === "event";

  it("delivers changed events (source mcp) to subscribers of the path only", async () => {
    const { server } = await serve();
    const dir = await tmp();
    const p = join(dir, "a.vct");
    const other = join(dir, "b.vct");
    const ed = await editorClient(server);
    const bystander = await editorClient(server);
    ed.send({ type: "subscribe", path: p });
    expect(await ed.next((m) => m.type === "subscribed")).toEqual({ type: "subscribed", path: await canonicalPath(p) });
    bystander.send({ type: "subscribe", path: other });
    await bystander.next((m) => m.type === "subscribed");
    const c = await mcp(server);
    expect(await c.request(createOp(p))).toMatchObject({ ok: true });
    expect(await c.request({ op: "createNode", path: p, node: { type: "rect" } })).toMatchObject({ ok: true });
    const created = await ed.next((m) => isEvent(m) && (m.event as Msg).op === "createNode");
    expect(created.event).toMatchObject({ type: "changed", path: await canonicalPath(p), source: "mcp" });
    await bystander.none(isEvent, 100);
  });

  it("an editor's request is executed with source editor and its own event says so", async () => {
    const { server } = await serve();
    const p = join(await tmp(), "a.vct");
    const c = await mcp(server);
    await c.request(createOp(p));
    const ed = await editorClient(server);
    ed.send({ type: "subscribe", path: p });
    await ed.next((m) => m.type === "subscribed");
    await c.request({ op: "createNode", path: p, node: { type: "rect" } });
    await ed.next(isEvent);
    const st = await ed.request({ op: "state", path: p });
    const layer = (st.result as { document: { layers: { id: string }[] } }).document.layers[0]!.id;
    const r = await ed.request({
      op: "commands",
      path: p,
      label: "rect",
      commands: [{ type: "createNode", parentId: layer, node: { ...createRect({}, "cmyk"), id: "r2" } }],
    });
    expect(r).toMatchObject({ type: "response", ok: true });
    const ev = await ed.next(isEvent);
    expect(ev.event).toMatchObject({ type: "changed", op: "commands", source: "editor" });
  });

  it("subscribing through a symlink answers the real path and events arrive", async () => {
    const { server } = await serve();
    const dir = await tmp();
    await mkdir(join(dir, "real"));
    await symlink(join(dir, "real"), join(dir, "link"));
    const real = join(dir, "real", "a.vct");
    const ed = await editorClient(server);
    ed.send({ type: "subscribe", path: join(dir, "link", "a.vct") });
    expect(await ed.next((m) => m.type === "subscribed")).toEqual({
      type: "subscribed",
      path: await canonicalPath(real),
    });
    const c = await mcp(server);
    await c.request(createOp(real));
    await c.request({ op: "createNode", path: real, node: { type: "rect" } });
    expect((await ed.next((m) => isEvent(m) && (m.event as Msg).op === "createNode")).event).toMatchObject({
      type: "changed",
    });
  });

  it("rejects an invalid subscribe path", async () => {
    const { server } = await serve();
    const ed = await editorClient(server);
    ed.send({ type: "subscribe", path: "relative.vct" });
    expect(await ed.next()).toMatchObject({ type: "error", path: "relative.vct", code: "INVALID_PATH" });
  });

  it("unsubscribe stops the events", async () => {
    const { server } = await serve();
    const p = join(await tmp(), "a.vct");
    const ed = await editorClient(server);
    ed.send({ type: "subscribe", path: p });
    await ed.next((m) => m.type === "subscribed");
    ed.send({ type: "unsubscribe", path: p });
    const c = await mcp(server);
    await c.request(createOp(p));
    await ed.none(isEvent, 150);
  });

  it("a saveAs by the mcp sends moved and the subscription follows to the new path", async () => {
    const { server } = await serve();
    const dir = await tmp();
    const p = join(dir, "a.vct");
    const q = join(dir, "b.vct");
    const c = await mcp(server);
    await c.request(createOp(p));
    const ed = await editorClient(server);
    ed.send({ type: "subscribe", path: p });
    await ed.next((m) => m.type === "subscribed");
    expect(await c.request({ op: "save", path: p, saveAs: q })).toMatchObject({ ok: true });
    const moved = await ed.next((m) => isEvent(m) && (m.event as Msg).type === "moved");
    expect(moved.event).toEqual({ type: "moved", from: await canonicalPath(p), to: await canonicalPath(q) });
    await c.request({ op: "createNode", path: q, node: { type: "rect" } });
    const after = await ed.next((m) => isEvent(m) && (m.event as Msg).op === "createNode");
    expect(after.event).toMatchObject({ type: "changed", path: await canonicalPath(q) });
  });

  it("an opened message is now INVALID_OPERATION", async () => {
    const { server } = await serve();
    const ed = await editorClient(server);
    ed.send({ type: "opened", path: "/tmp/x.vct" });
    expect(await ed.next()).toMatchObject({ type: "error", code: "INVALID_OPERATION" });
  });

  it("closing the editor's socket closes no workspace document", async () => {
    const { server, workspace } = await serve();
    const p = join(await tmp(), "a.vct");
    const c = await mcp(server);
    await c.request(createOp(p));
    const ed = await editorClient(server);
    ed.send({ type: "subscribe", path: p });
    await ed.next((m) => m.type === "subscribed");
    const before = workspace.openPaths();
    expect(before).toHaveLength(1);
    ed.ws.close();
    await ed.closed;
    await sleep(50);
    expect(workspace.openPaths()).toEqual(before);
    expect(await c.request({ op: "summary", path: p })).toMatchObject({ ok: true });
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
  it("parses serve arguments and validates cloud flags", () => {
    expect(parseArgs(["serve"], {})).toEqual({ port: DEFAULT_PORT, host: "127.0.0.1", allowedHosts: [] });
    expect(parseArgs(["serve"], { VECTOR_PORT: "9000" })).toEqual({ port: 9000, host: "127.0.0.1", allowedHosts: [] });
    expect(parseArgs(["serve", "--port", "0", "--editor-dir", "/x/ed"], {})).toEqual({
      port: 0,
      host: "127.0.0.1",
      allowedHosts: [],
      editorDir: "/x/ed",
    });
    expect(
      parseArgs(
        [
          "serve",
          "--host",
          "0.0.0.0",
          "--allowed-host",
          "pc-linux.ts.net",
          "--allowed-host",
          "100.64.0.1:7431",
          "--cloud-dir",
          "/tmp/vcloud",
          "--cloud-token",
          "secret",
        ],
        {},
      ),
    ).toEqual({
      port: DEFAULT_PORT,
      host: "0.0.0.0",
      allowedHosts: ["pc-linux.ts.net", "100.64.0.1:7431"],
      cloudDir: "/tmp/vcloud",
      cloudToken: "secret",
    });
    expect(() => parseArgs(["serve", "--host", "0.0.0.0"], {})).toThrow(/--cloud-dir/);
    expect(() => parseArgs(["serve", "--host", "0.0.0.0", "--cloud-dir", "/tmp/vcloud"], {})).toThrow(/--cloud-token/);
    expect(() =>
      parseArgs(["serve", "--cloud-dir", "/tmp/vcloud", "--cloud-token", "a", "--cloud-token-file", "/tmp/t"], {}),
    ).toThrow(/solo uno/);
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
