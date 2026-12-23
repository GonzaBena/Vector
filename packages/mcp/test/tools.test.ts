import { describe, it, expect, afterEach, vi } from "vitest";
import { createServer } from "node:net";
import { readFile, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Workspace, startServer } from "@vector/server";
import { AutoBackend, LocalBackend, HubBackend, connectBackend, requestTimeoutMs, type Backend } from "../src/backend";
import { call, cleanups, connect, fonts, freePort, json, runCleanups, tmp } from "./helpers";

afterEach(runCleanups);

const TOOLS = [
  "create_document", "open_document", "save_document", "new_from_template", "close_document",
  "get_active_document", "get_selection", "set_selection",
  "get_document_summary", "get_node",
  "create_node", "update_node", "delete_node", "prune_assets", "group_nodes", "reorder_node", "resize_page", "set_bleed", "list_artboards", "create_artboard", "update_artboard", "delete_artboard",
  "list_variables", "add_variable", "set_variable", "bind_variable",
  "undo", "redo", "render_preview", "export", "import_image", "import_pdf", "trace_image", "expand_outline",
  "list_global_templates", "list_cloud_projects", "open_cloud_project", "new_from_global_template", "save_global_template",
];

async function setup() {
  const dir = await tmp();
  const path = join(dir, "a.vct");
  const backend = new LocalBackend(new Workspace({ systemFonts: fonts() }));
  const client = await connect(backend);
  const created = await call(client, "create_document", { path, name: "Caja", width: 100, height: 80, colorMode: "rgb" });
  expect(created.isError).toBe(false);
  return { dir, path, client, backend };
}

const rect = { type: "rect", width: 20, height: 20, transform: { x: 10, y: 10 } };

