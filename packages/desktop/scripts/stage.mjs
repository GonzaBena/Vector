import { execFileSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const desktopDir = resolve(here, "..");
const repoRoot = resolve(desktopDir, "../..");
const stageDir = join(desktopDir, "stage");
const appDir = join(stageDir, "app");
const resDir = join(stageDir, "resources");
const buildDir = join(stageDir, "build");
const iconsDir = join(buildDir, "icons");

const desktopPkg = JSON.parse(readFileSync(join(desktopDir, "package.json"), "utf8"));

function requireBuilt(path, hint) {
  if (!existsSync(path)) {
    throw new Error(`Falta ${path}. Ejecutá \`${hint}\` antes de empaquetar.`);
  }
}

requireBuilt(join(desktopDir, "dist", "main.mjs"), "pnpm build");
requireBuilt(join(repoRoot, "packages", "server", "dist", "index.mjs"), "pnpm build");
requireBuilt(join(repoRoot, "packages", "server", "dist", "vct-worker.mjs"), "pnpm build");
requireBuilt(join(repoRoot, "packages", "mcp", "dist", "http.mjs"), "pnpm build");
requireBuilt(join(repoRoot, "packages", "editor", "dist", "index.html"), "pnpm build");

console.log("[stage] Limpiando carpeta de staging…");
rmSync(stageDir, { recursive: true, force: true });
mkdirSync(join(appDir, "dist"), { recursive: true });
mkdirSync(resDir, { recursive: true });
mkdirSync(iconsDir, { recursive: true });

// 1. Minimal Electron main/preload app payload (packed into app.asar).
writeFileSync(
  join(appDir, "package.json"),
  JSON.stringify(
    {
      name: "vector",
      productName: desktopPkg.productName ?? "Vector",
      desktopName: "Vector.desktop",
      version: desktopPkg.version,
      description: "Editor vectorial local-first con IA (MCP) y Vector Cloud",
      homepage: "https://github.com/GonzaBena/Vector",
      author: "Vector",
      type: "module",
      main: "./dist/main.mjs",
    },
    null,
    2,
  ) + "\n",
);
copyFileSync(join(desktopDir, "dist", "main.mjs"), join(appDir, "dist", "main.mjs"));
copyFileSync(join(desktopDir, "dist", "preload.cjs"), join(appDir, "dist", "preload.cjs"));

// 2. Editor static build (extraResources/editor).
cpSync(join(repoRoot, "packages", "editor", "dist"), join(resDir, "editor"), { recursive: true });

// 3. Server runtime bundle + assets + production node_modules (extraResources/server).
const serverStage = join(resDir, "server");
console.log("[stage] Desplegando dependencias de producción de @vector/server…");
execFileSync("pnpm", ["--filter", "@vector/server", "deploy", "--prod", "--legacy", serverStage], {
  cwd: repoRoot,
  stdio: "inherit",
  env: { ...process.env, CI: "true" },
});
// Remove source/test files from deployed server; keep compiled dist, assets, and node_modules.
for (const trim of ["src", "test", "build.mjs", "tsconfig.json", "vitest.config.ts"]) {
  rmSync(join(serverStage, trim), { recursive: true, force: true });
}
rmSync(join(serverStage, "node_modules", "@vector"), { recursive: true, force: true });
cpSync(join(repoRoot, "packages", "server", "dist"), join(serverStage, "dist"), { recursive: true });
cpSync(join(repoRoot, "packages", "server", "assets"), join(serverStage, "assets"), { recursive: true });

// 4. MCP HTTP/stdio runtime bundle + production node_modules (extraResources/mcp).
const mcpStage = join(resDir, "mcp");
console.log("[stage] Desplegando dependencias de producción de @vector/mcp…");
execFileSync("pnpm", ["--filter", "@vector/mcp", "deploy", "--prod", "--legacy", mcpStage], {
  cwd: repoRoot,
  stdio: "inherit",
  env: { ...process.env, CI: "true" },
});
for (const trim of ["src", "test", "build.mjs", "tsconfig.json", "vitest.config.ts"]) {
  rmSync(join(mcpStage, trim), { recursive: true, force: true });
}
rmSync(join(mcpStage, "node_modules", "@vector"), { recursive: true, force: true });
cpSync(join(repoRoot, "packages", "mcp", "dist"), join(mcpStage, "dist"), { recursive: true });

// 5. Optional bundled AI skill so 1-click MCP setup works inside packaged installs.
const skillSrc = join(repoRoot, ".agents", "skills", "vector");
if (existsSync(join(skillSrc, "SKILL.md"))) {
  cpSync(skillSrc, join(resDir, "skills", "vector"), { recursive: true });
}

// 6. Icons for runtime window/tray and electron-builder installers.
const pubDir = join(repoRoot, "packages", "editor", "public");
copyFileSync(join(pubDir, "icon-512.png"), join(resDir, "icon.png"));
copyFileSync(join(pubDir, "icon-192.png"), join(resDir, "tray-icon.png"));
copyFileSync(join(pubDir, "icon-512.png"), join(buildDir, "icon.png"));
copyFileSync(join(pubDir, "icon-512.png"), join(iconsDir, "512x512.png"));
copyFileSync(join(pubDir, "icon-192.png"), join(iconsDir, "192x192.png"));
if (existsSync(join(pubDir, "favicon.ico"))) {
  copyFileSync(join(pubDir, "favicon.ico"), join(buildDir, "icon.ico"));
}

console.log("[stage] Staging completo en", stageDir);
