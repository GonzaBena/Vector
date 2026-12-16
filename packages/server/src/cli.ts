import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { CloudStorage } from "./cloud/storage";
import { CloudSyncManager } from "./cloud/sync";
import { hubDiscoveryPath, removeHubDiscovery, writeHubDiscovery } from "./discovery";
import { SystemFonts } from "./fonts/system";
import { isLoopbackHost, startServer } from "./hub";
import { Workspace } from "./workspace";

export const DEFAULT_PORT = 7431;
export const DEFAULT_HOST = "127.0.0.1";

const USAGE =
  "uso: vector serve [--port N] [--host IP] [--allowed-host HOST] [--editor-dir DIR] [--cloud-dir DIR] [--cloud-token TOKEN | --cloud-token-file FILE]";
// Without --editor-dir, packages/editor/dist is served when it exists (see defaultEditorDir).

export type ServeArgs = {
  port: number;
  host: string;
  allowedHosts: string[];
  editorDir?: string;
  cloudDir?: string;
  cloudToken?: string;
  cloudTokenFile?: string;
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

async function resolveCloudToken(args: ServeArgs): Promise<string | undefined> {
  if (args.cloudToken !== undefined) return args.cloudToken;
  if (args.cloudTokenFile === undefined) return undefined;
  let raw: string;
  try {
    raw = (await readFile(args.cloudTokenFile, "utf8")).trim();
  } catch (e) {
    fail(`no se pudo leer --cloud-token-file (${args.cloudTokenFile}): ${message(e)}`);
  }
  if (raw === "") fail(`--cloud-token-file (${args.cloudTokenFile}) está vacío`);
  return raw;
}

export async function main(argv: string[]): Promise<void> {
  let args: ServeArgs;
  try {
    args = parseArgs(argv);
  } catch (e) {
    process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
    process.exit(2);
  }

  const cloudToken = await resolveCloudToken(args);
  const cloud = args.cloudDir !== undefined ? { storage: new CloudStorage(args.cloudDir), ...(cloudToken !== undefined ? { token: cloudToken } : {}) } : undefined;

  let systemFonts: SystemFonts;
  try {
    systemFonts = await SystemFonts.load({
      onWarn: (msg) => process.stderr.write(`aviso: ${msg}\n`),
    });
  } catch (e) {
    fail(`no se pudieron leer las fuentes del sistema: ${message(e)}`);
  }
  const workspace = new Workspace({ systemFonts });
  const cloudSync = new CloudSyncManager({ systemFonts });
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
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // Anything main did not catch still ends as one clean line, never an unhandled rejection.
  main(process.argv.slice(2)).catch((e: unknown) => fail(message(e)));
}