describe("tools (local backend)", () => {
  it("lists the 39 tools with Spanish descriptions mentioning mm", async () => {
    const client = await connect(new LocalBackend(new Workspace({ systemFonts: fonts() })));
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([...TOOLS].sort());
    expect(tools).toHaveLength(39);
    const create = tools.find((t) => t.name === "create_node")!;
    expect(create.description).toMatch(/mm/);
    expect(create.description).toMatch(/absolut/);
  });

  it("close_document and import_pdf describe what really happens", async () => {
    const client = await connect(new LocalBackend(new Workspace({ systemFonts: fonts() })));
    const { tools } = await client.listTools();
    const desc = (n: string) => tools.find((t) => t.name === n)!.description!;
    expect(desc("close_document")).toContain("NO se pierden");
    expect(desc("close_document")).toMatch(/autosave/);
    expect(desc("close_document")).toContain("RECOVERY_AVAILABLE");
    expect(desc("import_pdf")).toMatch(/una referencia bloqueada/i);
    expect(desc("import_pdf")).toMatch(/50 ?%/);
    expect(desc("import_pdf")).toContain("includeReferences");
    expect(desc("import_pdf")).not.toMatch(/como nodos/);
  });

  it("create_node then get_document_summary lists the rect; edit tools return ids and summary", async () => {
    const { path, client } = await setup();
    const r = await call(client, "create_node", { path, node: rect });
    expect(r.isError).toBe(false);
    expect(r.text).not.toContain("\n");
    const out = json(r);
    expect(out.ids).toHaveLength(1);
    expect(out.summary).toBeDefined();
    const s = json(await call(client, "get_document_summary", { path }));
    expect(JSON.stringify(s.summary)).toContain(out.ids[0]);
  });

  it("get_node returns the node", async () => {
    const { path, client } = await setup();
    const id = json(await call(client, "create_node", { path, node: rect })).ids[0];
    const r = json(await call(client, "get_node", { path, id }));
    expect(r.node.id).toBe(id);
    expect(r.node.type).toBe("rect");
  });

  it("create_node with a rect of negative width is isError INVALID_COMMAND", async () => {
    const { path, client } = await setup();
    const r = await call(client, "create_node", { path, node: { type: "rect", width: -5, height: 3 } });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/^INVALID_COMMAND: /);
  });

  it("export and import_image with a relative path give INVALID_PATH", async () => {
    const { dir, path, client } = await setup();
    const e = await call(client, "export", { path, format: "pdf", outPath: "rel/out.pdf" });
    expect(e.text).toMatch(/^INVALID_PATH: /);
    const i = await call(client, "import_image", { path, imagePath: "rel/x.png" });
    expect(i.text).toMatch(/^INVALID_PATH: /);
    void dir;
  });

  it("enum and required-number errors come from parseOperation as INVALID_OPERATION", async () => {
    const { dir, path, client } = await setup();
    const r = await call(client, "export", { path, format: "jpg", outPath: join(dir, "o.jpg") });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/^INVALID_OPERATION:/);
    const c = await call(client, "create_document", { path: join(dir, "b.vct"), name: "B", colorMode: "rgb" });
    expect(c.text).toMatch(/^INVALID_OPERATION:/);
  });

  it("a relative path surfaces INVALID_PATH", async () => {
    const { client } = await setup();
    const r = await call(client, "get_document_summary", { path: "rel/a.vct" });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/^INVALID_PATH: /);
  });

  it("render_preview returns an image plus a text with dpi and pixel size", async () => {
    const { path, client } = await setup();
    await call(client, "create_node", { path, node: rect });
    const r = await call(client, "render_preview", { path, dpi: 72 });
    expect(r.isError).toBe(false);
    const img = r.content.find((c) => c.type === "image")!;
    expect(img.mimeType).toBe("image/png");
    const bytes = Buffer.from(img.data!, "base64");
    expect([...bytes.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(r.text).toMatch(/72/);
    expect(r.text).toMatch(/\d+\s*[x×]\s*\d+/);
  });

  it("undo removes the rect", async () => {
    const { path, client } = await setup();
    const id = json(await call(client, "create_node", { path, node: rect })).ids[0];
    const u = json(await call(client, "undo", { path }));
    expect(JSON.stringify(u.summary)).not.toContain(id);
    const again = await call(client, "undo", { path });
    expect(again.isError).toBe(true);
    expect(again.text).toMatch(/^NOTHING_TO_UNDO/);
    const re = json(await call(client, "redo", { path }));
    expect(JSON.stringify(re.summary)).toContain(id);
  });

  it("export onto the .vct or with the wrong extension gives INVALID_PATH", async () => {
    const { dir, path, client } = await setup();
    const before = await readFile(path);
    const own = await call(client, "export", { path, format: "pdf", outPath: path });
    expect(own.isError).toBe(true);
    expect(own.text).toMatch(/^INVALID_PATH: /);
    expect(Buffer.compare(await readFile(path), before)).toBe(0);
    const ext = await call(client, "export", { path, format: "svg", outPath: join(dir, "o.png") });
    expect(ext.text).toMatch(/^INVALID_PATH: .*\.svg/);
    const { tools } = await client.listTools();
    expect(tools.find((t) => t.name === "export")!.description).toMatch(/extensión/);
  });

  it("save_document: FILE_CHANGED with the Spanish hint, then force:true saves; saveAs needs overwrite", async () => {
    const { dir, path, client } = await setup();
    await call(client, "create_node", { path, node: rect });
    await writeFile(path, "otro proceso");
    const r = await call(client, "save_document", { path });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/^FILE_CHANGED: /);
    expect(r.text).toContain("force:true");
    expect(await readFile(path, "utf8")).toBe("otro proceso");
    expect((await call(client, "save_document", { path, force: true })).isError).toBe(false);
    const other = join(dir, "b.vct");
    await writeFile(other, "ajeno");
    const fe = await call(client, "save_document", { path, saveAs: other });
    expect(fe.text).toMatch(/^FILE_EXISTS/);
    expect(await readFile(other, "utf8")).toBe("ajeno");
    expect((await call(client, "save_document", { path, saveAs: other, overwrite: true })).isError).toBe(false);
  });

  it("an autosave that cannot be written shows up as a warning in the tool's text", async () => {
    const dir = await tmp();
    const path = join(dir, "w.vct");
    const nodeFs = await import("node:fs/promises");
    const fs = {
      ...nodeFs,
      writeFile: async (p: string, d: Uint8Array) => {
        if (p.includes(".autosave")) throw new Error("disco lleno");
        return nodeFs.writeFile(p, d);
      },
    };
    const client = await connect(new LocalBackend(new Workspace({ systemFonts: fonts(), fs, autosaveDelayMs: 0, log: () => undefined })));
    await call(client, "create_document", { path, name: "W", width: 10, height: 10, colorMode: "rgb" });
    // Written a moment after the edit: the failure is told by the next one.
    let r = await call(client, "create_node", { path, node: rect });
    await vi.waitFor(async () => {
      r = await call(client, "create_node", { path, node: rect });
      expect(json(r).warning).toBeDefined();
    }, 4000);
    expect(r.isError).toBe(false);
    expect(json(r).warning).toBe(`No se pudo escribir el autosave: ${path}.autosave: disco lleno`);
  });

  it("export pdf writes the file", async () => {
    const { dir, path, client } = await setup();
    const outPath = join(dir, "out.pdf");
    const r = await call(client, "export", { path, format: "pdf", outPath });
    expect(r.isError).toBe(false);
    expect((await stat(outPath)).size).toBeGreaterThan(0);
  });

  it("list_variables returns only the variables section", async () => {
    const { path, client } = await setup();
    const add = await call(client, "add_variable", {
      path,
      variable: { name: "titulo", type: "text", value: "Hola" },
    });
    expect(add.isError).toBe(false);
    const r = json(await call(client, "list_variables", { path }));
    expect(r.variables.map((v: { name: string }) => v.name)).toEqual(["titulo"]);
    expect(r.summary).toBeUndefined();
    expect(r.nodes).toBeUndefined();
  });

  it("RECOVERY_AVAILABLE carries the Spanish hint", async () => {
    const dir = await tmp();
    const path = join(dir, "r.vct");
    const w1 = new Workspace({ systemFonts: fonts(), autosaveDelayMs: 0 });
    cleanups.push(() => w1.closeAll());
    const written = new Promise<void>((r) => void w1.onEvent((e) => e.type === "autosaved" && r()));
    await w1.handle({ op: "create", path, name: "R", width: 50, height: 50, colorMode: "rgb" });
    await w1.handle({ op: "createNode", path, node: rect });
    await written;
    const old = new Date(Date.now() - 60_000);
    await utimes(path, old, old);
    // w1 is abandoned (crash): a fresh backend over the same dir sees the autosave.
    const client = await connect(new LocalBackend(new Workspace({ systemFonts: fonts() })));
    const r = await call(client, "open_document", { path });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/^RECOVERY_AVAILABLE:/);
    expect(r.text).toContain("recover:true");
    const ok = await call(client, "open_document", { path, recover: true });
    expect(ok.isError).toBe(false);
    expect(json(ok).recoveredAvailable).toBe(true);
  });
});

