import type { IncomingMessage, ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { detectTailscaleUser } from "./cloud/pairing";
import { startCloudServer } from "./cloud/daemon";
import { CloudStorage } from "./cloud/storage";
import { CloudSyncManager } from "./cloud/sync";
import { hubDiscoveryPath, removeHubDiscovery, writeHubDiscovery } from "./discovery";
import { EffectPresetStore } from "./effect-presets";
import { SystemFonts } from "./fonts/system";
import { isLoopbackHost, startServer } from "./hub";
import { Workspace } from "./workspace";

export const DEFAULT_PORT = 7431;
export const DEFAULT_HOST = "127.0.0.1";

const USAGE =
  "uso: vector <serve|cloud> [--port N] [--host IP] [--allowed-host HOST] [--editor-dir DIR] [--cloud-dir DIR] [--cloud-token TOKEN | --cloud-token-file FILE] [--cloud-tailscale-user EMAIL]";
// Without --editor-dir, packages/editor/dist is served when it exists (see defaultEditorDir).

export type ServeArgs = {
  port: number;
  host: string;
  allowedHosts: string[];
  editorDir?: string;
  cloudDir?: string;
  cloudToken?: string;
  cloudTokenFile?: string;
  cloudTailscaleUser?: string;
};

export type CloudArgs = {
  port: number;
  host: string;
  allowedHosts: string[];
  cloudDir: string;
  cloudToken?: string;
  cloudTokenFile?: string;
  cloudTailscaleUser?: string;
};

function parsePort(value: string | undefined): number {
  const n = Number(value);
  if (value === undefined || value.trim() === "" || !Number.isInteger(n) || n < 0 || n > 65535) {
    throw new Error(`puerto inválido: ${String(value)}`);
  }
  return n;
}

function splitList(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s !== "");
}

/** Parses `serve` flags and `VECTOR_*` environment variables. */
export function parseArgs(argv: string[], env: NodeJS.ProcessEnv = process.env): ServeArgs {
  const [command, ...rest] = argv;
  if (command !== "serve") throw new Error(USAGE);
  const args: ServeArgs = {
    port: env.VECTOR_PORT === undefined ? DEFAULT_PORT : parsePort(env.VECTOR_PORT),
    host: env.VECTOR_HOST && env.VECTOR_HOST.trim() !== "" ? env.VECTOR_HOST.trim() : DEFAULT_HOST,
    allowedHosts: splitList(env.VECTOR_ALLOWED_HOSTS),
    ...(env.VECTOR_CLOUD_DIR && env.VECTOR_CLOUD_DIR.trim() !== "" ? { cloudDir: resolve(env.VECTOR_CLOUD_DIR.trim()) } : {}),
    ...(env.VECTOR_CLOUD_TOKEN && env.VECTOR_CLOUD_TOKEN.trim() !== "" ? { cloudToken: env.VECTOR_CLOUD_TOKEN.trim() } : {}),
    ...(env.VECTOR_CLOUD_TOKEN_FILE && env.VECTOR_CLOUD_TOKEN_FILE.trim() !== ""
      ? { cloudTokenFile: resolve(env.VECTOR_CLOUD_TOKEN_FILE.trim()) }
      : {}),
    ...(env.VECTOR_CLOUD_TAILSCALE_USER && env.VECTOR_CLOUD_TAILSCALE_USER.trim() !== ""
      ? { cloudTailscaleUser: env.VECTOR_CLOUD_TAILSCALE_USER.trim() }
      : {}),
  };

  let cliToken = false;
  let cliTokenFile = false;
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i];
    const value = rest[i + 1];
    if (flag === "--port") args.port = parsePort(value);
    else if (flag === "--host" && value !== undefined && value.trim() !== "") args.host = value.trim();
    else if (flag === "--allowed-host" && value !== undefined && value.trim() !== "") args.allowedHosts.push(value.trim());
    else if (flag === "--editor-dir" && value !== undefined) args.editorDir = resolve(value);
    else if (flag === "--cloud-dir" && value !== undefined && value.trim() !== "") args.cloudDir = resolve(value);
    else if (flag === "--cloud-token" && value !== undefined && value.trim() !== "") {
      args.cloudToken = value.trim();
      delete args.cloudTokenFile;
      cliToken = true;
    } else if (flag === "--cloud-token-file" && value !== undefined && value.trim() !== "") {
      args.cloudTokenFile = resolve(value);
      delete args.cloudToken;
      cliTokenFile = true;
    } else if (flag === "--cloud-tailscale-user" && value !== undefined && value.trim() !== "") {
      args.cloudTailscaleUser = value.trim();
    } else throw new Error(USAGE);
    i++;
  }

  if (cliToken && cliTokenFile) {
    throw new Error("usá solo uno de --cloud-token o --cloud-token-file");
  }
  if (!isLoopbackHost(args.host)) {
    if (args.cloudDir === undefined) {
      throw new Error("--host fuera de localhost requiere --cloud-dir (el editor local siempre queda solo en 127.0.0.1)");
    }
    if (args.cloudToken === undefined && args.cloudTokenFile === undefined) {
      throw new Error("--host fuera de localhost requiere --cloud-token o --cloud-token-file");
    }
  }
  return args;
}

