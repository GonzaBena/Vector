import { useSyncExternalStore } from "react";
import { findNode } from "@vector/core";
import type { FileFlows } from "../actions/file";
import { useDocSnapshot, useDocStore } from "../doc/store-context";
import { nodeEdits } from "../edit/node-edits";
import type { Selection } from "../edit/selection";
import { EffectsSection } from "./EffectsSection";

type Props = {
  selection: Selection;
  flows?: FileFlows;
};

/** Dedicated dockable Effects section (presets + live non-destructive effects for the selection). */
export function EffectsPanel({ selection, flows }: Props) {
  const store = useDocStore();
  const { document: doc } = useDocSnapshot();
  const ids = useSyncExternalStore(selection.onChange, () => selection.ids);
  if (doc === null) return <div className="props effects-panel" />;
  const nodes = ids.flatMap((id) => findNode(doc, id)?.node ?? []);
  const targets = nodes.filter((n) => n.type !== "reference");
  if (targets.length === 0) {
    return (
      <div className="props effects-panel">
        <div className="effects-panel-empty">Seleccioná un objeto para aplicar efectos.</div>
      </div>
    );
  }
  const edit = nodeEdits(store, ids);
  return (
    <div className="props effects-panel">
      <EffectsSection nodes={nodes} selection={selection} {...(flows ? { flows } : {})} apply={edit.apply} />
    </div>
  );
}