describe("backends", () => {
  it("connectBackend without a server is local, loading fonts once", async () => {
    let loads = 0;
    const loadFonts = async () => (loads++, fonts());
    const b = await connectBackend({ port: await freePort(), loadFonts });
    cleanups.push(() => b.close());
    expect(b.kind).toBe("local");
    expect(loads).toBe(1);
  });

  it("connectBackend with a hub uses it (no font loading) and a tool works through it", async () => {
    const dir = await tmp();
    const workspace = new Workspace({ systemFonts: fonts() });
    const hub = await startServer({ port: 0, workspace });
    cleanups.push(() => hub.close());
    const saved = process.env.VECTOR_PORT;
    process.env.VECTOR_PORT = String(hub.port);
    cleanups.push(async () => {
      if (saved === undefined) delete process.env.VECTOR_PORT;
      else process.env.VECTOR_PORT = saved;
    });
    const loadFonts = async () => {
      throw new Error("must not load fonts in hub mode");
    };
    const backend = await connectBackend({ loadFonts });
    expect(backend.kind).toBe("hub");
    const client = await connect(backend);
    const path = join(dir, "h.vct");
    const c = await call(client, "create_document", { path, name: "H", width: 40, height: 40, colorMode: "rgb" });
    expect(c.isError).toBe(false);
    expect(workspace.isOpen(path)).toBe(true);
    const err = await call(client, "get_document_summary", { path: join(dir, "nope.vct") });
    expect(err.isError).toBe(true);
    expect(err.text).toMatch(/^FILE_NOT_FOUND/);
  });

  it("HubBackend maps a closed hub to HUB_UNAVAILABLE and does not fall back", async () => {
    const workspace = new Workspace({ systemFonts: fonts() });
    const hub = await startServer({ port: 0, workspace });
    const backend = new HubBackend(`ws://127.0.0.1:${hub.port}/hub`);
    cleanups.push(() => backend.close());
    const path = join(await tmp(), "x.vct");
    await backend.send({ op: "create", path, name: "X", width: 10, height: 10, colorMode: "rgb" });
    await hub.close();
    await expect(backend.send({ op: "summary", path })).rejects.toMatchObject({ code: "HUB_UNAVAILABLE" });
  });

  it("HubBackend times out with HUB_UNAVAILABLE; slow operations get the long timeout", async () => {
    const { WebSocketServer } = await import("ws");
    const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    await new Promise((r) => wss.once("listening", r));
    cleanups.push(() => new Promise<void>((r) => wss.close(() => r())));
    const port = (wss.address() as { port: number }).port;
    const backend = new HubBackend(`ws://127.0.0.1:${port}/hub`, { timeoutMs: 100, longTimeoutMs: 300 });
    cleanups.push(() => backend.close());
    const p = join(await tmp(), "t.vct");
    await expect(backend.send({ op: "summary", path: p })).rejects.toMatchObject({
      code: "HUB_UNAVAILABLE",
      detail: "el hub no respondió en 100 ms",
    });
    const started = Date.now();
    await expect(backend.send({ op: "save", path: p })).rejects.toMatchObject({
      code: "HUB_UNAVAILABLE",
      detail: "el hub no respondió en 300 ms",
    });
    expect(Date.now() - started).toBeGreaterThanOrEqual(280);
  });

  it("request timeouts: 15 s by default, 120 s for export, renderPreview, importPdf, importImage and save", () => {
    const p = "/t.vct";
    expect(requestTimeoutMs({ op: "summary", path: p })).toBe(15_000);
    expect(requestTimeoutMs({ op: "createNode", path: p, node: { type: "rect" } })).toBe(15_000);
    for (const op of [
      { op: "export", path: p, format: "pdf", outPath: "/o.pdf" },
      { op: "renderPreview", path: p },
      { op: "importPdf", path: p, pdfPath: "/a.pdf" },
      { op: "importImage", path: p, imagePath: "/a.png" },
      { op: "save", path: p },
    ] as const) {
      expect(requestTimeoutMs(op), op.op).toBe(120_000);
    }
  });
});

