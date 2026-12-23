import { rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = dirname(fileURLToPath(import.meta.url));
const outdir = join(root, "dist");

rmSync(outdir, { recursive: true, force: true });

await Promise.all([
  build({
    entryPoints: [join(root, "src/main.ts")],
    outfile: join(outdir, "main.mjs"),
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node22",
    sourcemap: true,
    external: ["electron", "../../server/dist/index.mjs"],
  }),
  build({
    entryPoints: [join(root, "src/preload.ts")],
    outfile: join(outdir, "preload.cjs"),
    bundle: true,
    format: "cjs",
    platform: "node",
    target: "node22",
    sourcemap: true,
    external: ["electron"],
  }),
]);
