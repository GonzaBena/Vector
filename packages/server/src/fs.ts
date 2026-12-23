import * as nodeFs from "node:fs/promises";

/** The file-system calls the server makes. Injectable so tests can simulate failures. */
export type FsFacade = {
  readFile(path: string): Promise<Uint8Array>;
  writeFile(path: string, data: Uint8Array): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  stat(path: string): Promise<{ mtimeMs: number; size: number; isDirectory(): boolean }>;
  unlink(path: string): Promise<void>;
  /** Hard link; fails with EEXIST if `to` exists. Used for exclusive creation. */
  link(existing: string, to: string): Promise<void>;
};

export const nodeFsFacade: FsFacade = {
  readFile: (p) => nodeFs.readFile(p),
  writeFile: (p, d) => nodeFs.writeFile(p, d),
  rename: (a, b) => nodeFs.rename(a, b),
  stat: (p) => nodeFs.stat(p),
  unlink: (p) => nodeFs.unlink(p),
  link: (a, b) => nodeFs.link(a, b),
};

function hasCode(e: unknown, code: string): boolean {
  return typeof e === "object" && e !== null && (e as { code?: unknown }).code === code;
}

export const isEnoent = (e: unknown): boolean => hasCode(e, "ENOENT");
export const isEexist = (e: unknown): boolean => hasCode(e, "EEXIST");

/** What a written file looked like: rename and link keep both, so the tmp's stat is the file's. */
export type DiskStamp = { mtimeMs: number; size: number };

/** Stat of a tmp just written, or undefined if it cannot be read (never fails the write). */
async function stampOf(fs: FsFacade, path: string): Promise<DiskStamp | undefined> {
  try {
    const st = await fs.stat(path);
    return { mtimeMs: st.mtimeMs, size: st.size };
  } catch {
    return undefined;
  }
}

/** A tmp name no other writer (another process, a concurrent export) will pick. */
export function uniqueTmp(path: string): string {
  return `${path}.${process.pid}.${Math.random().toString(36).slice(2, 10)}.tmp`;
}

/** Deletes `path`; a missing file is not an error. */
export async function removeIfExists(fs: FsFacade, path: string): Promise<void> {
  try {
    await fs.unlink(path);
  } catch (e) {
    if (!isEnoent(e)) throw e;
  }
}

/**
 * Writes `tmp` (default: a unique tmp next to `path`) then renames it over `path`, so `path` is
 * either the old file or the complete new one. On failure the tmp is removed (best effort) and the
 * error rethrown. Returns the file's stamp, taken from the tmp before the rename (no window in
 * which another writer's change could be mistaken for ours).
 */
export async function writeAtomic(
  fs: FsFacade,
  path: string,
  data: Uint8Array,
  tmp = uniqueTmp(path),
): Promise<DiskStamp | undefined> {
  await writeTmp(fs, tmp, data);
  const stamp = await stampOf(fs, tmp);
  await commitTmp(fs, tmp, path);
  return stamp;
}

/** First half of `writeAtomic`: on failure `tmp` is removed (best effort) and the error rethrown. */
export async function writeTmp(fs: FsFacade, tmp: string, data: Uint8Array): Promise<void> {
  try {
    await fs.writeFile(tmp, data);
  } catch (e) {
    await removeIfExists(fs, tmp).catch(() => undefined);
    throw e;
  }
}

/** Second half of `writeAtomic`: `tmp` becomes `path`, or is removed (best effort) and the error rethrown. */
export async function commitTmp(fs: FsFacade, tmp: string, path: string): Promise<void> {
  try {
    await fs.rename(tmp, path);
  } catch (e) {
    await removeIfExists(fs, tmp).catch(() => undefined);
    throw e;
  }
}

/** link() errors meaning "this filesystem cannot hard-link" (exFAT, FAT, some SMB/FUSE mounts). */
const LINK_UNSUPPORTED = new Set(["EPERM", "ENOTSUP", "EOPNOTSUPP", "EXDEV", "ENOSYS"]);

/**
 * Creates `path` with `data`, never overwriting: writes a unique tmp and hard-links it to `path`
 * (EEXIST if `path` exists). The tmp is unique so no other writer can write through the link,
 * and it is always removed. Returns the file's stamp, taken from the tmp before linking.
 */
export async function writeExclusive(fs: FsFacade, path: string, data: Uint8Array): Promise<DiskStamp | undefined> {
  const tmp = uniqueTmp(path);
  try {
    await fs.writeFile(tmp, data);
    const stamp = await stampOf(fs, tmp);
    try {
      await fs.link(tmp, path);
    } catch (e) {
      const code = (e as { code?: unknown } | null)?.code;
      if (typeof code !== "string" || !LINK_UNSUPPORTED.has(code)) throw e;
      // No hard links here: check, then rename. A file created between the check and the rename
      // would be overwritten; we accept that tiny race on these filesystems.
      let found = true;
      try {
        await fs.stat(path);
      } catch (se) {
        if (!isEnoent(se)) throw se;
        found = false;
      }
      if (found) throw Object.assign(new Error(`EEXIST: ${path} already exists`), { code: "EEXIST" });
      await fs.rename(tmp, path);
    }
    return stamp;
  } finally {
    await removeIfExists(fs, tmp).catch(() => undefined);
  }
}