describe("hub robustness", () => {
  /** A fake hub that counts connections and answers every request. */
  async function fakeHub() {
    const { WebSocketServer } = await import("ws");
    const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    await new Promise((r) => wss.once("listening", r));
    let connections = 0;
    wss.on("connection", (ws) => {
      connections++;
      ws.on("message", (d) => {
        const m = JSON.parse(d.toString());
        if (m.type === "request") ws.send(JSON.stringify({ type: "response", id: m.id, ok: true, result: { path: "/x.vct" } }));
      });
    });
    cleanups.push(() => new Promise<void>((r) => (wss.clients.forEach((c) => c.terminate()), wss.close(() => r()))));
    return { port: (wss.address() as { port: number }).port, count: () => connections };
  }

  it("5 parallel sends on a fresh HubBackend share one connection", async () => {
    const hub = await fakeHub();
    const backend = new HubBackend(`ws://127.0.0.1:${hub.port}/hub`);
    cleanups.push(() => backend.close());
    await Promise.all([1, 2, 3, 4, 5].map(() => backend.send({ op: "close", path: "/x.vct" })));
    expect(hub.count()).toBe(1);
  });

  it("send after close rejects with HUB_UNAVAILABLE and does not reconnect", async () => {
    const hub = await fakeHub();
    const backend = new HubBackend(`ws://127.0.0.1:${hub.port}/hub`);
    await backend.send({ op: "close", path: "/x.vct" });
    await backend.close();
    await expect(backend.send({ op: "close", path: "/x.vct" })).rejects.toMatchObject({
      code: "HUB_UNAVAILABLE",
      detail: "el backend está cerrado",
    });
    expect(hub.count()).toBe(1);
  });

  it("a refused connection is HUB_UNAVAILABLE; other codes come from the hub itself", async () => {
    const refused = new HubBackend(`ws://127.0.0.1:${await freePort()}/hub`);
    cleanups.push(() => refused.close());
    await expect(refused.send({ op: "summary", path: "/x.vct" })).rejects.toMatchObject({ code: "HUB_UNAVAILABLE" });

    const { WebSocketServer } = await import("ws");
    const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    await new Promise((r) => wss.once("listening", r));
    wss.on("connection", (ws) =>
      ws.on("message", (d) => {
        const m = JSON.parse(d.toString());
        if (m.type === "request") {
          ws.send(JSON.stringify({ type: "response", id: m.id, ok: false, error: { code: "BUSY", detail: "busy" } }));
        }
      }),
    );
    cleanups.push(() => new Promise<void>((r) => (wss.clients.forEach((c) => c.terminate()), wss.close(() => r()))));
    const backend = new HubBackend(`ws://127.0.0.1:${(wss.address() as { port: number }).port}/hub`);
    cleanups.push(() => backend.close());
    await expect(backend.send({ op: "summary", path: "/x.vct" })).rejects.toMatchObject({ code: "BUSY" });
  });

  it("a hub restart on the same port is recovered by a reconnect", async () => {
    const mk = () => new Workspace({ systemFonts: fonts() });
    const hub1 = await startServer({ port: 0, workspace: mk() });
    const backend = new HubBackend(`ws://127.0.0.1:${hub1.port}/hub`);
    cleanups.push(() => backend.close());
    const path = join(await tmp(), "r.vct");
    const op = { op: "create", path, name: "R", width: 10, height: 10, colorMode: "rgb" } as const;
    await backend.send(op);
    await hub1.close();
    const hub2 = await startServer({ port: hub1.port, workspace: mk() });
    cleanups.push(() => hub2.close());
    await new Promise((r) => setTimeout(r, 50));
    await backend.send({ op: "open", path, recover: false });
  });

  it("connectBackend rejects when the port accepts connections but never answers", async () => {
    const sockets: Array<{ destroy(): void }> = [];
    const srv = createServer((s) => sockets.push(s));
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    cleanups.push(() => new Promise<void>((r) => (sockets.forEach((s) => s.destroy()), srv.close(() => r()))));
    const port = (srv.address() as { port: number }).port;
    await expect(
      connectBackend({ port, probeTimeoutMs: 100, retryDelayMs: 10, loadFonts: async () => fonts() }),
    ).rejects.toThrow(/no es Vector/);
  });

  it("a local backend moves to the hub once one appears", async () => {
    const probe = await startServer({ port: 0, workspace: new Workspace({ systemFonts: fonts() }) });
    const port = probe.port;
    await probe.close();
    const backend = await connectBackend({ port, loadFonts: async () => fonts() });
    expect(backend.kind).toBe("local");
    const client = await connect(backend); // connect() registers client/backend cleanup
    const dir = await tmp();
    expect((await call(client, "create_document", { path: join(dir, "l.vct"), name: "L", width: 10, height: 10, colorMode: "rgb" })).isError).toBe(false);
    const hubWorkspace = new Workspace({ systemFonts: fonts() });
    const hub = await startServer({ port, workspace: hubWorkspace });
    cleanups.push(() => hub.close());
    const p = join(dir, "h.vct");
    const r = await call(client, "create_document", { path: p, name: "H", width: 10, height: 10, colorMode: "rgb" });
    expect(r.isError).toBe(false);
    expect(hubWorkspace.isOpen(p)).toBe(true);
    expect(backend.kind).toBe("hub");
  });
});

