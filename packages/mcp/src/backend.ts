import { WebSocket } from "ws";
import {
  SystemFonts,
  VectorError,
  Workspace,
  type Operation,
  type OperationResult,
} from "@vector/server";

export interface Backend {
  kind: "hub" | "local";
  send(op: Operation): Promise<OperationResult>;
  close(): Promise<void>;
}

/** Runs operations in an in-process Workspace (no hub running). */
export class LocalBackend implements Backend {
  readonly kind = "local" as const;
  constructor(private readonly workspace: Workspace) {}

  send(op: Operation): Promise<OperationResult> {
    return this.workspace.handle(op);
  }

  openPaths(): string[] {
    return this.workspace.openPaths();
  }

  /** Closes every document, keeping the autosaves. */
  close(): Promise<void> {
    return this.workspace.closeAll();
  }
}

type Pending = {
  ws: WebSocket;
  resolve: (r: OperationResult) => void;
  reject: (e: VectorError) => void;
  timer: NodeJS.Timeout;
};

const REQUEST_TIMEOUT_MS = 15_000;
/** Operations that render, read big files or write: they may legitimately take long. */
const LONG_REQUEST_TIMEOUT_MS = 120_000;
const LONG_OPS = new Set<Operation["op"]>(["export", "renderPreview", "importPdf", "importImage", "save"]);

/** How long the HubBackend waits for the hub's answer to `op`. */
export function requestTimeoutMs(
  op: Operation,
  opts: { timeoutMs?: number; longTimeoutMs?: number } = {},
): number {
  return LONG_OPS.has(op.op) ? (opts.longTimeoutMs ?? LONG_REQUEST_TIMEOUT_MS) : (opts.timeoutMs ?? REQUEST_TIMEOUT_MS);
}

const fmtMs = (ms: number) => (ms % 1000 === 0 ? `${ms / 1000} s` : `${ms} ms`);

/**
 * Talks to the local hub over WebSocket. Never falls back to a local workspace (the hub's Workspace
 * is the authority over open documents). Its own failures (cannot connect, connection lost, no
 * answer) are HUB_UNAVAILABLE; every other code comes from the hub's responses.
 */
export class HubBackend implements Backend {
  readonly kind = "hub" as const;
  private ws: WebSocket | undefined;
  private connecting: Promise<WebSocket> | undefined;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private closed = false;

  constructor(
    private readonly url: string,
    private readonly opts: { timeoutMs?: number; longTimeoutMs?: number } = {},
  ) {}

  private connect(): Promise<WebSocket> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.url);
      const fail = () => reject(new VectorError("HUB_UNAVAILABLE", "no se pudo conectar con el hub"));
      ws.once("error", fail);
      ws.once("open", () => {
        ws.off("error", fail);
        ws.on("error", () => undefined); // 'close' follows and rejects the pending requests
        if (this.closed) {
          ws.close();
          return fail();
        }
        this.ws = ws;
        ws.send(JSON.stringify({ type: "hello", role: "mcp" }));
        resolve(ws);
      });
      // Events from a socket that is no longer current only affect that socket's own requests.
      ws.on("message", (data) => this.onMessage(ws, data.toString()));
      ws.on("close", () => {
        if (this.ws === ws) this.ws = undefined;
        this.rejectAll(ws, new VectorError("HUB_UNAVAILABLE", "se perdió la conexión con el hub"));
        fail();
      });
    });
  }

  private async socket(): Promise<WebSocket> {
    if (this.closed) throw new VectorError("HUB_UNAVAILABLE", "el backend está cerrado");
    if (this.ws && this.ws.readyState === WebSocket.OPEN) return this.ws;
    if (this.ws) {
      this.ws.terminate(); // replaced socket
      this.ws = undefined;
    }
    // One in-flight connect shared by parallel sends; its failure is returned as is.
    this.connecting ??= this.connect().finally(() => {
      this.connecting = undefined;
    });
    return this.connecting;
  }

  private onMessage(ws: WebSocket, raw: string): void {
    let msg: { type?: string; id?: number; ok?: boolean; result?: OperationResult; error?: { code?: string; detail?: string } };
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (msg.type !== "response" || typeof msg.id !== "number") return;
    const p = this.pending.get(msg.id);
    if (!p || p.ws !== ws) return;
    this.pending.delete(msg.id);
    clearTimeout(p.timer);
    if (msg.ok) p.resolve(msg.result as OperationResult);
    else p.reject(new VectorError((msg.error?.code ?? "INVALID_OPERATION") as VectorError["code"], msg.error?.detail));
  }

  private rejectAll(ws: WebSocket | undefined, err: VectorError): void {
    for (const [id, p] of this.pending) {
      if (ws && p.ws !== ws) continue;
      clearTimeout(p.timer);
      this.pending.delete(id);
      p.reject(err);
    }
  }

  async send(op: Operation): Promise<OperationResult> {
    const ws = await this.socket();
    const id = this.nextId++;
    const timeoutMs = requestTimeoutMs(op, this.opts);
    return new Promise<OperationResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new VectorError("HUB_UNAVAILABLE", `el hub no respondió en ${fmtMs(timeoutMs)}`));
      }, timeoutMs);
      this.pending.set(id, { ws, resolve, reject, timer });
      ws.send(JSON.stringify({ type: "request", id, operation: op }), (err) => {
        if (!err) return;
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new VectorError("HUB_UNAVAILABLE", "se perdió la conexión con el hub"));
      });
    });
  }

  async close(): Promise<void> {
    this.closed = true;
    this.rejectAll(undefined, new VectorError("HUB_UNAVAILABLE", "conexión cerrada"));
    const ws = this.ws;
    this.ws = undefined;
    if (ws && ws.readyState !== WebSocket.CLOSED) {
      await new Promise<void>((r) => {
        ws.once("close", () => r());
        ws.close();
      });
    }
  }
}

