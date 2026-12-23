import { parentPort } from "node:worker_threads";
import { VctError, writeVct } from "@vector/core";
import type { EncodeReply, EncodeRequest } from "./vct-encoder";

/** Builds `.vct` files for VctEncoder, off the server's thread. */
parentPort!.on("message", ({ id, file }: EncodeRequest) => {
  try {
    const bytes = writeVct(file);
    parentPort!.postMessage({ id, bytes } satisfies EncodeReply, [bytes.buffer as ArrayBuffer]);
  } catch (e) {
    // Errors lose their class on the way: a VctError travels as its parts.
    const reply: EncodeReply =
      e instanceof VctError
        ? { id, error: e.message, vct: { code: e.code, ...(e.detail !== undefined ? { detail: e.detail } : {}) } }
        : { id, error: e instanceof Error ? e.message : String(e) };
    parentPort!.postMessage(reply);
  }
});