describe("AutoBackend switch", () => {
  it("a slow local op overlapping the switch is not orphaned in the local workspace", async () => {
    const port = await freePort();
    const local = new Workspace({ systemFonts: fonts() });
    const orig = local.handle.bind(local);
    (local as { handle: unknown }).handle = async (op: { op: string }) => {
      if (op.op === "create") await new Promise((r) => setTimeout(r, 300));
      return orig(op);
    };
    const auto = new AutoBackend(new LocalBackend(local), port, () => undefined);
    cleanups.push(() => auto.close());
    const dir = await tmp();
    const p1 = join(dir, "a.vct");
    const p2 = join(dir, "b.vct");
    const mk = (path: string) => ({ op: "create", path, name: "N", width: 10, height: 10, colorMode: "rgb" }) as const;
    const a = auto.send(mk(p1)); // passes its "refused" probe, then runs slowly
    await new Promise((r) => setTimeout(r, 50));
    const hubWorkspace = new Workspace({ systemFonts: fonts() });
    const hub = await startServer({ port, workspace: hubWorkspace });
    cleanups.push(() => hub.close());
    await auto.send(mk(p2)); // its probe finds the hub and switches
    await expect(a).resolves.toBeDefined(); // the slow op completed (locally)
    expect(auto.kind).toBe("hub");
    expect(local.openPaths()).toEqual([]);
    expect(hubWorkspace.isOpen(p2)).toBe(true);
    await auto.send({ op: "open", path: p1 });
    expect(hubWorkspace.isOpen(p1)).toBe(true);
    expect(local.isOpen(p1)).toBe(false);
  });

  it("an ambiguous port mid-session gives HUB_UNKNOWN and fails fast for 5 s", async () => {
    const port = await freePort();
    const sockets: Array<{ destroy(): void }> = [];
    let connections = 0;
    const srv = createServer((s) => (connections++, sockets.push(s)));
    await new Promise<void>((r) => srv.listen(port, "127.0.0.1", r));
    cleanups.push(() => new Promise<void>((r) => (sockets.forEach((s) => s.destroy()), srv.close(() => r()))));
    const auto = new AutoBackend(new LocalBackend(new Workspace({ systemFonts: fonts() })), port, () => undefined, {
      probeTimeoutMs: 100,
      retryDelayMs: 10,
    });
    cleanups.push(() => auto.close());
    const op = { op: "summary", path: "/tmp/x.vct" } as const;
    await expect(auto.send(op)).rejects.toMatchObject({ code: "HUB_UNKNOWN" });
    const seen = connections;
    await expect(auto.send(op)).rejects.toMatchObject({ code: "HUB_UNKNOWN" });
    expect(connections).toBe(seen);
  });

  it("send after close rejects", async () => {
    const auto = new AutoBackend(new LocalBackend(new Workspace({ systemFonts: fonts() })), await freePort(), () => undefined);
    await auto.close();
    await expect(auto.send({ op: "summary", path: "/tmp/x.vct" })).rejects.toMatchObject({ code: "HUB_UNAVAILABLE" });
  });

  it("falls back to local when the hub stops (ECONNREFUSED) and uses hub discovery when VECTOR_PORT is unset", async () => {
    const dir = await tmp();
    const hubFile = join(dir, "hub.json");
    const hubWs = new Workspace({ systemFonts: fonts() });
    const hub = await startServer({ port: 0, workspace: hubWs });
    const { writeHubDiscovery, removeHubDiscovery } = await import("@vector/server");
    await writeHubDiscovery(hub.port, { file: hubFile });
    const savedPort = process.env.VECTOR_PORT;
    const savedHub = process.env.VECTOR_HUB_FILE;
    delete process.env.VECTOR_PORT;
    process.env.VECTOR_HUB_FILE = hubFile;
    cleanups.push(async () => {
      if (savedPort === undefined) delete process.env.VECTOR_PORT;
      else process.env.VECTOR_PORT = savedPort;
      if (savedHub === undefined) delete process.env.VECTOR_HUB_FILE;
      else process.env.VECTOR_HUB_FILE = savedHub;
      await removeHubDiscovery({ file: hubFile }).catch(() => undefined);
    });

    let fontLoads = 0;
    const backend = await connectBackend({ loadFonts: async () => (fontLoads++, fonts()), log: () => undefined });
    cleanups.push(() => backend.close());
    expect(backend.kind).toBe("hub");
    expect(fontLoads).toBe(0);

    const p = join(dir, "doc.vct");
    await backend.send({ op: "create", path: p, name: "Doc", width: 50, height: 50, colorMode: "rgb" });
    expect(hubWs.isOpen(p)).toBe(true);

    // Stop the hub: the next call detects ECONNREFUSED, loads fonts lazily, and falls back to local.
    await hub.close();
    const sum = await backend.send({ op: "summary", path: p });
    expect(backend.kind).toBe("local");
    expect(fontLoads).toBe(1);
    expect((sum as { summary: { name: string } }).summary.name).toBe("Doc");
  });
});

