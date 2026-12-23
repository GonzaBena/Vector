import { type Color, type SceneNode, type VectorDocument } from "@vector/core";
import type { Edits } from "../../edit/node-edits";
import { colorStroke, FILLED, fillPatch, strokePatch } from "../../edit/style-patches";
import { bindState } from "../BindButton";
import { common, recolor } from "../ColorField";
import { ColorPicker } from "../ColorPicker";
import { size, type NumberKind } from "../fields";
import { selectionSwatches, type SwatchValue } from "../Toolbar";
import type { Entry } from "./FloatingToolbar";
import { Stepper } from "./Stepper";

/** Which colour of the selected objects is being picked. */
export type Picking = "fill" | "stroke";

const PROPERTY = { fill: "style.fill", stroke: "style.stroke.color" } as const;
/** Step of the stroke width's buttons and arrow keys, in mm. */
const WIDTH_STEP = 0.25;
const strokeWidth: NumberKind = { ...size, step: WIDTH_STEP };

function colorEntry(doc: VectorDocument, nodes: SceneNode[], what: Picking, label: string, onPick: (what: Picking) => void): Entry {
  const bound = bindState(nodes, PROPERTY[what]);
  const swatch: SwatchValue = selectionSwatches(doc, nodes.map((n) => n.id))[what];
  const tip =
    bound.kind === "bound" ? `Enlazado a la variable ${bound.name}` : bound.kind === "mixed" ? "Enlazado a distintas variables" : label;
  const disabled = bound.kind !== "free";
  const run = () => onPick(what);
  return {
    id: what,
    node: (
      <button type="button" className="bar-btn bar-color" aria-label={label} title={tip} disabled={disabled} onClick={run}>
        <span
          className={`bar-swatch ${what}`}
          data-kind={swatch.kind}
          {...(swatch.kind === "color" ? { style: { background: swatch.css } } : {})}
        />
      </button>
    ),
    overflow: [{ id: `bar.${what}`, label: `${label}…`, disabled, run }],
  };
}

/** The colour of the selected texts. */
export const textColorEntry = (doc: VectorDocument, texts: SceneNode[], onPick: (what: Picking) => void): Entry =>
  colorEntry(doc, texts, "fill", "Color del texto", onPick);

/** The bar's controls for shapes: fill (not on a line), stroke and its width. */
export function shapeEntries(doc: VectorDocument, nodes: SceneNode[], edit: Edits, onPick: (what: Picking) => void): Entry[] {
  const width = common(nodes.map((n) => n.style.stroke?.width ?? null));
  return [
    ...(nodes.some((n) => FILLED.has(n.type)) ? [colorEntry(doc, nodes, "fill", "Relleno", onPick)] : []),
    colorEntry(doc, nodes, "stroke", "Trazo", onPick),
    {
      id: "width",
      node: (
        <Stepper
          label="grosor"
          number={strokeWidth}
          value={width === undefined ? null : width === null ? "" : size.format(width)}
          onCommit={(text) => {
            const n = size.parse(text);
            if (n === null) return false;
            void edit.apply("Trazo", strokePatch((s) => ({ ...s, width: n })));
            return true;
          }}
          onStep={(direction) =>
            void edit.apply("Trazo", (node, d) =>
              // There is nothing to make thinner without a stroke (the default one would be added at 0 mm).
              direction < 0 && node.style.stroke === null
                ? null
                : strokePatch((s) => ({ ...s, width: Math.max(0, Math.round((s.width + direction * WIDTH_STEP) * 1e6) / 1e6) }))(node, d),
            )
          }
        />
      ),
      overflow: [],
    },
  ];
}

/** The colour picker for the fill or the stroke of `nodes`. */
export function StylePicker({ doc, nodes, what, edit, onClose }: { doc: VectorDocument; nodes: SceneNode[]; what: Picking; edit: Edits; onClose(): void }) {
  const patch = what === "fill" ? fillPatch : colorStroke;
  const colorOf = (n: SceneNode): Color | null =>
    what === "stroke" ? (n.style.stroke?.color ?? null) : (n.style.fillGradient?.stops[0]?.color ?? n.style.fill);
  return (
    <ColorPicker
      title={what === "fill" ? "Color de relleno" : "Color de trazo"}
      mode={doc.colorMode}
      initial={nodes.map(colorOf).find((c) => c !== null) ?? null}
      onPreview={(color) => edit.preview(color && patch(recolor(color)))}
      onApply={(color) => void edit.apply(what === "fill" ? "Relleno" : "Trazo", patch(recolor(color)))}
      onClose={onClose}
    />
  );
}
