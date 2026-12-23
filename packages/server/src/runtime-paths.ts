import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Finds the Vector repository/app root directory whether running from TypeScript sources
 * (`packages/server/src/...`) or a bundled JS artifact (`packages/server/dist/...`, `packages/desktop/dist/...`).
 */
export function resolveProjectDir(fromUrl: string = import.meta.url, env: NodeJS.ProcessEnv = process.env): string {
  if (env.VECTOR_PROJECT_DIR && env.VECTOR_PROJECT_DIR.trim() !== "") {
    return resolve(env.VECTOR_PROJECT_DIR.trim());
  }
  const start = dirname(fileURLToPath(fromUrl));
  // Repo root first: a built `packages/server/dist` must not make `packages/` look like the root.
  // The bundled-app layout (`<root>/server/dist/index.mjs`) is only the fallback.
  const markers = [
    (d: string) => existsSync(join(d, "pnpm-workspace.yaml")) || existsSync(join(d, ".agents", "skills", "vector", "SKILL.md")),
    (d: string) => existsSync(join(d, "server", "dist", "index.mjs")),
  ];
  for (const found of markers) {
    let dir = start;
    for (let i = 0; i < 8; i++) {
      if (found(dir)) return dir;
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  return resolve(dirname(fileURLToPath(fromUrl)), "../../..");
}

/** Resolves a bundled server asset (e.g. `icc/SWOP2006_Coated3v2.icc`) across source and bundled layouts. */
export function resolveServerAsset(relPath: string, fromUrl: string = import.meta.url, env: NodeJS.ProcessEnv = process.env): string {
  const fromDir = dirname(fileURLToPath(fromUrl));
  const candidates = [
    ...(env.VECTOR_SERVER_ASSETS_DIR ? [join(resolve(env.VECTOR_SERVER_ASSETS_DIR), relPath)] : []),
    join(fromDir, "assets", relPath),
    join(fromDir, "..", "assets", relPath),
    join(fromDir, "..", "..", "assets", relPath),
    join(resolveProjectDir(fromUrl, env), "packages", "server", "assets", relPath),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return candidates[candidates.length - 1]!;
}

/** Resolves `pty-helper.py` across source (`src/terminal/`) and bundled (`dist/`) layouts. */
export function resolvePtyHelperPath(fromUrl: string = import.meta.url, env: NodeJS.ProcessEnv = process.env): string {
  const fromDir = dirname(fileURLToPath(fromUrl));
  const candidates = [
    ...(env.VECTOR_PTY_HELPER ? [resolve(env.VECTOR_PTY_HELPER)] : []),
    join(fromDir, "pty-helper.py"),
    join(fromDir, "..", "src", "terminal", "pty-helper.py"),
    join(resolveProjectDir(fromUrl, env), "packages", "server", "src", "terminal", "pty-helper.py"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return candidates[0]!;
}