describe("plan 3c MCP tools", () => {
  it("import_image accepts maxWidth and caps default width", async () => {
    const { path, client } = await setup();
    const imgPath = fileURLToPath(new URL("../../core/test/fixtures/images/red-4x2.png", import.meta.url));
    // 4x2 px at 300 dpi is ~0.338 mm; passing maxWidth: 0.2 caps it to 0.2 mm.
    const r = await call(client, "import_image", { path, imagePath: imgPath, maxWidth: 0.2 });
    expect(r.isError).toBe(false);
    const id = json(r).ids[0] as string;
    const node = json(await call(client, "get_node", { path, id })).node;
    expect(node.width).toBeCloseTo(0.2, 4);
  });

  it("resize_page updates page dimensions with anchor support and undoes cleanly", async () => {
    const { path, client } = await setup();
    const created = json(await call(client, "create_node", { path, node: rect }));
    const id = created.ids[0] as string;

    const resized = await call(client, "resize_page", { path, width: 200, height: 120, anchor: "center" });
    expect(resized.isError).toBe(false);
    expect(json(resized).summary.page).toEqual({ width: 200, height: 120 });
    // Original page was 100x80; center anchor shifts objects by (+50, +20).
    expect(json(await call(client, "get_node", { path, id })).node.transform).toMatchObject({ x: 60, y: 30 });

    const undone = await call(client, "undo", { path });
    expect(undone.isError).toBe(false);
    expect(json(undone).summary.page).toEqual({ width: 100, height: 80 });
    expect(json(await call(client, "get_node", { path, id })).node.transform).toMatchObject({ x: 10, y: 10 });

    const bad = await call(client, "resize_page", { path, width: -10, height: 50 });
    expect(bad.isError).toBe(true);
    expect(bad.text).toMatch(/INVALID_OPERATION/);
  });
});