/** Parses `vector cloud` flags and `VECTOR_CLOUD_*` environment variables for the standalone cloud daemon. */
export function parseCloudArgs(argv: string[], env: NodeJS.ProcessEnv = process.env): CloudArgs {
  const [command, ...rest] = argv;
  if (command !== "cloud") throw new Error(USAGE);
  const args: CloudArgs = {
    port:
      env.VECTOR_CLOUD_PORT !== undefined
        ? parsePort(env.VECTOR_CLOUD_PORT)
        : env.VECTOR_PORT !== undefined
          ? parsePort(env.VECTOR_PORT)
          : DEFAULT_PORT,
    host:
      env.VECTOR_CLOUD_HOST && env.VECTOR_CLOUD_HOST.trim() !== ""
        ? env.VECTOR_CLOUD_HOST.trim()
        : "0.0.0.0",
    allowedHosts: splitList(env.VECTOR_ALLOWED_HOSTS),
    cloudDir:
      env.VECTOR_CLOUD_DIR && env.VECTOR_CLOUD_DIR.trim() !== ""
        ? resolve(env.VECTOR_CLOUD_DIR.trim())
        : join(homedir(), "VectorCloud"),
    ...(env.VECTOR_CLOUD_TOKEN && env.VECTOR_CLOUD_TOKEN.trim() !== "" ? { cloudToken: env.VECTOR_CLOUD_TOKEN.trim() } : {}),
    ...(env.VECTOR_CLOUD_TOKEN_FILE && env.VECTOR_CLOUD_TOKEN_FILE.trim() !== ""
      ? { cloudTokenFile: resolve(env.VECTOR_CLOUD_TOKEN_FILE.trim()) }
      : {}),
    ...(env.VECTOR_CLOUD_TAILSCALE_USER && env.VECTOR_CLOUD_TAILSCALE_USER.trim() !== ""
      ? { cloudTailscaleUser: env.VECTOR_CLOUD_TAILSCALE_USER.trim() }
      : {}),
  };

  let cliToken = false;
  let cliTokenFile = false;
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i];
    const value = rest[i + 1];
    if (flag === "--port") args.port = parsePort(value);
    else if (flag === "--host" && value !== undefined && value.trim() !== "") args.host = value.trim();
    else if (flag === "--allowed-host" && value !== undefined && value.trim() !== "") args.allowedHosts.push(value.trim());
    else if (flag === "--cloud-dir" && value !== undefined && value.trim() !== "") args.cloudDir = resolve(value);
    else if (flag === "--cloud-token" && value !== undefined && value.trim() !== "") {
      args.cloudToken = value.trim();
      delete args.cloudTokenFile;
      cliToken = true;
    } else if (flag === "--cloud-token-file" && value !== undefined && value.trim() !== "") {
      args.cloudTokenFile = resolve(value);
      delete args.cloudToken;
      cliTokenFile = true;
    } else if (flag === "--cloud-tailscale-user" && value !== undefined && value.trim() !== "") {
      args.cloudTailscaleUser = value.trim();
    } else throw new Error(USAGE);
    i++;
  }

  if (cliToken && cliTokenFile) {
    throw new Error("usá solo uno de --cloud-token o --cloud-token-file");
  }
  return args;
}

