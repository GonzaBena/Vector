import { findNode, isEditable, type Command, type SceneNode, type VectorDocument } from "@vector/core";
import type { DocStore } from "../doc/doc-store";
import type { NumberKind } from "../ui/fields";
import { commitPreviewed, fieldEdit, previewEdit, type FieldEdit } from "./run-edit";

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
  const build = (patchFor: PatchFor) => (doc: VectorDocument) => commandsFor(doc, ids, patchFor);
  return {
    apply: (label: string, patchFor: PatchFor): Promise<void> => commitPreviewed(store, build(patchFor), label),
    preview: (patchFor: PatchFor | null): void => previewEdit(store, patchFor && build(patchFor)),
    /** The live edit of a numeric field: `patchOf` gets its number, null when that number is not valid. */
    field: (label: string, kind: NumberKind, patchOf: (n: number) => PatchFor | null): FieldEdit =>
      fieldEdit(store, label, (text) => {
        const n = kind.parse(text);
        const patchFor = n === null ? null : patchOf(n);
        return patchFor && build(patchFor);
      }),
  };
}
export type Edits = ReturnType<typeof nodeEdits>;
