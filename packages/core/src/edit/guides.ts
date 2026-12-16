import { CommandError, type Command } from "../commands/types";
import type { GuideLine, VectorDocument } from "../model/types";

/** The command that leaves `guides` as the document's list; an empty list removes the key. */
function setGuides(guides: GuideLine[]): Command {
  return { type: "updateDocument", patch: { guides: guides.length === 0 ? null : guides } };
}

function indexOfGuide(doc: VectorDocument, id: string): number {
  const i = (doc.guides ?? []).findIndex((g) => g.id === id);
  if (i < 0) throw new CommandError("NODE_NOT_FOUND", `guide ${id}`);
  return i;
}

/** Adds `guide` (its id must be new). */
export function addGuideCommand(doc: VectorDocument, guide: GuideLine): Command {
  const guides = doc.guides ?? [];
  if (guides.some((g) => g.id === guide.id)) throw new CommandError("DUPLICATE_ID", `guide ${guide.id}`);
  return setGuides([...guides, guide]);
}

/** Moves the guide `id` to the position `at` (mm of page, on its own axis). */
export function moveGuideCommand(doc: VectorDocument, id: string, at: number): Command {
  const i = indexOfGuide(doc, id);
  return setGuides((doc.guides ?? []).map((g, k) => (k === i ? { ...g, at } : g)));
}

/** Removes the guide `id`; removing the last one leaves the document without guides. */
export function deleteGuideCommand(doc: VectorDocument, id: string): Command {
  const i = indexOfGuide(doc, id);
  return setGuides((doc.guides ?? []).filter((_, k) => k !== i));
}