/** The built editor next to this package (`packages/editor/dist`), if `pnpm editor:build` made it. */
export function defaultEditorDir(dir: string = fileURLToPath(new URL("../../editor/dist", import.meta.url))): string | undefined {
  return existsSync(join(dir, "index.html")) ? dir : undefined;
}

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e)).trim();

/** One clean line on stderr, exit 1. */
function fail(detail: string): never {
  process.stderr.write(`no se pudo iniciar el servidor: ${detail.replace(/\s*\n\s*/g, " ")}\n`);
  process.exit(1);
}

function defaultCloudTokenFile(env: NodeJS.ProcessEnv = process.env): string {
  const base = env.XDG_CONFIG_HOME && env.XDG_CONFIG_HOME.trim() !== "" ? env.XDG_CONFIG_HOME : join(homedir(), ".config");
  return join(base, "vector", "cloud.token");
}

async function resolveCloudToken(
  args: Pick<ServeArgs, "cloudDir" | "cloudToken" | "cloudTokenFile">,
): Promise<string | undefined> {
  if (args.cloudToken !== undefined) return args.cloudToken;
  if (args.cloudTokenFile !== undefined) {
    let raw: string;
    try {
      raw = (await readFile(args.cloudTokenFile, "utf8")).trim();
    } catch (e) {
      fail(`no se pudo leer --cloud-token-file (${args.cloudTokenFile}): ${message(e)}`);
    }
    if (raw === "") fail(`--cloud-token-file (${args.cloudTokenFile}) está vacío`);
    return raw;
  }
  if (args.cloudDir === undefined) return undefined;
  // Auto-load or auto-generate `~/.config/vector/cloud.token` (chmod 600) so the user never has to create one manually.
  const tokenFile = defaultCloudTokenFile();
  try {
    const existing = (await readFile(tokenFile, "utf8")).trim();
    if (existing !== "") return existing;
  } catch {
    // create fresh token below
  }
  const generated = randomBytes(32).toString("hex");
  await mkdir(dirname(tokenFile), { recursive: true });
  await writeFile(tokenFile, `${generated}\n`, { mode: 0o600 });
  await chmod(tokenFile, 0o600).catch(() => undefined);
  return generated;
}

async function loadCloudMcpHandler(
  workspace: Workspace,
  storage: CloudStorage,
): Promise<((req: IncomingMessage, res: ServerResponse) => Promise<void>) | undefined> {
  for (const rel of ["../../mcp/dist/http.mjs", "../../mcp/src/http.ts"]) {
    try {
      const modUrl = new URL(rel, import.meta.url).href;
      const mod = (await import(modUrl)) as {
        createCloudMcpHandler?: (opts: {
          workspace: Workspace;
          storage: CloudStorage;
        }) => (req: IncomingMessage, res: ServerResponse) => Promise<void>;
      };
      if (mod.createCloudMcpHandler) return mod.createCloudMcpHandler({ workspace, storage });
    } catch {
      // try next candidate
    }
  }
  return undefined;
}

async function runCloudDaemon(argv: string[]): Promise<void> {
  let args: CloudArgs;
  try {
    args = parseCloudArgs(argv);
  } catch (e) {
    process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
    process.exit(2);
  }

  const cloudToken = await resolveCloudToken(args);
  const tailscaleUser = args.cloudTailscaleUser ?? (await detectTailscaleUser().catch(() => undefined));
  const storage = new CloudStorage(args.cloudDir);
  await mkdir(args.cloudDir, { recursive: true }).catch(() => undefined);

  let server: Awaited<ReturnType<typeof startCloudServer>>;
  try {
    server = await startCloudServer({
      port: args.port,
      host: args.host,
      allowedHosts: args.allowedHosts,
      storage,
      ...(cloudToken !== undefined ? { token: cloudToken } : {}),
      ...(tailscaleUser !== undefined ? { tailscaleUser } : {}),
      loadMcpHandler: async () => {
        const systemFonts = SystemFonts.createDeferred({
          onWarn: (msg) => process.stderr.write(`aviso: ${msg}\n`),
        });
        const workspace = new Workspace({ systemFonts });
        const handler = await loadCloudMcpHandler(workspace, storage);
        if (!handler) {
          await workspace.closeAll().catch(() => undefined);
          return undefined;
        }
        return {
          handler,
          close: () => workspace.closeAll(),
        };
      },
    });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EADDRINUSE") {
      process.stderr.write(`el puerto ${args.port} ya está en uso; ¿ya hay un \`vector cloud\` corriendo?\n`);
      process.exit(1);
    }
    fail(message(e));
  }

  process.stdout.write(`Vector Cloud en ${server.url} (nube: ${storage.rootDir}, bind: ${server.host}:${server.port})\n`);

  let stopping = false;
  const stop = () => {
    if (stopping) {
      process.stderr.write("cierre forzado\n");
      process.exit(1);
    }
    stopping = true;
    server.close().then(
      () => process.exit(0),
      (e: unknown) => {
        process.stderr.write(`error al cerrar: ${e instanceof Error ? e.message : String(e)}\n`);
        process.exit(1);
      },
    );
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  // The terminal was closed: the last autosave may not be written yet.
  process.on("SIGHUP", stop);
}

