import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  CloudServiceManager,
  CloudStorage,
  renderLaunchdPlist,
  renderSystemdUnit,
  startCloudServer,
} from "../src/index";

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!().catch(() => undefined);
  }
});

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
    srv.on("error", reject);
  });
}

describe("standalone Vector Cloud daemon", () => {
  it("serves only /health and /api/cloud/* and supports loopback pair/start -> pair/claim", async () => {
    const dir = await mkdtemp(join(tmpdir(), "vector-cloud-daemon-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));

    const storage = new CloudStorage(dir);
    const token = "secret-cloud-token-123";
    const srv = await startCloudServer({
      port: 0,
      host: "127.0.0.1",
      storage,
      token,
      lanDiscovery: false,
    });
    cleanups.push(() => srv.close());

    const health = await fetch(`${srv.url}/health`);
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({ ok: true, name: "vector-cloud", cloud: true, mode: "cloud-only" });

    // Local editor/fs endpoints are not exposed on the standalone cloud daemon.
    const root = await fetch(`${srv.url}/`);
    expect(root.status).toBe(404);
    const fsList = await fetch(`${srv.url}/api/fs/list`);
    expect(fsList.status).toBe(404);

    // Unauthenticated pair/start is rejected.
    const unauthStart = await fetch(`${srv.url}/api/cloud/pair/start`, { method: "POST" });
    expect(unauthStart.status).toBe(401);

    // Loopback authenticated pair/start yields a 6-digit code that claims the token.
    const startRes = await fetch(`${srv.url}/api/cloud/pair/start`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(startRes.status).toBe(200);
    const pairing = (await startRes.json()) as { code: string; expiresAt: number };
    expect(pairing.code).toMatch(/^\d{3}-\d{3}$/);

    const claimRes = await fetch(`${srv.url}/api/cloud/pair/claim`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: pairing.code }),
    });
    expect(claimRes.status).toBe(200);
    expect(await claimRes.json()).toMatchObject({ ok: true, token });
  });
});

describe("CloudServiceManager", () => {
  it("renders lightweight systemd unit and macOS launchd plist", () => {
    const cfg = { mode: "system" as const, port: 7431, host: "0.0.0.0", cloudDir: "/home/u/VectorCloud" };
    const unit = renderSystemdUnit({
      nodeBin: "/usr/bin/node",
      cliScript: "/opt/Vector/packages/server/dist/cli.mjs",
      projectDir: "/opt/Vector",
      config: cfg,
      tokenFile: "/home/u/.config/vector/cloud.token",
    });
    expect(unit).toContain("ExecStart=/usr/bin/node /opt/Vector/packages/server/dist/cli.mjs cloud --port 7431 --host 0.0.0.0");
    expect(unit).not.toContain("pnpm");
    expect(unit).not.toContain("tsx");

    const plist = renderLaunchdPlist({
      nodeBin: "/usr/local/bin/node",
      cliScript: "/opt/Vector/packages/server/dist/cli.mjs",
      projectDir: "/opt/Vector",
      config: cfg,
      tokenFile: "/Users/u/.config/vector/cloud.token",
    });
    expect(plist).toContain("<string>com.vector.cloud</string>");
    expect(plist).toContain("<string>cloud</string>");
  });

  it("manages app-scoped child process lifecycle, local pairing bridge, and clean disposal", async () => {
    const dir = await mkdtemp(join(tmpdir(), "vector-cloud-svc-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const port = await freePort();

    const mgr = new CloudServiceManager({
      configPath: join(dir, "cloud-service.json"),
      tokenPath: join(dir, "cloud.token"),
      manageOsService: false,
    });
    cleanups.push(() => mgr.dispose());

    const initial = await mgr.updateConfig({
      mode: "off",
      port,
      host: "127.0.0.1",
      cloudDir: join(dir, "cloud"),
    });
    expect(initial.mode).toBe("off");
    expect(initial.running).toBe(false);

    const started = await mgr.updateConfig({
      mode: "app",
    });
    expect(started.mode).toBe("app");
    expect(started.running).toBe(true);
    expect(started.managedBy).toBe("app");
    expect(started.pid).toBeTypeOf("number");

    const bridge = await mgr.getLocalBridge();
    expect(bridge?.url).toBe(`http://127.0.0.1:${port}`);
    expect(bridge?.token).toBeTruthy();
    const pair = await bridge!.startPairing();
    expect(pair.code).toMatch(/^\d{3}-\d{3}$/);

    const stopped = await mgr.updateConfig({ mode: "off" });
    expect(stopped.mode).toBe("off");
    expect(stopped.running).toBe(false);
    expect(stopped.managedBy).toBe("none");
  }, 15_000);
});
