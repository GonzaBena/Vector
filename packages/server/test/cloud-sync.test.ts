import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createDocument, readVct, writeVct } from "@vector/core";
import { CloudStorage } from "../src/cloud/storage";
import { CloudSyncManager } from "../src/cloud/sync";
import { SystemFonts } from "../src/fonts/system";
import { startServer } from "../src/hub";
import { Workspace } from "../src/workspace";

const fontFx = (n: string) => fileURLToPath(new URL(`../../core/test/fixtures/fonts/${n}`, import.meta.url));
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64",
);

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

async function tmp(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "vector-cloud-sync-test-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function sampleVct(name: string, opts: { width?: number; height?: number } = {}): Uint8Array {
  const doc = createDocument({
    name,
    width: opts.width ?? 210,
    height: opts.height ?? 297,
    colorMode: "cmyk",
  });
  return writeVct({ document: doc, assets: new Map(), preview: PNG_1X1 });
}

describe("CloudSyncManager (offline cache, global templates, fonts, conflicts)", () => {
  it("mirrors global templates (.vctt) and shared fonts for 100% offline use and queues offline project saves", async () => {
    const cloudDir = await tmp();
    const clientRoot = await tmp();
    const userFontsDir = join(clientRoot, "fonts");
    const token = "secret-sync-token";

    // 1. Seed the Linux cloud server with 1 global template and 1 shared font.
    const storage = new CloudStorage(cloudDir);
    await storage.putItem("template", "funko-estandar.vctt", sampleVct("Funko Base", { width: 160, height: 115 }));
    await storage.putFont("NotoSans-Regular.ttf", await readFile(fontFx("NotoSans-Regular.ttf")));

    const cloudServer = await startServer({
      port: 0,
      workspace: new Workspace({ systemFonts: new SystemFonts([]), log: () => {} }),
      cloud: { storage, token },
    });
    let cloudOpen = true;
    const closeCloud = async () => {
      if (!cloudOpen) return;
      cloudOpen = false;
      await cloudServer.close();
    };
    cleanups.push(closeCloud);

    // 2. Configure the MacBook local client and run sync.
    const clientFonts = new SystemFonts([], userFontsDir);
    const sync = new CloudSyncManager({
      configFile: join(clientRoot, "cloud.json"),
      cacheDir: join(clientRoot, "cache"),
      systemFonts: clientFonts,
      pollIntervalMs: 0,
    });

    const testOk = await sync.testConnection(cloudServer.url, token);
    expect(testOk).toMatchObject({ ok: true });
    const testBad = await sync.testConnection(cloudServer.url, "wrong");
    expect(testBad.ok).toBe(false);

    const status1 = await sync.updateConfig({ enabled: true, url: cloudServer.url, token, autoSync: true });
    expect(status1.online).toBe(true);
    expect(status1.pendingCount).toBe(0);

    // Global template was automatically mirrored locally, and shared font was registered in SystemFonts.
    const templates = await sync.listItems("template");
    expect(templates).toHaveLength(1);
    expect(templates[0]).toMatchObject({ id: "funko-estandar.vctt", status: "synced", widthMm: 160, heightMm: 115 });
    expect(templates[0]!.localPath).toBeTruthy();
    expect((await stat(templates[0]!.localPath!)).isFile()).toBe(true);
    expect(clientFonts.families()).toContain("Noto Sans");

    // 3. Simulate internet outage: shut down the cloud server completely!
    await closeCloud();

    // Global template is STILL readable & previewable offline!
    const tplOpen = await sync.prepareOpen("template", "funko-estandar.vctt");
    expect(readVct(await readFile(tplOpen.path)).document.name).toBe("Funko Base");
    const offlinePreview = await sync.getPreview("template", "funko-estandar.vctt");
    expect(Buffer.from(offlinePreview.png).equals(PNG_1X1)).toBe(true);

    // Create & save a new cloud project while offline -> stays pendingUpload cleanly.
    const target = await sync.prepareTarget("project", "funko/tete-07.vct");
    await writeFile(target.path, sampleVct("Tete Offline"));
    const savedOffline = await sync.notifyLocalSaved(target.path);
    expect(savedOffline?.status).toBe("pendingUpload");
    const statusOffline = await sync.getStatus();
    expect(statusOffline.online).toBe(false);
    expect(statusOffline.pendingCount).toBe(1);

    // 4. Internet comes back (restart cloud server on a new port and point config to it).
    const cloudServer2 = await startServer({
      port: 0,
      workspace: new Workspace({ systemFonts: new SystemFonts([]), log: () => {} }),
      cloud: { storage, token },
    });
    cleanups.push(() => cloudServer2.close());

    const statusBack = await sync.updateConfig({ url: cloudServer2.url });
    expect(statusBack.online).toBe(true);
    expect(statusBack.pendingCount).toBe(0);

    // The offline-created project is now on the Linux cloud server!
    const remoteItems = await storage.listItems("project");
    expect(remoteItems.map((i) => i.id)).toEqual(["funko/tete-07.vct"]);
  });

  it("detects 409 CLOUD_CONFLICT and resolves via overwriteCloud, useCloud, and saveAsCopy", async () => {
    const cloudDir = await tmp();
    const clientRoot = await tmp();
    const token = "conflict-tok";
    const storage = new CloudStorage(cloudDir);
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

    // Helper to create a synced project, then edit both server and client to trigger conflict.
    const makeConflict = async (id: string) => {
      await storage.putItem("project", id, sampleVct("v1"));
      await sync.syncNow();
      const { path } = await sync.prepareOpen("project", id);
      // Edit directly on Linux cloud server (v2-server)
      await storage.putItem("project", id, sampleVct("v2-server"));
      // Edit locally on MacBook (v2-local) and notify save -> triggers 409 CLOUD_CONFLICT
      await writeFile(path, sampleVct("v2-local"));
      const after = await sync.notifyLocalSaved(path);
      expect(after?.status).toBe("conflict");
      return path;
    };

    // Strategy 1: overwriteCloud
    const p1 = await makeConflict("a.vct");
    const r1 = await sync.resolveConflict("project", "a.vct", "overwriteCloud");
    expect(r1.entry.status).toBe("synced");
    expect(readVct((await storage.getItem("project", "a.vct")).bytes).document.name).toBe("v2-local");
    expect(readVct(await readFile(p1)).document.name).toBe("v2-local");

    // Strategy 2: useCloud
    const p2 = await makeConflict("b.vct");
    const r2 = await sync.resolveConflict("project", "b.vct", "useCloud");
    expect(r2.entry.status).toBe("synced");
    expect(readVct(await readFile(p2)).document.name).toBe("v2-server");

    // Strategy 3: saveAsCopy
    const p3 = await makeConflict("c.vct");
    const r3 = await sync.resolveConflict("project", "c.vct", "saveAsCopy");
    expect(r3.entry.status).toBe("synced");
    expect(r3.copyEntry?.id).toBe("c (copia).vct");
    expect(r3.copyEntry?.status).toBe("synced");
    expect(readVct(await readFile(p3)).document.name).toBe("v2-server");
    expect(readVct((await storage.getItem("project", "c (copia).vct")).bytes).document.name).toBe("v2-local");
  });

  it("exposes local /api/cloud-sync/* endpoints on the loopback hub", async () => {
    const cloudDir = await tmp();
    const clientRoot = await tmp();
    const token = "bridge-tok";
    const storage = new CloudStorage(cloudDir);
    await storage.putItem("template", "caja.vctt", sampleVct("Caja Base"));

    const cloudServer = await startServer({
      port: 0,
      workspace: new Workspace({ systemFonts: new SystemFonts([]), log: () => {} }),
      cloud: { storage, token },
    });
    cleanups.push(() => cloudServer.close());

    const cloudSync = new CloudSyncManager({
      configFile: join(clientRoot, "cloud.json"),
      cacheDir: join(clientRoot, "cache"),
      pollIntervalMs: 0,
    });
    const localServer = await startServer({
      port: 0,
      workspace: new Workspace({ systemFonts: new SystemFonts([]), log: () => {} }),
      cloudSync,
    });
    cleanups.push(() => localServer.close());

    const cfgRes = await fetch(`${localServer.url}/api/cloud-sync/config`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: true, url: cloudServer.url, token }),
    });
    expect(cfgRes.status).toBe(200);
    expect(await cfgRes.json()).toMatchObject({ enabled: true, online: true });

    const listRes = await fetch(`${localServer.url}/api/cloud-sync/items?kind=template`);
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { items: { id: string }[] };
    expect(listBody.items.map((i) => i.id)).toEqual(["caja.vctt"]);

    const prevRes = await fetch(`${localServer.url}/api/cloud-sync/preview?kind=template&id=caja.vctt`);
    expect(prevRes.status).toBe(200);
    expect(prevRes.headers.get("content-type")).toBe("image/png");

    // Remote-only project preview is proxied and cached to disk for offline viewing
    await storage.putItem("project", "poster.vct", sampleVct("Poster"));
    await cloudSync.syncNow();
    const projPrevOnline = await fetch(`${localServer.url}/api/cloud-sync/preview?kind=project&id=poster.vct`);
    expect(projPrevOnline.status).toBe(200);
    expect(Buffer.from(await projPrevOnline.arrayBuffer()).equals(PNG_1X1)).toBe(true);

    // Shut down remote cloud server -> cached preview still resolves locally
    await cloudServer.close();
    const projPrevOffline = await fetch(`${localServer.url}/api/cloud-sync/preview?kind=project&id=poster.vct`);
    expect(projPrevOffline.status).toBe(200);
    expect(Buffer.from(await projPrevOffline.arrayBuffer()).equals(PNG_1X1)).toBe(true);
  });
});