export async function main(argv: string[]): Promise<void> {
  if (argv[0] === "cloud") {
    return runCloudDaemon(argv);
  }
  let args: ServeArgs;
  try {
    args = parseArgs(argv);
  } catch (e) {
    process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
    process.exit(2);
  }

  const cloudToken = await resolveCloudToken(args);
  const tailscaleUser =
    args.cloudDir !== undefined ? (args.cloudTailscaleUser ?? (await detectTailscaleUser().catch(() => undefined))) : undefined;

  let systemFonts: SystemFonts;
  try {
    systemFonts = await SystemFonts.load({
      onWarn: (msg) => process.stderr.write(`aviso: ${msg}\n`),
    });
  } catch (e) {
    fail(`no se pudieron leer las fuentes del sistema: ${message(e)}`);
  }
  const workspace = new Workspace({ systemFonts });
  const effectPresets = new EffectPresetStore();
  const cloudSync = new CloudSyncManager({ systemFonts, effectPresets });
  let cloud:
    | {
        storage: CloudStorage;
        token?: string;
        tailscaleUser?: string;
        mcpHandler?: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
      }
    | undefined;
  if (args.cloudDir !== undefined) {
    const storage = new CloudStorage(args.cloudDir);
    const mcpHandler = await loadCloudMcpHandler(workspace, storage);
    cloud = {
      storage,
      ...(cloudToken !== undefined ? { token: cloudToken } : {}),
      ...(tailscaleUser !== undefined ? { tailscaleUser } : {}),
      ...(mcpHandler !== undefined ? { mcpHandler } : {}),
    };
  }
  const editorDir = args.editorDir ?? defaultEditorDir();
  const hubFile = hubDiscoveryPath();
  let server: Awaited<ReturnType<typeof startServer>>;
  try {
    server = await startServer({
      port: args.port,
      host: args.host,
      allowedHosts: args.allowedHosts,
      workspace,
      cloudSync,
      effectPresets,
      hubFile,
      ...(editorDir === undefined ? {} : { editorDir }),
      ...(cloud === undefined ? {} : { cloud }),
    });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EADDRINUSE") {
      process.stderr.write(`el puerto ${args.port} ya está en uso; ¿ya hay un \`vector serve\` corriendo?\n`);
      process.exit(1);
    }
    fail(message(e));
  }
  cloudSync.start();
  await writeHubDiscovery(server.port, { file: hubFile }).catch(() => undefined);

  if (cloud !== undefined) {
    process.stdout.write(`Vector en ${server.url} (nube: ${cloud.storage.rootDir}, bind: ${server.host}:${server.port})\n`);
  } else {
    process.stdout.write(`Vector en ${server.url}\n`);
  }

  let stopping = false;
  const stop = () => {
    if (stopping) {
      // A second signal while closing: give up waiting.
      process.stderr.write("cierre forzado\n");
      process.exit(1);
    }
    stopping = true;
    cloudSync.stop();
    server
      .close()
      .finally(() => removeHubDiscovery({ file: hubFile }))
      .then(
        () => process.exit(0),
        (e: unknown) => {
          process.stderr.write(`error al cerrar: ${e instanceof Error ? e.message : String(e)}\n`);
          process.exit(1);
        },
      );
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  // The terminal was closed: the last autosave may not be written yet.
  process.on("SIGHUP", stop);
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // Anything main did not catch still ends as one clean line, never an unhandled rejection.
  main(process.argv.slice(2)).catch((e: unknown) => fail(message(e)));
}
