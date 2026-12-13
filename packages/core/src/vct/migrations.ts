import { VctError } from "./vct";

export const CURRENT_FORMAT_VERSION = 1;

/** Migrates a raw document from version n to n + 1. */
export type Migration = (raw: Record<string, unknown>) => Record<string, unknown>;

export const MIGRATIONS: Record<number, Migration> = {};

export function migrate(
  raw: Record<string, unknown>,
  table: Record<number, Migration> = MIGRATIONS,
): Record<string, unknown> {
  let cur = raw;
  while (typeof cur.formatVersion === "number" && cur.formatVersion < CURRENT_FORMAT_VERSION) {
    const from = cur.formatVersion;
    const step = table[from];
    if (!step) throw new VctError("UNSUPPORTED_VERSION", `no migration from version ${from}`);
    cur = step(cur);
    if (typeof cur.formatVersion !== "number" || cur.formatVersion <= from) {
      throw new VctError("UNSUPPORTED_VERSION", `migration from version ${from} did not advance`);
    }
  }
  return cur;
}
