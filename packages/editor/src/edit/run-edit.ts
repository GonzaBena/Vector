import type { Command, VectorDocument } from "@vector/core";
import { pendingGuards } from "../actions/registry";
import type { DocStore } from "../doc/doc-store";

const queues = new WeakMap<DocStore, Promise<void>>();

/**
 * Runs `task` once the edits queued before it on `store` are done, so each one sees the document
 * the previous one left (held arrow keys would otherwise compute every step from the same
 * document and lose moves). A failure becomes an error notice.
 */
export function queueEdit(store: DocStore, task: () => Promise<void>): Promise<void> {
  const next = (queues.get(store) ?? Promise.resolve()).then(task).catch((e: unknown) => store.reportError(e));
  queues.set(store, next);
  return next;
}

/**
 * Queues one undo step: `build` gets the document as it is when the step's turn comes and returns
 * its commands; none means nothing is sent. Resolves true when the commands were applied.
 */
export function execEdit(
  store: DocStore,
  build: (doc: VectorDocument) => Command[],
  label: string,
): Promise<boolean> {
  let done = false;
  return queueEdit(store, async () => {
    const doc = store.getSnapshot().document;
    const commands = doc === null ? [] : build(doc);
    if (commands.length === 0) return;
    await store.exec(commands, label);
    done = true;
  }).then(() => done);
}

/**
 * `execEdit` for the UI (panels, context bar) after any pending action guard: a text being typed
 * on the canvas commits first, so the edit sees it and the session's preview is not replaced.
 * (The session's own commit uses plain `execEdit`: it is the guard.)
 */
export async function execGuardedEdit(
  store: DocStore,
  build: (doc: VectorDocument) => Command[],
  label: string,
): Promise<boolean> {
  const pending = pendingGuards();
  if (pending !== null) await pending;
  return execEdit(store, build, label);
}
