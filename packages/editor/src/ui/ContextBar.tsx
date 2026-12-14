import { useSyncExternalStore } from "react";
import { applyToPoint, findNode, selectionBox, type SceneNode } from "@vector/core";
import { useDocSnapshot } from "../doc/store-context";
import type { Selection } from "../edit/selection";
import type { MeasureText } from "../tools/types";
import { degrees, mm2 } from "../view/format";
import { frameSize } from "../view/handles";

type Props = { selection: Selection; measure: { current: MeasureText } };

const KIND: Record<SceneNode["type"], string> = {
  rect: "Rectángulo",
  ellipse: "Elipse",
  line: "Línea",
  path: "Trazado",
  text: "Texto",
  image: "Imagen",
  reference: "Referencia",
  group: "Grupo",
};

function what(node: SceneNode): string {
  const kind = node.type === "group" && node.clip ? "Recorte" : KIND[node.type];
  return node.name ? `${kind} «${node.name}»` : kind;
}

/**
 * The selection's kind and name and its geometry (X, Y, An, Al, Rot from `selectionBox`); with
 * several objects, how many and their common box. Read-only (Task 10 makes it editable).
 */
export function ContextBar({ selection, measure }: Props) {
  const { document: doc } = useDocSnapshot();
  const ids = useSyncExternalStore(selection.onChange, () => selection.ids);
  const sel = doc !== null && ids.length > 0 ? selectionBox(doc, [...ids], measure.current) : null;
  const only = doc !== null && ids.length === 1 ? findNode(doc, ids[0]!)?.node : undefined;

  let fields: [string, string, number][] = [];
  if (sel) {
    const origin = applyToPoint(sel.matrix, { x: sel.box.x, y: sel.box.y });
    const size = frameSize(sel);
    fields = [
      ["X", `${mm2(origin.x)} mm`, 70],
      ["Y", `${mm2(origin.y)} mm`, 70],
      ["An", `${mm2(size.width)} mm`, 70],
      ["Al", `${mm2(size.height)} mm`, 70],
      ["Rot", degrees(sel.rotation), 54],
    ];
  }
  return (
    <div className="contextbar">
      {sel && <span className="what">{only ? what(only) : `${ids.length} objetos`}</span>}
      {fields.map(([label, value, width]) => (
        <label key={label}>
          {label} <input className="vin" style={{ width }} value={value} readOnly />
        </label>
      ))}
      <span style={{ flex: 1 }} />
      <span>Ajustar a: objetos · página</span>
    </div>
  );
}
