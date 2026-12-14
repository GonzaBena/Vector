import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("opentype.js under plain Node (as `vector serve` runs, through tsx)", () => {
  it("FontLibrary.add parses a font outside vitest's module transform", () => {
    const script = resolve(import.meta.dirname, "helpers/font-family-cli.ts");
    const r = spawnSync(process.execPath, ["--import", "tsx", script], {
      cwd: resolve(import.meta.dirname, ".."),
      encoding: "utf8",
      timeout: 30_000,
    });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toBe("Noto Sans");
  }, 40_000);
});
