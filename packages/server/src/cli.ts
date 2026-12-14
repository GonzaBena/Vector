import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { SystemFonts } from "./fonts/system";
import { startServer } from "./hub";
import { Workspace } from "./workspace";

export const DEFAULT_PORT = 7431;

const USAGE = "uso: vector serve [--port N] [--editor-dir DIR]";

export type ServeArgs = { port: number; editorDir?: string };

function parsePort(value: string | undefined): number {
  const n = Number(value);
  if (value === undefined || value.trim() === "" || !Number.isInteger(n) || n < 0 || n > 65535) {
    throw new Error(`puerto inválido: ${String(value)}`);
  }
  return n;
}

/** Parses `serve [--port N] [--editor-dir DIR]`. The default port is $VECTOR_PORT, else 7431. */
export function parseArgs(argv: string[], env: NodeJS.ProcessEnv = process.env): ServeArgs {
  const [command, ...rest] = argv;
  if (command !== "serve") throw new Error(USAGE);
  const args: ServeArgs = { port: env.VECTOR_PORT === undefined ? DEFAULT_PORT : parsePort(env.VECTOR_PORT) };
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i];
    const value = rest[i + 1];
    if (flag === "--port") args.port = parsePort(value);
    else if (flag === "--editor-dir" && value !== undefined) args.editorDir = resolve(value);
    else throw new Error(USAGE);
    i++;
  }
  return args;
}

export async function main(argv: string[]): Promise<void> {
  let args: ServeArgs;
  try {
    args = parseArgs(argv);
  } catch (e) {
    process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
    process.exit(2);
  }

  const systemFonts = await SystemFonts.load();
  const workspace = new Workspace({ systemFonts });
  let server: Awaited<ReturnType<typeof startServer>>;
  try {
    server = await startServer({
      port: args.port,
      workspace,
      ...(args.editorDir === undefined ? {} : { editorDir: args.editorDir }),
    });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EADDRINUSE") {
      process.stderr.write(`el puerto ${args.port} ya está en uso; ¿ya hay un \`vector serve\` corriendo?\n`);
    } else {
      process.stderr.write(`no se pudo iniciar el servidor: ${e instanceof Error ? e.message : String(e)}\n`);
    }
    process.exit(1);
  }

  process.stdout.write(`Vector en ${server.url}\n`);

  let stopping = false;
  const stop = () => {
    if (stopping) {
      // A second signal while closing: give up waiting.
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
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main(process.argv.slice(2));
}
