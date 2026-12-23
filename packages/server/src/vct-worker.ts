import { parentPort } from "node:worker_threads";
import { writeVct } from "@vector/core";
import type { EncodeReply, EncodeRequest } from "./vct-encoder";

/** Builds `.vct` files for VctEncoder, off the server's thread. */
parentPort!.on("message", ({ id, file }: EncodeRequest) => {
  try {
    const bytes = writeVct(file);
    parentPort!.postMessage({ id, bytes } satisfies EncodeReply, [bytes.buffer as ArrayBuffer]);
  } catch (e) {
    parentPort!.postMessage({ id, error: e instanceof Error ? e.message : String(e) } satisfies EncodeReply);
  }
});
