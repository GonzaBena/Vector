import { realpath } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

/**
 * The path a document is keyed by: symlinks resolved. For a file that does not exist yet, its
 * directory is resolved and the name appended; if that fails too, `p` as given.
 */
export async function canonicalPath(p: string): Promise<string> {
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
