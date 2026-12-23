import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { resolveProjectDir } from "../src/runtime-paths";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
const touch = (file: string) => {
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, "");
};
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "vector-paths-"));
  dirs.push(d);
  return d;
};

describe("resolveProjectDir", () => {
  it("finds the repo root even when packages/server/dist is built", () => {
    const root = tmp();
    touch(join(root, "pnpm-workspace.yaml"));
    touch(join(root, "packages", "server", "dist", "index.mjs"));
    mkdirSync(join(root, "packages", "server", "src", "terminal"), { recursive: true });
    const from = pathToFileURL(join(root, "packages", "server", "src", "terminal", "x.ts")).href;
    expect(resolveProjectDir(from, {})).toBe(root);
  });

  it("falls back to the bundled-app layout, and honours VECTOR_PROJECT_DIR", () => {
    const app = tmp();
    touch(join(app, "server", "dist", "index.mjs"));
    mkdirSync(join(app, "server", "dist", "sub"), { recursive: true });
    const from = pathToFileURL(join(app, "server", "dist", "sub", "x.js")).href;
    expect(resolveProjectDir(from, {})).toBe(app);
    expect(resolveProjectDir(from, { VECTOR_PROJECT_DIR: "/opt/vector" })).toBe("/opt/vector");
  });
});
