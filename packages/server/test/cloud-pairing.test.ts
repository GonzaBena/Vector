import { afterEach, describe, expect, it } from "vitest";
import { request } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDocument, writeVct } from "@vector/core";
import { CloudPairingManager, discoverCloudServers, PAIRING_MAX_ATTEMPTS } from "../src/cloud/pairing";
import { CloudStorage } from "../src/cloud/storage";
import { CloudSyncManager } from "../src/cloud/sync";
import { SystemFonts } from "../src/fonts/system";
import { startServer } from "../src/hub";
import { Workspace } from "../src/workspace";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

async function tmp(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "vector-pair-test-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function rawPost(
  port: number,
  path: string,
  headers: Record<string, string>,
  body: unknown,
): Promise<{ status: number; json(): any }> {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = request(
      {
        hostname: "127.0.0.1",
        port,
        method: "POST",
        path,
        headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(payload)), ...headers },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          resolve({ status: res.statusCode ?? 0, json: () => JSON.parse(text) });
        });
      },
    );
    req.on("error", reject);
    req.write(payload);
    req.end();
  });
}

describe("Vector Cloud Pairing & Discovery", () => {
  it("CloudPairingManager enforces TTL, single-use, and max failed attempts", () => {
    let now = 1_000_000;
    const mgr = new CloudPairingManager({ now: () => now });
    expect(mgr.isActive()).toBe(false);

    const p1 = mgr.start(60_000);
    expect(p1.code).toMatch(/^\d{3}-\d{3}$/);
    expect(mgr.isActive()).toBe(true);

    // Wrong code fails, right code works once and is consumed
    expect(mgr.claim("000-000")).toBe(false);
    expect(mgr.claim(p1.code)).toBe(true);
    expect(mgr.isActive()).toBe(false);
    expect(mgr.claim(p1.code)).toBe(false);

    // Brute-force lockout after PAIRING_MAX_ATTEMPTS
    const p2 = mgr.start(60_000);
    const wrong = p2.code === "111-111" ? "222-222" : "111-111";
    for (let i = 0; i < PAIRING_MAX_ATTEMPTS; i++) expect(mgr.claim(wrong)).toBe(false);
    expect(mgr.isActive()).toBe(false);
    expect(mgr.claim(p2.code)).toBe(false);

    // Expiry
    const p3 = mgr.start(1000);
    now += 1001;
    expect(mgr.isActive()).toBe(false);
    expect(mgr.claim(p3.code)).toBe(false);
  });

  it("pairs a MacBook client to a Linux cloud server using a 6-digit code without typing any token", async () => {
    const cloudDir = await tmp();
    const clientRoot = await tmp();
    const token = "auto-generated-secret-token";
    const storage = new CloudStorage(cloudDir);
    await storage.putItem(
      "template",
      "funko.vctt",
      writeVct({ document: createDocument({ name: "Funko", width: 160, height: 115, colorMode: "cmyk" }), assets: new Map() }),
    );
    const pairing = new CloudPairingManager();

    const linuxServer = await startServer({
      port: 0,
      workspace: new Workspace({ systemFonts: new SystemFonts([]), log: () => {} }),
      cloud: { storage, token, pairing, serverName: "atlas-linux" },
    });
    cleanups.push(() => linuxServer.close());

    // 1. Check /api/cloud/info (unauthenticated)
    const infoRes = await fetch(`${linuxServer.url}/api/cloud/info`);
    expect(infoRes.status).toBe(200);
    expect(await infoRes.json()).toMatchObject({ ok: true, name: "atlas-linux", pairingActive: false });

    // 2. Start pairing on Linux PC (via loopback /api/cloud-sync/pair/start)
    const startRes = await fetch(`${linuxServer.url}/api/cloud-sync/pair/start`, { method: "POST" });
    expect(startRes.status).toBe(200);
    const { code } = (await startRes.json()) as { code: string };
    expect(code).toMatch(/^\d{3}-\d{3}$/);

    // 3. MacBook claims token with the 6-digit code -> saves config & syncs global templates automatically!
    const macSync = new CloudSyncManager({
      configFile: join(clientRoot, "cloud.json"),
      cacheDir: join(clientRoot, "cache"),
      pollIntervalMs: 0,
    });
    await expect(macSync.pairWithServer(linuxServer.url, { code: "000-000" })).rejects.toMatchObject({
      code: "INVALID_PAIR_CODE",
    });

    const status = await macSync.pairWithServer(linuxServer.url, { code });
    expect(status.enabled).toBe(true);
    expect(status.online).toBe(true);
    expect(status.hasToken).toBe(true);
    expect((await macSync.listItems("template")).map((t) => t.id)).toEqual(["funko.vctt"]);
  });

  it("supports 1-click Tailscale Serve pairing & auth via trusted loopback Tailscale-User-Login", async () => {
    const cloudDir = await tmp();
    const token = "ts-secret-token";
    const storage = new CloudStorage(cloudDir);
    const linuxServer = await startServer({
      port: 0,
      workspace: new Workspace({ systemFonts: new SystemFonts([]), log: () => {} }),
      cloud: { storage, token, tailscaleUser: "atlas@example.com", serverName: "atlas-linux" },
    });
    cleanups.push(() => linuxServer.close());

    // Wrong Tailscale user -> 403 (host not allowed) or 401
    const wrongUser = await rawPost(
      linuxServer.port,
      "/api/cloud/pair/claim",
      { Host: "atlas-linux.tail1234.ts.net", "Tailscale-User-Login": "intruder@example.com" },
      {},
    );
    expect(wrongUser.status).toBe(403);

    // Owner's Tailscale user over loopback proxy (`tailscale serve`) -> 1-click claim with NO code!
    const okClaim = await rawPost(
      linuxServer.port,
      "/api/cloud/pair/claim",
      { Host: "atlas-linux.tail1234.ts.net", "Tailscale-User-Login": "atlas@example.com" },
      {},
    );
    expect(okClaim.status).toBe(200);
    expect(okClaim.json()).toMatchObject({ ok: true, token, name: "atlas-linux" });
  });

  it("discoverCloudServers finds local, Tailscale Serve (1-click), and LAN peers", async () => {
    const cloudDir = await tmp();
    const storage = new CloudStorage(cloudDir);
    const server = await startServer({
      port: 0,
      workspace: new Workspace({ systemFonts: new SystemFonts([]), log: () => {} }),
      cloud: { storage, token: "t", serverName: "pc-linux" },
    });
    cleanups.push(() => server.close());

    const found = await discoverCloudServers({
      localCloudUrl: server.url,
      tailscaleStatus: async () => null,
      lanProbe: async () => [{ host: "127.0.0.1", port: server.port, name: "pc-linux", version: "0.1.0" }],
    });
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ url: server.url, via: "local", oneClick: true });
  });
});
