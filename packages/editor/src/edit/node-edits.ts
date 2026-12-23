import { findNode, isEditable, type Command, type SceneNode, type VectorDocument } from "@vector/core";
import { pendingGuards } from "../actions/registry";
import type { DocStore } from "../doc/doc-store";
import { execGuardedEdit } from "./run-edit";

/** What a node's properties become; null leaves it as it is. */
export type PatchFor = (node: SceneNode, doc: VectorDocument) => Record<string, unknown> | null;

/**
 * The commands that apply `patchFor` to the objects of `ids` still editable in `doc` (one that was
 * deleted or locked meanwhile is skipped; hidden ones are kept).
 */
function commandsFor(doc: VectorDocument, ids: readonly string[], patchFor: PatchFor): Command[] {
  const out: Command[] = [];
  for (const id of ids) {
    const node = isEditable(doc, id) ? findNode(doc, id)?.node : undefined;
    const patch = node && patchFor(node, doc);
    if (patch) out.push({ type: "updateNode", id, patch });
  }
  return out;
}

/** Edits of the selected objects: each `apply` is one exec (one undo step) built at its turn. */
export function nodeEdits(store: DocStore, ids: readonly string[]) {
  return {
    apply(label: string, patchFor: PatchFor): Promise<void> {
      return execGuardedEdit(store, (doc) => commandsFor(doc, ids, patchFor), label).then((sent) => {
        // A preview that ends in nothing to send (back to the old value) must not stay on screen.
        if (!sent && store.getSnapshot().preview !== null) store.setPreview(null);
      });
    },
    preview(patchFor: PatchFor | null): void {
      const show = () => {
        const doc = store.getSnapshot().document;
        const commands = patchFor && doc ? commandsFor(doc, ids, patchFor) : [];
        store.setPreview(commands.length > 0 ? commands : null);
      };
      // Not while a text being typed is committing: its preview must not be replaced.
      const pending = pendingGuards();
      if (pending === null) show();
      else void pending.then(show);
    },
  };
}
export type Edits = ReturnType<typeof nodeEdits>;
