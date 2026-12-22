import { VctError } from "./vct-error";

export const CURRENT_FORMAT_VERSION = 2;

/** Migrates a raw document from version n to n + 1. */
export type Migration = (raw: Record<string, unknown>) => Record<string, unknown>;

/**
 * v1 → v2: a document is a list of artboards. The page becomes the single artboard "Mesa 1" at
 * (0, 0); everything else (the layer tree, bleed, guides…) is untouched.
 */
const v1ToV2: Migration = (raw) => {
  const page = raw.page as { width?: unknown; height?: unknown } | undefined;
  if (!page || typeof page.width !== "number" || typeof page.height !== "number") {
    throw new VctError("INVALID_DOCUMENT", "document has no page size to migrate");
  }
  return {
    ...raw,
    formatVersion: 2,
    artboards: [{ id: "mesa-1", name: "Mesa 1", x: 0, y: 0, width: page.width, height: page.height }],
  };
};

export const MIGRATIONS: Record<number, Migration> = { 1: v1ToV2 };

export function migrate(
  raw: Record<string, unknown>,
  table: Record<number, Migration> = MIGRATIONS,
): Record<string, unknown> {
  let cur = raw;
  while (typeof cur.formatVersion === "number" && cur.formatVersion < CURRENT_FORMAT_VERSION) {
    const from = cur.formatVersion;
    const step = table[from];
    if (!step) throw new VctError("UNSUPPORTED_VERSION", `no migration from version ${from}`);
    try {
      cur = step(cur);
    } catch (e) {
      if (e instanceof VctError) throw e;
      throw new VctError("UNSUPPORTED_VERSION", e instanceof Error ? e.message : String(e));
    }
    if (typeof cur.formatVersion !== "number" || cur.formatVersion <= from) {
      throw new VctError("UNSUPPORTED_VERSION", `migration from version ${from} did not advance`);
    }
  }
  return cur;
}
