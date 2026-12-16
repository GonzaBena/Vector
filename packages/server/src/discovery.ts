import { mkdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { isEnoent, nodeFsFacade, removeIfExists, uniqueTmp, writeAtomic } from "./fs";

export type HubDiscovery = { pid: number; port: number };

export function defaultIsPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // EPERM means the process exists (owned by another user); ESRCH means dead.
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Location of `hub.json`: `$VECTOR_HUB_FILE` if set, else `$XDG_RUNTIME_DIR/vector/hub.json`,
 * else `$XDG_CONFIG_HOME/vector/hub.json` (or `~/.config/vector/hub.json`).
 */
export function hubDiscoveryPath(env: NodeJS.ProcessEnv = process.env): string {
  if (env.VECTOR_HUB_FILE && env.VECTOR_HUB_FILE.trim() !== "") return env.VECTOR_HUB_FILE;
  if (env.XDG_RUNTIME_DIR && env.XDG_RUNTIME_DIR.trim() !== "") {
    return join(env.XDG_RUNTIME_DIR, "vector", "hub.json");
  }
  const cfg = env.XDG_CONFIG_HOME && env.XDG_CONFIG_HOME.trim() !== "" ? env.XDG_CONFIG_HOME : join(homedir(), ".config");
  return join(cfg, "vector", "hub.json");
}

function parseDiscovery(raw: string): HubDiscovery | null {
  try {
    const obj = JSON.parse(raw) as { pid?: unknown; port?: unknown };
    if (
      typeof obj === "object" &&
      obj !== null &&
      typeof obj.pid === "number" &&
      Number.isInteger(obj.pid) &&
      obj.pid > 0 &&
      typeof obj.port === "number" &&
      Number.isInteger(obj.port) &&
      obj.port > 0 &&
      obj.port <= 65535
    ) {
      return { pid: obj.pid, port: obj.port };
    }
  } catch {
    // corrupt file
  }
  return null;
}

export async function writeHubDiscovery(
  port: number,
  opts: { file?: string; pid?: number } = {},
): Promise<string> {
  const file = opts.file ?? hubDiscoveryPath();
  const pid = opts.pid ?? process.pid;
  await mkdir(dirname(file), { recursive: true });
  const payload = Buffer.from(JSON.stringify({ pid, port, startedAt: new Date().toISOString() }) + "\n");
  await writeAtomic(nodeFsFacade, file, payload, uniqueTmp(file));
  return file;
}

/**
 * Reads `hub.json` and verifies the recorded PID is still alive. If the file is missing, corrupt,
 * or belongs to a dead PID, cleans up stale files and returns `null`.
 */
export async function readHubDiscovery(
  opts: { file?: string; isAlive?: (pid: number) => boolean } = {},
): Promise<HubDiscovery | null> {
  const file = opts.file ?? hubDiscoveryPath();
  const isAlive = opts.isAlive ?? defaultIsPidAlive;
  let raw: string;
  try {
    raw = await readFile(file, "utf8");
  } catch (e) {
    if (isEnoent(e)) return null;
    return null;
  }
  const info = parseDiscovery(raw);
  if (info === null || !isAlive(info.pid)) {
    await removeIfExists(nodeFsFacade, file).catch(() => undefined);
    return null;
  }
  return info;
}

/** Removes `hub.json` only if it still belongs to `pid` (default `process.pid`). */
export async function removeHubDiscovery(opts: { file?: string; pid?: number } = {}): Promise<void> {
  const file = opts.file ?? hubDiscoveryPath();
  const pid = opts.pid ?? process.pid;
  try {
    const raw = await readFile(file, "utf8");
    const info = parseDiscovery(raw);
    if (info !== null && info.pid !== pid) return;
  } catch (e) {
    if (isEnoent(e)) return;
  }
  await removeIfExists(nodeFsFacade, file).catch(() => undefined);
}
