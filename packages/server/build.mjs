import { copyFileSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = dirname(fileURLToPath(import.meta.url));
const outdir = join(root, "dist");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const directDeps = Object.keys(pkg.dependencies ?? {}).filter((d) => !d.startsWith("@vector/"));

/**
 * Bundles `@vector/*` and pure-JS transitive deps (like `fflate`/`opentype.js` from `@vector/core`)
 * while keeping direct npm/native packages external so pnpm's strict node_modules resolves every import.
 */
const externalDirectDepsPlugin = {
  name: "external-direct-deps",
  setup(b) {
    b.onResolve({ filter: /^[^./]/ }, (args) => {
      if (args.path.startsWith("node:")) return { path: args.path, external: true };
      const isDirect = directDeps.some((dep) => args.path === dep || args.path.startsWith(`${dep}/`));
      if (isDirect) return { path: args.path, external: true };
      return null;
    });
  },
};

rmSync(outdir, { recursive: true, force: true });

await build({
  entryPoints: {
    cli: join(root, "src/cli.ts"),
    index: join(root, "src/index.ts"),
    "vct-worker": join(root, "src/vct-worker.ts"),
  },
  outdir,
  bundle: true,
  splitting: true,
  format: "esm",
  platform: "node",
  target: "node22",
  sourcemap: true,
  outExtension: { ".js": ".mjs" },
  chunkNames: "chunk-[name]-[hash]",
  banner: {
    js: 'import { createRequire as __vectorCreateRequire } from "node:module"; const require = __vectorCreateRequire(import.meta.url);',
  },
  plugins: [externalDirectDepsPlugin],
});

copyFileSync(join(root, "src/terminal/pty-helper.py"), join(outdir, "pty-helper.py"));
