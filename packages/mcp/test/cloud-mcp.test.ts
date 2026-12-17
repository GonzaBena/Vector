import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { CloudStorage, CloudSyncManager, startServer, SystemFonts, Workspace } from "@vector/server";
import { LocalBackend } from "../src/backend";
import { createCloudMcpHandler } from "../src/http";
import { cloudSyncBridge, registerTools } from "../src/tools";
import { call, json } from "./helpers";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

async function tmp(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "vector-mcp-cloud-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/** Creates a valid `.vct`/`.vctt` byte buffer using Workspace without importing `@vector/core`. */
async function sampleVctBytes(name: string, width = 160, height = 115): Promise<Uint8Array> {
  const dir = await tmp();
  const p = join(dir, "seed.vct");
  const w = new Workspace({ systemFonts: new SystemFonts([]), log: () => {} });
  await w.handle({ op: "create", path: p, name, width, height, colorMode: "cmyk" });
  await w.handle({ op: "close", path: p });
  return new Uint8Array(await readFile(p));
}

describe("MCP Cloud tools & remote Streamable HTTP (/api/cloud/mcp)", () => {
  it("lists global templates, creates in Mi Nube, opens cloud projects, and saves new global templates via CloudSyncManager", async () => {
    const cloudDir = await tmp();
    const clientRoot = await tmp();
    const token = "mcp-sync-token";

    const storage = new CloudStorage(cloudDir);
    await storage.putItem("template", "funko-estandar.vctt", await sampleVctBytes("Funko Base", 160, 115));

    const cloudServer = await startServer({
      port: 0,
      workspace: new Workspace({ systemFonts: new SystemFonts([]), log: () => {} }),
      cloud: { storage, token },
    });
    cleanups.push(() => cloudServer.close());

    const sync = new CloudSyncManager({
      configFile: join(clientRoot, "cloud.json"),
      cacheDir: join(clientRoot, "cache"),
      pollIntervalMs: 0,
    });
    await sync.updateConfig({ enabled: true, url: cloudServer.url, token });

    const ws = new Workspace({ systemFonts: new SystemFonts([]), log: () => {} });
    const backend = new LocalBackend(ws);
    cleanups.push(() => backend.close());

    const server = new McpServer({ name: "vector", version: "0.1.0" });
    registerTools(server, backend, { cloud: cloudSyncBridge(sync) });
    const [clientT, serverT] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test", version: "0" });
    await Promise.all([server.connect(serverT), client.connect(clientT)]);
    cleanups.push(async () => {
      await client.close();
      await server.close();
    });

    // 1. list_global_templates
    const tpls = json(await call(client, "list_global_templates", {})) as { templates: { id: string }[] };
    expect(tpls.templates.map((t) => t.id)).toEqual(["funko-estandar.vctt"]);

    // 2. new_from_global_template into Mi Nube (without needing .vctt or .vct suffixes)
    const created = json(
      await call(client, "new_from_global_template", {
        templateId: "funko-estandar",
        cloudId: "funko/tete-07",
        name: "Tete 07",
      }),
    ) as { templateId: string; cloudId: string; path: string; summary: { name: string } };
    expect(created.templateId).toBe("funko-estandar.vctt");
    expect(created.cloudId).toBe("funko/tete-07.vct");
    expect(created.summary.name).toBe("Tete 07");

    // Verify it synced to the Linux cloud server
    expect((await storage.listItems("project")).map((p) => p.id)).toEqual(["funko/tete-07.vct"]);

    // 3. list_cloud_projects & open_cloud_project
    const projs = json(await call(client, "list_cloud_projects", {})) as { projects: { id: string }[] };
    expect(projs.projects.map((p) => p.id)).toEqual(["funko/tete-07.vct"]);

    const opened = json(await call(client, "open_cloud_project", { id: "funko/tete-07" })) as {
      id: string;
      path: string;
      summary: { name: string };
    };
    expect(opened.id).toBe("funko/tete-07.vct");
    expect(opened.summary.name).toBe("Tete 07");

    // 4. save_global_template saves a copy as .vctt on cloud without replacing the open project
    const savedTpl = json(
      await call(client, "save_global_template", { path: opened.path, templateId: "funko-2pack" }),
    ) as { templateId: string };
    expect(savedTpl.templateId).toBe("funko-2pack.vctt");
    expect((await storage.listItems("template")).map((t) => t.id).sort()).toEqual(["funko-2pack.vctt", "funko-estandar.vctt"]);
  });

  it("serves remote MCP over Streamable HTTP at /api/cloud/mcp with auth and strict --cloud-dir sandboxing", async () => {
    const cloudDir = await tmp();
    const outsideDir = await tmp();
    const token = "remote-mcp-secret";

    const storage = new CloudStorage(cloudDir);
    await storage.putItem("template", "caja-base.vctt", await sampleVctBytes("Base", 200, 120));

    const workspace = new Workspace({ systemFonts: new SystemFonts([]), log: () => {} });
    const mcpHandler = createCloudMcpHandler({ workspace, storage });
    const server = await startServer({
      port: 0,
      workspace,
      cloud: { storage, token, mcpHandler },
    });
    cleanups.push(() => server.close());

    // Unauthenticated request -> 401
    const unauth = await fetch(`${server.url}/api/cloud/mcp`, { method: "POST", body: "{}" });
    expect(unauth.status).toBe(401);

    // Authenticated Streamable HTTP MCP client
    const transport = new StreamableHTTPClientTransport(new URL(`${server.url}/api/cloud/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    });
    const client = new Client({ name: "remote-pc", version: "1.0.0" });
    await client.connect(transport);
    cleanups.push(() => client.close());

    const { tools } = await client.listTools();
    expect(tools).toHaveLength(30);

    // Create a cloud project from a global template over remote HTTP MCP
    const created = json(
      await call(client, "new_from_global_template", {
        templateId: "caja-base",
        cloudId: "remota.vct",
        name: "Remota",
      }),
    ) as { cloudId: string; path: string };
    expect(created.cloudId).toBe("remota.vct");

    // Edit & save over remote HTTP MCP
    const added = json(
      await call(client, "create_node", {
        path: created.path,
        node: { type: "rect", width: 50, height: 30, transform: { x: 10, y: 10 } },
      }),
    ) as { ids: string[] };
    expect(added.ids).toHaveLength(1);
    const saved = json(await call(client, "save_document", { path: created.path })) as { bytes: number };
    expect(saved.bytes).toBeGreaterThan(0);

    // Security sandbox: trying to create or open a file OUTSIDE --cloud-dir MUST fail with INVALID_PATH!
    const escapeRes = await call(client, "create_document", {
      path: join(outsideDir, "escape.vct"),
      name: "Escape",
      width: 100,
      height: 100,
      colorMode: "rgb",
    });
    expect(escapeRes.isError).toBe(true);
    expect(escapeRes.text).toContain("INVALID_PATH");
  });
});