export const DEFAULT_PORT = 7431;
const AMBIGUOUS_CACHE_MS = 5000;

export type ProbeOptions = { probeTimeoutMs?: number; retryDelayMs?: number; attempts?: number };

type ProbeOutcome = "vector" | "refused" | "unclear";

async function probeOnce(port: number, timeoutMs: number): Promise<ProbeOutcome> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return "unclear";
    const body = (await res.json()) as { name?: unknown };
    return body.name === "vector" ? "vector" : "unclear";
  } catch (e) {
    const code = (e as { code?: unknown }).code ?? (e as { cause?: { code?: unknown } }).cause?.code;
    return code === "ECONNREFUSED" ? "refused" : "unclear";
  }
}

/**
 * "hub" when Vector answers, "none" when nothing listens (connection refused). Anything else
 * (timeout, non-200, non-JSON, another service) is retried up to 3 times; if it never becomes
 * clear, this throws (a Vector answer ends the probe at once, so there is no "answered once" case).
 */
async function detectHub(port: number, opts: ProbeOptions): Promise<"hub" | "none"> {
  const attempts = opts.attempts ?? 3;
  for (let i = 0; i < attempts; i++) {
    if (i > 0) await new Promise((r) => setTimeout(r, opts.retryDelayMs ?? 500));
    const outcome = await probeOnce(port, opts.probeTimeoutMs ?? 1000);
    if (outcome === "vector") return "hub";
    if (outcome === "refused") return "none";
  }
  throw new Error(
    `hay algo escuchando en el puerto ${port}, pero no es Vector o no responde; liberá el puerto o definí VECTOR_PORT`,
  );
}

/** Local workspace that moves to the hub, for good, as soon as a Vector hub appears. */
export class AutoBackend implements Backend {
  private current: Backend;
  private switching: Promise<void> | undefined;
  private inflight = 0;
  private drainWaiters: Array<() => void> = [];
  private closed = false;
  private ambiguous: { until: number; message: string } | undefined;

  constructor(
    private readonly local: LocalBackend,
    private readonly port: number,
    private readonly log: (m: string) => void,
    private readonly probe: ProbeOptions = {},
  ) {
    this.current = local;
  }

  get kind(): "hub" | "local" {
    return this.current.kind;
  }

  private drained(): Promise<void> {
    return this.inflight === 0 ? Promise.resolve() : new Promise((r) => this.drainWaiters.push(r));
  }

  private async maybeSwitch(): Promise<void> {
    if (this.ambiguous && Date.now() < this.ambiguous.until) {
      throw new VectorError("HUB_UNKNOWN", this.ambiguous.message);
    }
    let found: "hub" | "none";
    try {
      found = await detectHub(this.port, this.probe);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      this.ambiguous = { until: Date.now() + AMBIGUOUS_CACHE_MS, message };
      throw new VectorError("HUB_UNKNOWN", message);
    }
    this.ambiguous = undefined;
    if (found === "none") return;
    // New sends queue behind `switching`; wait for local ops already running so that none
    // registers a session after closeAll (it would be orphaned, autosaving behind the hub's back).
    await this.drained();
    // Autosaves are kept: unsaved local edits will surface as RECOVERY_AVAILABLE through the hub.
    await this.local.close();
    if (this.local.openPaths().length > 0) await this.local.close();
    this.current = new HubBackend(`ws://127.0.0.1:${this.port}/hub`);
    this.log(`vector-mcp: apareció el hub en el puerto ${this.port}; cambiando a él`);
  }

  async send(op: Operation): Promise<OperationResult> {
    if (this.closed) throw new VectorError("HUB_UNAVAILABLE", "el backend está cerrado");
    if (this.current.kind === "local") {
      this.switching ??= this.maybeSwitch().finally(() => {
        this.switching = undefined;
      });
      await this.switching;
    }
    if (this.current !== this.local) return this.current.send(op);
    this.inflight++;
    try {
      return await this.local.send(op);
    } finally {
      if (--this.inflight === 0) this.drainWaiters.splice(0).forEach((r) => r());
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    await this.switching?.catch(() => undefined);
    await this.current.close();
  }
}

/**
 * Uses the hub when one answers `/health` (name "vector"); otherwise an in-process Workspace that
 * switches to the hub if one shows up later. System fonts are scanned (slowly) only in local
 * mode, once per process. Throws when something that is not Vector holds the port.
 */
export async function connectBackend(
  opts: ProbeOptions & { port?: number; loadFonts?: () => Promise<SystemFonts>; log?: (m: string) => void } = {},
): Promise<Backend> {
  const log = opts.log ?? ((m: string) => process.stderr.write(`${m}\n`));
  const port = opts.port ?? (process.env.VECTOR_PORT ? Number(process.env.VECTOR_PORT) : DEFAULT_PORT);
  if ((await detectHub(port, opts)) === "hub") {
    log(`vector-mcp: usando el hub en el puerto ${port}`);
    return new HubBackend(`ws://127.0.0.1:${port}/hub`);
  }
  const systemFonts = await (opts.loadFonts ?? (() => SystemFonts.load()))();
  log("vector-mcp: no hay hub; usando un workspace local");
  return new AutoBackend(new LocalBackend(new Workspace({ systemFonts, log })), port, log, opts);
}
