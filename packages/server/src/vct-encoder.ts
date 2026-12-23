import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { VctError, writeVct, type VctErrorCode, type VctFile } from "@vector/core";

export type EncodeRequest = { id: number; file: VctFile };
export type EncodeReply =
  | { id: number; bytes: Uint8Array }
  | { id: number; error: string; vct?: { code: VctErrorCode; detail?: string } };

type Job = { file: VctFile; resolve: (bytes: Uint8Array) => void; reject: (e: Error) => void };

const fromSource = import.meta.url.endsWith(".ts");
const WORKER_URL = new URL(fromSource ? "./vct-worker.ts" : "./vct-worker.mjs", import.meta.url);

/** Run from source (tsx, vitest) the worker is TypeScript too, and needs its own loader. */
const SOURCE_BOOT = `const { workerData } = require("node:worker_threads");
import(workerData.tsx).then((m) => { (m.register ?? m.default.register)(); return import(workerData.entry); });`;

function startWorker(url: URL): Worker {
  if (!url.pathname.endsWith(".ts")) return new Worker(url);
  const tsx = pathToFileURL(createRequire(import.meta.url).resolve("tsx/esm/api")).href;
  return new Worker(SOURCE_BOOT, { eval: true, execArgv: [], workerData: { tsx, entry: url.href } });
}

/**
 * Builds `.vct` files in a worker thread, so that zipping a document with large images does not stop
 * the server. If the worker cannot start or dies, it builds them here from then on.
 */
export class VctEncoder {
  private worker: Worker | undefined;
  private broken = false;
  private seq = 0;
  private readonly jobs = new Map<number, Job>();
  /**
   * Asset bytes in shared memory: copied once, not on every build. It doubles the memory of the
   * documents being edited; the copy goes away with the original.
   */
  private readonly shared = new WeakMap<Uint8Array, Uint8Array>();

  constructor(
    private readonly onFailure: (message: string) => void,
    private readonly url: URL = WORKER_URL,
  ) {}

  get usingWorker(): boolean {
    return this.worker !== undefined;
  }

  /** `writeVct(file)`. The file is read before returning: later changes to it do not count. */
  async encode(file: VctFile): Promise<Uint8Array> {
    if (this.broken) return writeVct(file);
    const sent: VctFile = {
      document: file.document,
      assets: new Map([...file.assets].map(([id, bytes]) => [id, this.share(bytes)])),
      ...(file.preview ? { preview: file.preview } : {}),
    };
    return new Promise((resolve, reject) => {
      const id = ++this.seq;
      this.jobs.set(id, { file: sent, resolve, reject });
      try {
        const worker = this.start();
        worker.postMessage({ id, file: sent } satisfies EncodeRequest);
        worker.ref(); // the process must not end with a file half built
      } catch (e) {
        this.fail(e);
      }
    });
  }

  dispose(): void {
    void this.worker?.terminate();
  }

  private share(bytes: Uint8Array): Uint8Array {
    let copy = this.shared.get(bytes);
    if (copy === undefined) {
      copy = new Uint8Array(new SharedArrayBuffer(bytes.byteLength));
      copy.set(bytes);
      this.shared.set(bytes, copy);
    }
    return copy;
  }

  private start(): Worker {
    if (this.worker !== undefined) return this.worker;
    const worker = startWorker(this.url);
    worker.on("message", (reply: EncodeReply) => {
      const job = this.jobs.get(reply.id);
      this.jobs.delete(reply.id);
      if (this.jobs.size === 0) worker.unref();
      if ("error" in reply) job?.reject(reply.vct ? new VctError(reply.vct.code, reply.vct.detail) : new Error(reply.error));
      else job?.resolve(reply.bytes);
    });
    worker.on("error", (e) => this.fail(e));
    worker.on("exit", (code) => this.fail(new Error(`exit ${code}`)));
    return (this.worker = worker);
  }

  /** The worker is of no use: builds here what it left undone. */
  private fail(e: unknown): void {
    if (this.broken) return;
    this.broken = true;
    this.worker = undefined;
    if (this.jobs.size > 0) {
      this.onFailure(`vector: the .vct worker failed, building files in the main thread: ${e instanceof Error ? e.message : String(e)}`);
    }
    for (const job of this.jobs.values()) {
      try {
        job.resolve(writeVct(job.file));
      } catch (err) {
        job.reject(err instanceof Error ? err : new Error(String(err)));
      }
    }
    this.jobs.clear();
  }
}

let common: VctEncoder | undefined;
/** The process's encoder: one worker for every Workspace. */
export const vctEncoder = (): VctEncoder => (common ??= new VctEncoder((m) => void process.stderr.write(`${m}\n`)));
