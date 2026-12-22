import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultDropShadowEffect, defaultOutlineEffect, type EffectPreset } from "@vector/core";
import { afterEach, describe, expect, it } from "vitest";
import {
  CloudStorage,
  CloudSyncManager,
  EffectPresetStore,
  startServer,
  SystemFonts,
  Workspace,
} from "../src/index";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    await fn().catch(() => undefined);
  }
});

async function tmpDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

describe("EffectPresetStore, HTTP API, and Vector Cloud sync", () => {
  it("supports create, list, rename, update, delete, and disk persistence over HTTP API", async () => {
    const dir = await tmpDir("vector-fx-api-");
    const filePath = join(dir, "effect-presets.json");
    const store = new EffectPresetStore({ filePath });
    const workspace = new Workspace({ systemFonts: new SystemFonts([]), log: () => {} });
    const server = await startServer({ port: 0, workspace, effectPresets: store });
    cleanups.push(() => server.close());

    // Initially empty
    const initRes = await fetch(`${server.url}/api/effect-presets`);
    expect(initRes.status).toBe(200);
    expect(((await initRes.json()) as { presets: EffectPreset[] }).presets).toEqual([]);

    // Create a combined preset (outline + dropShadow)
    const fx = {
      outline: defaultOutlineEffect("rgb"),
      dropShadow: defaultDropShadowEffect("rgb"),
    };
    const createRes = await fetch(`${server.url}/api/effect-presets/create`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Sticker Funko", effects: fx }),
    });
    expect(createRes.status).toBe(200);
    const created = (await createRes.json()) as { preset: EffectPreset; presets: EffectPreset[] };
    expect(created.preset.name).toBe("Sticker Funko");
    expect(created.presets).toHaveLength(1);

    // Rename + update effects
    const updatedFx = { ...fx, outline: { ...fx.outline, width: 3.5 } };
    const updRes = await fetch(`${server.url}/api/effect-presets/update`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: created.preset.id, name: "Sticker Grueso", effects: updatedFx }),
    });
    expect(updRes.status).toBe(200);
    const updated = (await updRes.json()) as { preset: EffectPreset; presets: EffectPreset[] };
    expect(updated.preset.name).toBe("Sticker Grueso");
    expect(updated.preset.effects.outline?.width).toBe(3.5);

    // Fresh store instance reads persisted data from disk
    const reloaded = new EffectPresetStore({ filePath });
    const listed = await reloaded.list();
    expect(listed).toHaveLength(1);
    expect(listed[0]!.name).toBe("Sticker Grueso");

    // Delete
    const delRes = await fetch(`${server.url}/api/effect-presets/delete`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: created.preset.id }),
    });
    expect(delRes.status).toBe(200);
    expect(((await delRes.json()) as { presets: EffectPreset[] }).presets).toEqual([]);
  });

  it("synchronizes effect presets bidirectionally (create, update, delete) across two devices via Vector Cloud", async () => {
    const cloudDir = await tmpDir("vector-fx-cloud-");
    const devADir = await tmpDir("vector-fx-devA-");
    const devBDir = await tmpDir("vector-fx-devB-");
    const token = "secret-fx-token";

    const cloudServer = await startServer({
      port: 0,
      workspace: new Workspace({ systemFonts: new SystemFonts([]), log: () => {} }),
      cloud: { storage: new CloudStorage(cloudDir), token },
    });
    cleanups.push(() => cloudServer.close());

    const storeA = new EffectPresetStore({ filePath: join(devADir, "effect-presets.json") });
    const syncA = new CloudSyncManager({
      configFile: join(devADir, "cloud.json"),
      cacheDir: join(devADir, "cache"),
      effectPresets: storeA,
      pollIntervalMs: 0,
    });
    await syncA.updateConfig({ enabled: true, url: cloudServer.url, token, autoSync: false });

    const storeB = new EffectPresetStore({ filePath: join(devBDir, "effect-presets.json") });
    const syncB = new CloudSyncManager({
      configFile: join(devBDir, "cloud.json"),
      cacheDir: join(devBDir, "cache"),
      effectPresets: storeB,
      pollIntervalMs: 0,
    });
    await syncB.updateConfig({ enabled: true, url: cloudServer.url, token, autoSync: false });

    // Device A creates a preset and syncs
    const { preset } = await storeA.create("Borde + Sombra", {
      outline: defaultOutlineEffect("rgb"),
      dropShadow: defaultDropShadowEffect("rgb"),
    });
    await syncA.syncNow();

    // Device B syncs and receives it
    await syncB.syncNow();
    expect((await storeB.list()).map((p) => p.name)).toEqual(["Borde + Sombra"]);

    // Device B renames it and syncs
    await storeB.update(preset.id, { name: "Mi Sticker" });
    await syncB.syncNow();

    // Device A syncs and sees the new name
    await syncA.syncNow();
    expect((await storeA.list()).map((p) => p.name)).toEqual(["Mi Sticker"]);

    // Device A deletes it; tombstone propagates to Device B
    await storeA.remove(preset.id);
    await syncA.syncNow();
    await syncB.syncNow();
    expect(await storeB.list()).toEqual([]);
  });
});
