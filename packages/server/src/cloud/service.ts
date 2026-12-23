import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { nodeFsFacade, uniqueTmp, writeAtomic } from "../fs";
import { resolveProjectDir } from "../runtime-paths";
import type { ActivePairing } from "./pairing";

export type CloudServiceMode = "system" | "app" | "off";

export type CloudServiceConfig = {
  mode: CloudServiceMode;
  port: number;
  host: string;
  cloudDir: string;
};

export type CloudServiceStatus = CloudServiceConfig & {
  running: boolean;
  managedBy: "system" | "app" | "external" | "none";
  systemServiceInstalled: boolean;
  systemServiceActive: boolean;
  systemServiceSupported: boolean;
  url: string;
  pid: number | null;
  lastError: string | null;
};

export type CloudServiceOptions = {
  configPath?: string;
  tokenPath?: string;
  projectDir?: string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  /** Disables real OS service calls (`systemctl`/`launchctl`) — useful in unit tests. */
  manageOsService?: boolean;
  /** Custom child spawner or health probe for tests. */
  fetchFn?: typeof fetch;
};

export const DEFAULT_CLOUD_SERVICE_PORT = 7431;
export const DEFAULT_CLOUD_SERVICE_HOST = "0.0.0.0";
export const SYSTEMD_SERVICE_NAME = "vector-cloud.service";
export const LAUNCHD_LABEL = "com.vector.cloud";

export function defaultCloudServiceConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  const base = env.XDG_CONFIG_HOME && env.XDG_CONFIG_HOME.trim() !== "" ? env.XDG_CONFIG_HOME : join(homedir(), ".config");
  return join(base, "vector", "cloud-service.json");
}

export function defaultCloudTokenPath(env: NodeJS.ProcessEnv = process.env): string {
  const base = env.XDG_CONFIG_HOME && env.XDG_CONFIG_HOME.trim() !== "" ? env.XDG_CONFIG_HOME : join(homedir(), ".config");
  return join(base, "vector", "cloud.token");
}

export function defaultCloudStorageDir(home: string = homedir()): string {
  return join(home, "VectorCloud");
}

export function systemdUnitPath(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
  const base = env.XDG_CONFIG_HOME && env.XDG_CONFIG_HOME.trim() !== "" ? env.XDG_CONFIG_HOME : join(home, ".config");
  return join(base, "systemd", "user", SYSTEMD_SERVICE_NAME);
}

export function launchdPlistPath(home: string = homedir()): string {
  return join(home, "Library", "LaunchAgents", `${LAUNCHD_LABEL}.plist`);
}