describe("bleed", () => {
  it("set_bleed sets, undoes and clears the bleed; create_document takes one; export accepts includeBleed", async () => {
    const { path, client, dir } = await setup();
    const bleed = { top: 3, right: 3, bottom: 3, left: 3 };
    const set = await call(client, "set_bleed", { path, bleed });
    expect(set.isError).toBe(false);
    expect(json(set).summary.bleed).toEqual(bleed);
    expect(json(await call(client, "undo", { path })).summary.bleed).toBeUndefined();
    expect(json(await call(client, "set_bleed", { path, bleed })).summary.bleed).toEqual(bleed);
    expect(json(await call(client, "set_bleed", { path, bleed: null })).summary.bleed).toBeUndefined();
    const bad = await call(client, "set_bleed", { path, bleed: { ...bleed, top: -1 } });
    expect(bad.isError).toBe(true);

    const p2 = join(dir, "b.vct");
    const created = await call(client, "create_document", { path: p2, name: "b", width: 50, height: 40, colorMode: "cmyk", bleed });
    expect(created.isError).toBe(false);
    expect(json(await call(client, "get_document_summary", { path: p2 })).summary.bleed).toEqual(bleed);

    const out = join(dir, "b.svg");
    const exp = await call(client, "export", { path: p2, format: "svg", outPath: out, includeBleed: true });
    expect(exp.isError).toBe(false);
    expect(await readFile(out, "utf8")).toContain('width="56mm" height="46mm" viewBox="-3 -3 56 46"');
  });
});

describe("artboards", () => {
  it("lists, creates, updates (move carries the artwork) and deletes artboards; export validates ids", async () => {
    const { path, client, dir } = await setup();
    const list = async () => json(await call(client, "list_artboards", { path })).artboards as { id: string; name: string; x: number; y: number; width: number; height: number }[];
    const first = (await list())[0]!;
    expect(first).toMatchObject({ x: 0, y: 0 });

    const created = await call(client, "create_artboard", { path, name: "Lomo", width: 40, height: 30 });
    expect(created.isError).toBe(false);
    const id = json(created).ids[0] as string;
    const lomo = (await list()).find((a) => a.id === id)!;
    expect(lomo).toMatchObject({ name: "Lomo", width: 40, height: 30, y: 0 });
    expect(lomo.x).toBeGreaterThan(first.width);

    const rect = await call(client, "create_node", {
      path,
      node: { type: "rect", width: 5, height: 5, transform: { x: lomo.x + 2, y: 2, rotation: 0, scaleX: 1, scaleY: 1 } },
    });
    const rectId = json(rect).ids[0] as string;
    const moved = await call(client, "update_artboard", { path, id, x: lomo.x + 100, y: 10 });
    expect(moved.isError).toBe(false);
    expect((await list()).find((a) => a.id === id)).toMatchObject({ x: lomo.x + 100, y: 10 });
    const node = json(await call(client, "get_node", { path, id: rectId })).node;
    expect(node.transform).toMatchObject({ x: lomo.x + 102, y: 12 });

    const renamed = await call(client, "update_artboard", { path, id, name: "Tapa", width: 50 });
    expect(renamed.isError).toBe(false);
    expect((await list()).find((a) => a.id === id)).toMatchObject({ name: "Tapa", width: 50, height: 30 });

    const pinned = await call(client, "update_artboard", { path, id: first.id, x: 5 });
    expect(pinned.isError).toBe(true);
    expect((await call(client, "update_artboard", { path, id: "nope", name: "x" })).text).toMatch(/ARTBOARD_NOT_FOUND/);

    const bad = await call(client, "export", { path, format: "svg", outPath: join(dir, "a.svg"), artboards: ["nope"] });
    expect(bad.isError).toBe(true);
    expect(bad.text).toMatch(/ARTBOARD_NOT_FOUND/);
    const svg = join(dir, "t.svg");
    expect((await call(client, "export", { path, format: "svg", outPath: svg, artboards: [id] })).isError).toBe(false);
    expect(await readFile(svg, "utf8")).toContain(`viewBox="${lomo.x + 100} 10 50 30"`);

    expect((await call(client, "delete_artboard", { path, id })).isError).toBe(false);
    expect(await list()).toHaveLength(1);
    expect((await call(client, "delete_artboard", { path, id: first.id })).isError).toBe(true);
  });
});

