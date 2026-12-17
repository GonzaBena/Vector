import { realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";

export const UNTITLED_PREFIX = "untitled:";
const UNTITLED_RE = /^untitled:[A-Za-z0-9_-]{1,64}$/;

/** True for an in-memory (not yet saved to disk) session key such as `untitled:abc123`. */
export function isUntitledPath(p: string): boolean {
  return UNTITLED_RE.test(p);
}

/** True for an absolute filesystem `.vct` or `.vctt` path. */
export function isDiskVctPath(p: string): boolean {
  return isAbsolute(p) && /\.vctt?$/i.test(p);
}

/** True for any valid document session key (disk `.vct`/`.vctt` or in-RAM `untitled:<id>`). */
export function isDocPath(p: string): boolean {
  return isDiskVctPath(p) || isUntitledPath(p);
}

/**
 * The path a document is keyed by: symlinks resolved. For a file that does not exist yet, its
 * directory is resolved and the name appended; if that fails too, `p` as given. Virtual in-RAM
 * keys (`untitled:<id>`) are returned unchanged.
 */
export async function canonicalPath(p: string): Promise<string> {
  if (isUntitledPath(p)) return p;
  try {
    return await realpath(p);
  } catch {
    // not there (yet)
  }
  try {
    return join(await realpath(dirname(p)), basename(p));
  } catch {
    return p;
  }
}
