import { createIsoViewCommands } from "@vector/core";
import type { DocStore } from "../doc/doc-store";
import { execGuardedEdit } from "./run-edit";
import type { Selection } from "./selection";

/** Creates the linked isometric view of the selection (one undo step) and selects it. */
export async function createIsoView(store: DocStore, selection: Selection): Promise<void> {
  let resultId: string | null = null;
  const done = await execGuardedEdit(
    store,
    (doc) => {
      const res = createIsoViewCommands(doc, selection.ids);
      resultId = res.resultId;
      return res.commands;
    },
    "Crear vista isométrica",
  );
  if (done && resultId !== null) selection.set([resultId]);
}
