import { readFile, unlink, writeFile } from "node:fs/promises";
import { defaultIsPidAlive } from "./discovery";
import { isEexist, isEnoent } from "./fs";
import { VectorError } from "./protocol";

export type LockOptions = {
  pid?: number;
  isAlive?: (pid: number) => boolean;
};

export const docLockPath = (path: string): string => `${path}.lock`;

function parseLockPid(bytes: Uint8Array): number | null {
  try {
    const obj = JSON.parse(Buffer.from(bytes).toString("utf8")) as { pid?: unknown };
    if (typeof obj === "object" && obj !== null && typeof obj.pid === "number" && Number.isInteger(obj.pid) && obj.pid > 0) {
      return obj.pid;
    }
  } catch {
    // corrupt lock
  }
  return null;
}

/**
 * Acquires `<path>.lock` atomically (`O_CREAT | O_EXCL`, flag `wx`) for `pid` (default `process.pid`).
 * - If another live OS process holds the lock, throws `FILE_LOCKED`.
 * - If the lock belongs to the same PID (same process) or a dead PID / corrupt file, replaces it.
 */
export async function acquireDocLock(path: string, opts: LockOptions = {}): Promise<void> {
  const lock = docLockPath(path);
  const pid = opts.pid ?? process.pid;
  const isAlive = opts.isAlive ?? defaultIsPidAlive;
  const payload = Buffer.from(JSON.stringify({ pid, startedAt: new Date().toISOString() }) + "\n");

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await writeFile(lock, payload, { flag: "wx" });
      return;
    } catch (e) {
      if (!isEexist(e)) throw e;
      let existingPid: number | null = null;
      try {
        existingPid = parseLockPid(await readFile(lock));
      } catch (re) {
        if (isEnoent(re)) continue; // disappeared between create and read; retry
        throw re;
      }
      if (existingPid !== null && existingPid !== pid && isAlive(existingPid)) {
        throw new VectorError("FILE_LOCKED", `${path} está abierto en otro proceso (PID ${existingPid})`);
      }
      // Same process or dead/corrupt orphan lock: remove and retry once.
      await unlink(lock).catch((ue) => {
        if (!isEnoent(ue)) throw ue;
      });
    }
  }
  throw new VectorError("FILE_LOCKED", `${path} está siendo abierto por otro proceso`);
}

/** Releases `<path>.lock` only if it still belongs to `pid` (best-effort; never throws on ENOENT). */
export async function releaseDocLock(path: string, opts: Pick<LockOptions, "pid"> = {}): Promise<void> {
  const lock = docLockPath(path);
  const pid = opts.pid ?? process.pid;
  try {
    const existingPid = parseLockPid(await readFile(lock));
    if (existingPid !== null && existingPid !== pid) return;
  } catch (e) {
    if (isEnoent(e)) return;
  }
  await unlink(lock).catch(() => undefined);
}