describe("hint mapping", () => {
  it("adds hints for BUSY, FILE_LOCKED and HUB_UNAVAILABLE and passes hub codes through", async () => {
    const mk = (code: "BUSY" | "HUB_UNAVAILABLE" | "FILE_EXISTS" | "FILE_LOCKED"): Backend => ({
      kind: "local",
      send: async () => {
        const { VectorError } = await import("@vector/server");
        throw new VectorError(code, "detalle");
      },
      close: async () => {},
    });
    const path = "/tmp/x.vct";
    const busy = await call(await connect(mk("BUSY")), "get_document_summary", { path });
    expect(busy.text).toMatch(/^BUSY: detalle/);
    expect(busy.text).toMatch(/reintent/);
    const locked = await call(await connect(mk("FILE_LOCKED")), "get_document_summary", { path });
    expect(locked.text).toMatch(/^FILE_LOCKED: detalle/);
    expect(locked.text).toMatch(/otro proceso|vector serve/);
    const hub = await call(await connect(mk("HUB_UNAVAILABLE")), "get_document_summary", { path });
    expect(hub.text).toMatch(/^HUB_UNAVAILABLE: detalle/);
    expect(hub.text).toContain("pnpm vector serve");
    expect(hub.text).toContain("/mcp");
    const fe = await call(await connect(mk("FILE_EXISTS")), "get_document_summary", { path });
    expect(fe.isError).toBe(true);
    expect(fe.text).toBe("FILE_EXISTS: detalle");
  });
});

describe("editor context & selection tools (hub backend)", () => {
  it("get_active_document, get_selection and set_selection sync live with a connected editor", async () => {
    const { WebSocket } = await import("ws");
    const { realpath } = await import("node:fs/promises");
    const dir = await realpath(await tmp());
    const docPath = join(dir, "live.vct");
    const workspace = new Workspace({ systemFonts: fonts() });
    const srv = await startServer({ port: 0, workspace });
    cleanups.push(() => srv.close());

    const editorWs = new WebSocket(`ws://127.0.0.1:${srv.port}/hub`);
    await new Promise<void>((resolve, reject) => {
      editorWs.once("open", () => resolve());
      editorWs.once("error", reject);
    });
    cleanups.push(async () => {
      editorWs.close();
    });
    const receivedEvents: Array<Record<string, unknown>> = [];
    editorWs.on("message", (raw) => {
      const m = JSON.parse(String(raw)) as { type?: string; event?: Record<string, unknown> };
      if (m.type === "event" && m.event) receivedEvents.push(m.event);
    });
    editorWs.send(JSON.stringify({ type: "hello", role: "editor" }));
    editorWs.send(JSON.stringify({ type: "subscribe", path: docPath }));

    const backend = new HubBackend(`ws://127.0.0.1:${srv.port}/hub`);
    cleanups.push(() => backend.close());
    const client = await connect(backend);

    await call(client, "create_document", { path: docPath, name: "Live", width: 200, height: 120, colorMode: "rgb" });
    const n1 = json(await call(client, "create_node", { path: docPath, node: { type: "rect", name: "Uno", width: 30, height: 20, transform: { x: 10, y: 15 } } })).ids[0];
    const n2 = json(await call(client, "create_node", { path: docPath, node: { type: "rect", name: "Dos", width: 40, height: 10, transform: { x: 50, y: 20 } } })).ids[0];

    editorWs.send(JSON.stringify({ type: "editorState", activePath: docPath, selection: { ids: [n1], scope: null, layers: [] } }));
    await new Promise((r) => setTimeout(r, 40));

    const active = json(await call(client, "get_active_document", {}));
    expect(active.active).toBe(true);
    expect(active.path).toBe(docPath);
    expect(active.selection.ids).toEqual([n1]);
    expect(active.selection.bounds).toEqual({ x: 10, y: 15, width: 30, height: 20, rotation: 0 });

    const sel = json(await call(client, "get_selection", {}));
    expect(sel.ids).toEqual([n1]);
    expect(sel.items[0].name).toBe("Uno");

    const updated = json(await call(client, "set_selection", { ids: [n1, n2] }));
    expect(updated.ids).toEqual([n1, n2]);
    expect(updated.count).toBe(2);
    expect(updated.bounds).toEqual({ x: 10, y: 15, width: 80, height: 20, rotation: 0 });

    await new Promise((r) => setTimeout(r, 40));
    expect(receivedEvents.some((e) => e.type === "selection" && Array.isArray(e.ids) && e.ids.length === 2)).toBe(true);
  });
});

