import * as nodeFs from "node:fs/promises";

/** The file-system calls the server makes. Injectable so tests can simulate failures. */
export type FsFacade = {
  readFile(path: string): Promise<Uint8Array>;
  writeFile(path: string, data: Uint8Array): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  stat(path: string): Promise<{ mtimeMs: number; isDirectory(): boolean }>;
  unlink(path: string): Promise<void>;
};

export const nodeFsFacade: FsFacade = {
  readFile: (p) => nodeFs.readFile(p),
  writeFile: (p, d) => nodeFs.writeFile(p, d),
  rename: (a, b) => nodeFs.rename(a, b),
  stat: (p) => nodeFs.stat(p),
  unlink: (p) => nodeFs.unlink(p),
};

export function isEnoent(e: unknown): boolean {
  return typeof e === "object" && e !== null && (e as { code?: unknown }).code === "ENOENT";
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
 * Writes `<path>.tmp` then renames it over `path`, so `path` is either the old file or the
 * complete new one. On failure the `.tmp` is removed (best effort) and the error rethrown.
 */
export async function writeAtomic(fs: FsFacade, path: string, data: Uint8Array): Promise<void> {
  const tmp = `${path}.tmp`;
  try {
    await fs.writeFile(tmp, data);
    await fs.rename(tmp, path);
  } catch (e) {
    await removeIfExists(fs, tmp).catch(() => undefined);
    throw e;
  }
}