function runCmd(cmd: string, args: readonly string[], env?: NodeJS.ProcessEnv): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((res) => {
    execFile(cmd, [...args], { timeout: 10_000, env: env ?? process.env }, (err, stdout, stderr) => {
      res({ ok: err === null, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
    });
  });
}

function resolveNodeExecutable(env: NodeJS.ProcessEnv = process.env): { bin: string; runAsNodeEnv: boolean } {
  if (!process.versions.electron) {
    return { bin: process.execPath, runAsNodeEnv: false };
  }
  const home = homedir();
  const extraDirs = [
    join(home, ".local", "share", "mise", "shims"),
    join(home, ".nvm", "current", "bin"),
    join(home, ".volta", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
  ];
  const pathDirs = [...(env.PATH ? env.PATH.split(process.platform === "win32" ? ";" : ":") : []), ...extraDirs];
  const exeName = process.platform === "win32" ? "node.exe" : "node";
  for (const dir of pathDirs) {
    if (!dir) continue;
    const candidate = join(dir, exeName);
    if (existsSync(candidate)) return { bin: candidate, runAsNodeEnv: false };
  }
  return { bin: process.execPath, runAsNodeEnv: true };
}

function resolveCloudCliEntry(projectDir: string): { script: string; useTsx: boolean } {
  const candidates = [
    join(projectDir, "packages", "server", "dist", "cli.mjs"),
    join(projectDir, "server", "dist", "cli.mjs"),
  ];
  for (const distCli of candidates) {
    if (existsSync(distCli)) return { script: distCli, useTsx: false };
  }
  return { script: join(projectDir, "packages", "server", "src", "cli.ts"), useTsx: true };
}

function quoteSystemdArg(arg: string): string {
  if (/^[a-zA-Z0-9_./:=,-]+$/.test(arg)) return arg;
  return `"${arg.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** Renders a lightweight Linux `systemd --user` unit running `vector cloud` directly on compiled JS. */
export function renderSystemdUnit(opts: {
  nodeBin: string;
  cliScript: string;
  projectDir: string;
  config: CloudServiceConfig;
  tokenFile: string;
  runAsNodeEnv?: boolean;
}): string {
  const execParts = [
    opts.nodeBin,
    opts.cliScript,
    "cloud",
    "--port",
    String(opts.config.port),
    "--host",
    opts.config.host,
    "--cloud-dir",
    opts.config.cloudDir,
    "--cloud-token-file",
    opts.tokenFile,
  ];
  const envLines = [
    `Environment=VECTOR_PROJECT_DIR=${opts.projectDir}`,
    ...(opts.runAsNodeEnv ? ["Environment=ELECTRON_RUN_AS_NODE=1"] : []),
  ];
  return [
    "[Unit]",
    "Description=Vector Cloud (servicio ligero de sincronización)",
    "After=network-online.target",
    "",
    "[Service]",
    "Type=simple",
    `WorkingDirectory=${opts.projectDir}`,
    ...envLines,
    `ExecStart=${execParts.map(quoteSystemdArg).join(" ")}`,
    "Restart=on-failure",
    "RestartSec=3",
    "",
    "[Install]",
    "WantedBy=default.target",
    "",
  ].join("\n");
}

function escapeXml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Renders a lightweight macOS LaunchAgent plist running `vector cloud`. */
export function renderLaunchdPlist(opts: {
  nodeBin: string;
  cliScript: string;
  projectDir: string;
  config: CloudServiceConfig;
  tokenFile: string;
  runAsNodeEnv?: boolean;
}): string {
  const args = [
    opts.nodeBin,
    opts.cliScript,
    "cloud",
    "--port",
    String(opts.config.port),
    "--host",
    opts.config.host,
    "--cloud-dir",
    opts.config.cloudDir,
    "--cloud-token-file",
    opts.tokenFile,
  ];
  const envEntries = [
    `    <key>VECTOR_PROJECT_DIR</key><string>${escapeXml(opts.projectDir)}</string>`,
    ...(opts.runAsNodeEnv ? ["    <key>ELECTRON_RUN_AS_NODE</key><string>1</string>"] : []),
  ];
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    `  <key>Label</key><string>${LAUNCHD_LABEL}</string>`,
    "  <key>ProgramArguments</key>",
    "  <array>",
    ...args.map((a) => `    <string>${escapeXml(a)}</string>`),
    "  </array>",
    `  <key>WorkingDirectory</key><string>${escapeXml(opts.projectDir)}</string>`,
    "  <key>EnvironmentVariables</key>",
    "  <dict>",
    ...envEntries,
    "  </dict>",
    "  <key>RunAtLoad</key><true/>",
    "  <key>KeepAlive</key><true/>",
    "</dict>",
    "</plist>",
    "",
  ].join("\n");
}

function sanitizeConfig(raw: unknown, fallback: CloudServiceConfig): CloudServiceConfig {
  const obj = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  const mode: CloudServiceMode =
    obj.mode === "system" || obj.mode === "app" || obj.mode === "off" ? obj.mode : fallback.mode;
  const port =
    typeof obj.port === "number" && Number.isInteger(obj.port) && obj.port > 0 && obj.port <= 65535
      ? obj.port
      : fallback.port;
  const host = typeof obj.host === "string" && obj.host.trim() !== "" ? obj.host.trim() : fallback.host;
  const cloudDir =
    typeof obj.cloudDir === "string" && obj.cloudDir.trim() !== "" ? resolve(obj.cloudDir.trim()) : fallback.cloudDir;
  return { mode, port, host, cloudDir };
}

/**
 * Manages the decoupled local `Vector Cloud` daemon (Creative Cloud style):
 * - `"system"`: OS background service (`systemd --user` on Linux / `LaunchAgent` on macOS).
 * - `"app"`: child process started with Vector Desktop and stopped on exit.
 * - `"off"`: no local cloud server running on this machine.
 */
export class CloudServiceManager {
  private readonly configPath: string;
  private readonly tokenPath: string;
  private readonly projectDir: string;
  private readonly platform: NodeJS.Platform;
  private readonly env: NodeJS.ProcessEnv;
  private readonly manageOsService: boolean;
  private readonly fetchFn: typeof fetch;
  private config: CloudServiceConfig;
  private loaded = false;
  private child: ChildProcess | null = null;
  private lastError: string | null = null;
  private readonly listeners = new Set<() => void>();

  constructor(opts: CloudServiceOptions = {}) {
    this.env = opts.env ?? process.env;
    this.platform = opts.platform ?? process.platform;
    this.configPath = opts.configPath ?? defaultCloudServiceConfigPath(this.env);
    this.tokenPath = opts.tokenPath ?? defaultCloudTokenPath(this.env);
    this.projectDir = opts.projectDir ?? resolveProjectDir(import.meta.url, this.env);
    this.manageOsService = opts.manageOsService ?? (this.platform === "linux" || this.platform === "darwin");
    this.fetchFn = opts.fetchFn ?? fetch;
    this.config = {
      mode: "off",
      port: DEFAULT_CLOUD_SERVICE_PORT,
      host: DEFAULT_CLOUD_SERVICE_HOST,
      cloudDir: defaultCloudStorageDir(),
    };
  }

  onChange(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => void this.listeners.delete(cb);
  }

  private emit(): void {
    for (const cb of this.listeners) cb();
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const raw = JSON.parse(await readFile(this.configPath, "utf8")) as unknown;
      this.config = sanitizeConfig(raw, this.config);
      return;
    } catch {
      // No saved preference yet: detect an existing OS vector-cloud service so upgrades preserve behavior.
    }
    if (this.manageOsService) {
      const osState = await this.inspectOsService();
      if (osState.installed || osState.active) {
        this.config = { ...this.config, mode: "system" };
      }
    }
  }

  private async saveConfig(): Promise<void> {
    await mkdir(dirname(this.configPath), { recursive: true });
    await writeAtomic(
      nodeFsFacade,
      this.configPath,
      Buffer.from(JSON.stringify(this.config, null, 2) + "\n"),
      uniqueTmp(this.configPath),
    );
  }

  async ensureToken(): Promise<string> {
    try {
      const existing = (await readFile(this.tokenPath, "utf8")).trim();
      if (existing !== "") return existing;
    } catch {
      // create below
    }
    const generated = randomBytes(32).toString("hex");
    await mkdir(dirname(this.tokenPath), { recursive: true });
    await writeFile(this.tokenPath, `${generated}\n`, { mode: 0o600 });
    await chmod(this.tokenPath, 0o600).catch(() => undefined);
    return generated;
  }

  async readToken(): Promise<string | undefined> {
    try {
      const existing = (await readFile(this.tokenPath, "utf8")).trim();
      return existing !== "" ? existing : undefined;
    } catch {
      return undefined;
    }
  }

  private async probeHealth(port: number): Promise<boolean> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 500);
    try {
      const r = await this.fetchFn(`http://127.0.0.1:${port}/health`, { signal: controller.signal });
      if (!r.ok) return false;
      const body = (await r.json().catch(() => null)) as { ok?: boolean; cloud?: boolean } | null;
      return body?.ok === true && body?.cloud === true;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  private async waitForHealth(port: number, timeoutMs: number = 3500): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await this.probeHealth(port)) return true;
      await new Promise((r) => setTimeout(r, 120));
    }
    return this.probeHealth(port);
  }

  private async inspectOsService(): Promise<{ supported: boolean; installed: boolean; active: boolean }> {
    if (!this.manageOsService) return { supported: false, installed: false, active: false };
    if (this.platform === "linux") {
      const unitFile = systemdUnitPath(this.env);
      const installed = existsSync(unitFile);
      const activeRes = await runCmd("systemctl", ["--user", "is-active", SYSTEMD_SERVICE_NAME], this.env);
      const active = activeRes.ok && activeRes.stdout.trim() === "active";
      return { supported: true, installed, active };
    }
    if (this.platform === "darwin") {
      const plist = launchdPlistPath();
      const installed = existsSync(plist);
      const listRes = await runCmd("launchctl", ["list", LAUNCHD_LABEL], this.env);
      return { supported: true, installed, active: listRes.ok };
    }
    return { supported: false, installed: false, active: false };
  }

  private async installAndStartOsService(): Promise<void> {
    if (!this.manageOsService) {
      throw new Error("el servicio en segundo plano del sistema solo está soportado en Linux y macOS");
    }
    await this.ensureToken();
    await mkdir(this.config.cloudDir, { recursive: true });
    const { bin: nodeBin, runAsNodeEnv } = resolveNodeExecutable(this.env);
    const { script: cliScript, useTsx } = resolveCloudCliEntry(this.projectDir);
    if (useTsx) {
      throw new Error("falta compilar @vector/server (ejecutá `pnpm server:build`)");
    }

    if (this.platform === "linux") {
      const unitFile = systemdUnitPath(this.env);
      await mkdir(dirname(unitFile), { recursive: true });
      const content = renderSystemdUnit({
        nodeBin,
        cliScript,
        projectDir: this.projectDir,
        config: this.config,
        tokenFile: this.tokenPath,
        runAsNodeEnv,
      });
      await writeFile(unitFile, content, "utf8");
      const reload = await runCmd("systemctl", ["--user", "daemon-reload"], this.env);
      if (!reload.ok) throw new Error(`systemctl daemon-reload falló: ${reload.stderr.trim()}`);
      const enable = await runCmd("systemctl", ["--user", "enable", SYSTEMD_SERVICE_NAME], this.env);
      if (!enable.ok) throw new Error(`systemctl enable falló: ${enable.stderr.trim()}`);
      const restart = await runCmd("systemctl", ["--user", "restart", SYSTEMD_SERVICE_NAME], this.env);
      if (!restart.ok) throw new Error(`systemctl restart falló: ${restart.stderr.trim()}`);
      return;
    }

    if (this.platform === "darwin") {
      const plist = launchdPlistPath();
      await mkdir(dirname(plist), { recursive: true });
      const content = renderLaunchdPlist({
        nodeBin,
        cliScript,
        projectDir: this.projectDir,
        config: this.config,
        tokenFile: this.tokenPath,
        runAsNodeEnv,
      });
      await writeFile(plist, content, "utf8");
      await runCmd("launchctl", ["unload", plist], this.env);
      const load = await runCmd("launchctl", ["load", "-w", plist], this.env);
      if (!load.ok) throw new Error(`launchctl load falló: ${load.stderr.trim()}`);
    }
  }

  private async stopAndDisableOsService(): Promise<void> {
    if (!this.manageOsService) return;
    if (this.platform === "linux") {
      await runCmd("systemctl", ["--user", "disable", "--now", SYSTEMD_SERVICE_NAME], this.env);
      return;
    }
    if (this.platform === "darwin") {
      const plist = launchdPlistPath();
      await runCmd("launchctl", ["unload", "-w", plist], this.env);
      await unlink(plist).catch(() => undefined);
    }
  }

  private async stopAppChild(): Promise<void> {
    const proc = this.child;
    this.child = null;
    if (!proc || proc.exitCode !== null || proc.killed) return;
    await new Promise<void>((res) => {
      const killTimer = setTimeout(() => {
        try {
          proc.kill("SIGKILL");
        } catch {
          // already gone
        }
        res();
      }, 2500);
      proc.once("exit", () => {
        clearTimeout(killTimer);
        res();
      });
      try {
        proc.kill("SIGTERM");
      } catch {
        clearTimeout(killTimer);
        res();
      }
    });
  }

  private async startAppChild(): Promise<void> {
    await this.stopAppChild();
    await this.ensureToken();
    await mkdir(this.config.cloudDir, { recursive: true });

    const { bin: nodeBin, runAsNodeEnv } = resolveNodeExecutable(this.env);
    const { script: cliScript, useTsx } = resolveCloudCliEntry(this.projectDir);
    const args = [
      ...(useTsx ? ["--import", "tsx"] : []),
      cliScript,
      "cloud",
      "--port",
      String(this.config.port),
      "--host",
      this.config.host,
      "--cloud-dir",
      this.config.cloudDir,
      "--cloud-token-file",
      this.tokenPath,
    ];
    const child = spawn(nodeBin, args, {
      cwd: this.projectDir,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...this.env,
        VECTOR_PROJECT_DIR: this.projectDir,
        ...(runAsNodeEnv ? { ELECTRON_RUN_AS_NODE: "1" } : {}),
      },
    });
    this.child = child;
    let errBuf = "";
    child.stderr?.on("data", (d) => {
      errBuf = (errBuf + String(d)).slice(-400);
    });
    child.once("exit", (code) => {
      if (this.child === child) this.child = null;
      if (code !== 0 && code !== null) {
        this.lastError = errBuf.trim() || `vector cloud salió con código ${code}`;
      }
      this.emit();
    });

    const ready = await this.waitForHealth(this.config.port, 4000);
    if (!ready && this.child === null && errBuf.trim() !== "") {
      throw new Error(errBuf.trim());
    }
  }

  /** Called when Vector Desktop opens: starts the local cloud daemon if configured for `"app"` mode. */
  async startForApp(): Promise<void> {
    await this.ensureLoaded();
    try {
      if (this.config.mode === "app") {
        if (!(await this.probeHealth(this.config.port))) {
          await this.startAppChild();
        }
      } else if (this.config.mode === "system" && this.manageOsService) {
        const osState = await this.inspectOsService();
        if (osState.installed && !osState.active && !(await this.probeHealth(this.config.port))) {
          if (this.platform === "linux") {
            await runCmd("systemctl", ["--user", "start", SYSTEMD_SERVICE_NAME], this.env);
          }
        }
      }
      this.lastError = null;
    } catch (e) {
      this.lastError = e instanceof Error ? e.message : String(e);
    }
    this.emit();
  }

  /** Applies a mode or settings change immediately (like Adobe Creative Cloud background settings). */
  async updateConfig(patch: Partial<CloudServiceConfig>): Promise<CloudServiceStatus> {
    await this.ensureLoaded();
    const next = sanitizeConfig({ ...this.config, ...patch }, this.config);
    this.config = next;
    await this.saveConfig();
    this.lastError = null;

    try {
      if (next.mode === "system") {
        await this.stopAppChild();
        await this.installAndStartOsService();
        await this.waitForHealth(next.port, 3500);
      } else if (next.mode === "app") {
        await this.stopAndDisableOsService();
        await this.startAppChild();
      } else {
        await this.stopAppChild();
        await this.stopAndDisableOsService();
      }
    } catch (e) {
      this.lastError = e instanceof Error ? e.message : String(e);
    }

    this.emit();
    return this.getStatus();
  }

  async restart(): Promise<CloudServiceStatus> {
    await this.ensureLoaded();
    return this.updateConfig({});
  }

  async getStatus(): Promise<CloudServiceStatus> {
    await this.ensureLoaded();
    const [running, osState] = await Promise.all([
      this.probeHealth(this.config.port),
      this.inspectOsService(),
    ]);
    const hasChild = this.child !== null && this.child.exitCode === null;
    const managedBy: CloudServiceStatus["managedBy"] = !running
      ? "none"
      : hasChild
        ? "app"
        : osState.active
          ? "system"
          : "external";
    return {
      ...this.config,
      running,
      managedBy,
      systemServiceInstalled: osState.installed,
      systemServiceActive: osState.active,
      systemServiceSupported: osState.supported,
      url: `http://127.0.0.1:${this.config.port}`,
      pid: hasChild ? (this.child?.pid ?? null) : null,
      lastError: this.lastError,
    };
  }

  /** Requests a 6-digit pairing code from the running local `vector cloud` daemon over loopback. */
  async startLocalPairing(): Promise<ActivePairing> {
    await this.ensureLoaded();
    const token = await this.readToken();
    const r = await this.fetchFn(`http://127.0.0.1:${this.config.port}/api/cloud/pair/start`, {
      method: "POST",
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });
    if (!r.ok) {
      const err = (await r.json().catch(() => null)) as { detail?: string } | null;
      throw new Error(err?.detail ?? `no se pudo generar el código (HTTP ${r.status})`);
    }
    return (await r.json()) as ActivePairing;
  }

  /** Returns local cloud connection info when the standalone local daemon is reachable. */
  async getLocalBridge(): Promise<{ url: string; token?: string; startPairing(): Promise<ActivePairing> } | undefined> {
    await this.ensureLoaded();
    if (!(await this.probeHealth(this.config.port))) return undefined;
    const token = await this.readToken();
    return {
      url: `http://127.0.0.1:${this.config.port}`,
      ...(token !== undefined ? { token } : {}),
      startPairing: () => this.startLocalPairing(),
    };
  }

  /** Stops only the app-managed child process (leaves `"system"` background service running). */
  async dispose(): Promise<void> {
    await this.stopAppChild();
  }
}
