import { WebSocket } from "ws";
import {
  SystemFonts,
  VectorError,
  Workspace,
  toVectorError,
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

  /** Closes every document, keeping the autosaves. */
  close(): Promise<void> {
    return this.workspace.closeAll();
  }
}

type Pending = { resolve: (r: OperationResult) => void; reject: (e: VectorError) => void; timer: NodeJS.Timeout };

const REQUEST_TIMEOUT_MS = 15_000;

/** Talks to the local hub over WebSocket. Never falls back to a local workspace (the editor is the authority). */
export class HubBackend implements Backend {
  readonly kind = "hub" as const;
  private ws: WebSocket | undefined;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly timeoutMs: number;
  private closing = false;

  constructor(
    private readonly url: string,
    opts: { timeoutMs?: number } = {},
  ) {
    this.timeoutMs = opts.timeoutMs ?? REQUEST_TIMEOUT_MS;
  }

  private connect(): Promise<WebSocket> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.url);
      const fail = () => reject(new VectorError("EDITOR_UNAVAILABLE", "no se pudo conectar con el hub"));
      ws.once("error", fail);
      ws.once("open", () => {
        ws.off("error", fail);
        ws.on("error", () => undefined); // 'close' follows and rejects the pending requests
        ws.send(JSON.stringify({ type: "hello", role: "mcp" }));
        resolve(ws);
      });
      ws.on("message", (data) => this.onMessage(data.toString()));
      ws.on("close", () => {
        if (this.ws === ws) this.ws = undefined;
        this.rejectAll(new VectorError("EDITOR_UNAVAILABLE", "se perdió la conexión con el hub"));
        reject(new VectorError("EDITOR_UNAVAILABLE", "no se pudo conectar con el hub"));
      });
    });
  }

  private async socket(): Promise<WebSocket> {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) return this.ws;
    this.ws = await this.connect(); // one reconnect attempt per send; its failure is returned as is
    return this.ws;
  }

  private onMessage(raw: string): void {
    let msg: { type?: string; id?: number; ok?: boolean; result?: OperationResult; error?: { code?: string; detail?: string } };
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (msg.type !== "response" || typeof msg.id !== "number") return;
    const p = this.pending.get(msg.id);
    if (!p) return;
    this.pending.delete(msg.id);
    clearTimeout(p.timer);
    if (msg.ok) p.resolve(msg.result as OperationResult);
    else p.reject(new VectorError((msg.error?.code ?? "INVALID_OPERATION") as VectorError["code"], msg.error?.detail));
  }

  private rejectAll(err: VectorError): void {
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      this.pending.delete(id);
      p.reject(err);
    }
  }

  async send(op: Operation): Promise<OperationResult> {
    const ws = await this.socket();
    const id = this.nextId++;
    return new Promise<OperationResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new VectorError("EDITOR_UNAVAILABLE", "el hub no respondió en 15 s"));
      }, this.timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      ws.send(JSON.stringify({ type: "request", id, operation: op }), (err) => {
        if (!err) return;
        clearTimeout(timer);
        this.pending.delete(id);
        reject(toVectorError(new VectorError("EDITOR_UNAVAILABLE", "se perdió la conexión con el hub")));
      });
    });
  }

  async close(): Promise<void> {
    this.closing = true;
    this.rejectAll(new VectorError("EDITOR_UNAVAILABLE", "conexión cerrada"));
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

/**
 * Uses the hub when one answers `/health` (name "vector"); otherwise an in-process Workspace.
 * System fonts are scanned (slowly) only in local mode, once per process.
 */
export async function connectBackend(
  opts: { port?: number; loadFonts?: () => Promise<SystemFonts>; log?: (m: string) => void } = {},
): Promise<Backend> {
  const log = opts.log ?? ((m: string) => process.stderr.write(`${m}\n`));
  const port = opts.port ?? (process.env.VECTOR_PORT ? Number(process.env.VECTOR_PORT) : DEFAULT_PORT);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1000) });
    const body = (await res.json()) as { name?: unknown };
    if (body.name === "vector") {
      log(`vector-mcp: usando el hub en el puerto ${port}`);
      return new HubBackend(`ws://127.0.0.1:${port}/hub`);
    }
  } catch {
    // no hub
  }
  const systemFonts = await (opts.loadFonts ?? (() => SystemFonts.load()))();
  log("vector-mcp: no hay hub; usando un workspace local");
  return new LocalBackend(new Workspace({ systemFonts, log }));
}
