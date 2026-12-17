import { useState } from "react";
import {
  ANCHOR_FRACTION,
  applyToPoint,
  isEditable,
  moveCommands,
  PAGE_ANCHORS,
  resizeToSizeCommands,
  rotateCommands,
  selectionBox,
  type PageAnchor,
  type SceneNode,
  type VectorDocument,
} from "@vector/core";
import { useDocStore } from "../doc/store-context";
import { execGuardedEdit } from "../edit/run-edit";
import type { MeasureText } from "../tools/types";
import { frameSize } from "../view/handles";
import { Field } from "./Field";
import { angle, length, size } from "./fields";

type Props = {
  doc: VectorDocument;
  nodes: readonly SceneNode[];
  ids: readonly string[];
  measure: MeasureText;
  anchor: PageAnchor;
  onAnchor(next: PageAnchor): void;
};

type Sel = NonNullable<ReturnType<typeof selectionBox>>;

const EPS = 1e-9;

const ANCHOR_LABELS: Record<PageAnchor, string> = {
  nw: "Anclaje: arriba izquierda",
  n: "Anclaje: arriba centro",
  ne: "Anclaje: arriba derecha",
  w: "Anclaje: centro izquierda",
  center: "Anclaje: centro",
  e: "Anclaje: centro derecha",
  sw: "Anclaje: abajo izquierda",
  s: "Anclaje: abajo centro",
  se: "Anclaje: abajo derecha",
};

/** Page-space coordinates of the chosen anchor point on `sel`. */
function anchorPoint(sel: Sel, anchor: PageAnchor) {
  const f = ANCHOR_FRACTION[anchor];
  return applyToPoint(sel.matrix, {
    x: sel.box.x + f.x * sel.box.width,
    y: sel.box.y + f.y * sel.box.height,
  });
}

/**
 * Affinity-style Transform section: 9-point anchor selector, X/Y position, W/H dimensions with
 * aspect-ratio lock, and rotation angle (all in mm / degrees, relative to the chosen anchor).
 */
export function TransformSection({ doc, nodes, ids, measure, anchor, onAnchor }: Props) {
  const store = useDocStore();
  // Default ratio lock on for a single image so resizing doesn't distort photos unexpectedly.
  const [keepRatio, setKeepRatio] = useState(() => nodes.length === 1 && nodes[0]!.type === "image");

  const sel = ids.length > 0 ? selectionBox(doc, [...ids], measure) : null;
  if (sel === null) return null;

  const pt = anchorPoint(sel, anchor);
  const dims = frameSize(sel);
  const keyBase = `${anchor}:${ids.join(" ")}`;

  const runOnSelection = (
    label: string,
    build: (d: VectorDocument, live: string[], now: Sel) => ReturnType<typeof moveCommands>,
  ) => {
    const chosen = [...ids];
    void execGuardedEdit(
      store,
      (d) => {
        const live = chosen.filter((id) => isEditable(d, id));
        const now = live.length > 0 ? selectionBox(d, live, measure) : null;
        return now ? build(d, live, now) : [];
      },
      label,
    );
  };

  const commitPos = (axis: "x" | "y", text: string): boolean => {
    const n = length.parse(text);
    if (n === null) return false;
    runOnSelection("Mover", (d, live, now) => {
      const cur = anchorPoint(now, anchor)[axis];
      if (Math.abs(n - cur) < EPS) return [];
      return axis === "x" ? moveCommands(d, live, n - cur, 0) : moveCommands(d, live, 0, n - cur);
    });
    return true;
  };

  const commitSize = (axis: "width" | "height", text: string): boolean => {
    const n = size.parse(text);
    if (n === null) return false;
    runOnSelection("Escalar", (d, live) =>
      resizeToSizeCommands(d, live, axis === "width" ? { width: n } : { height: n }, {
        anchor,
        keepRatio,
        measureText: measure,
      }),
    );
    return true;
  };

  const commitRotation = (text: string): boolean => {
    const n = angle.parse(text);
    if (n === null) return false;
    runOnSelection("Rotar", (d, live, now) => {
      if (Math.abs(n - now.rotation) < EPS) return [];
      return rotateCommands(d, live, anchorPoint(now, anchor), n - now.rotation);
    });
    return true;
  };

  const stepRotation = (delta: number) => {
    runOnSelection("Rotar", (d, live, now) => rotateCommands(d, live, anchorPoint(now, anchor), delta));
  };

  return (
    <div className="prop-group" role="group" aria-label="Transformar">
      <div className="prop-title">Transformar</div>
      <div className="transform-layout">
        <div className="transform-anchor" role="group" aria-label="Punto de anclaje">
          {PAGE_ANCHORS.map((a) => (
            <button
              key={a}
              type="button"
              className={anchor === a ? "transform-anchor-dot active" : "transform-anchor-dot"}
              aria-label={ANCHOR_LABELS[a]}
              title={ANCHOR_LABELS[a]}
              aria-pressed={anchor === a}
              onClick={() => onAnchor(a)}
            />
          ))}
        </div>
        <div className="transform-fields">
          <Field
            key={`x:${keyBase}`}
            label="Posición X"
            prefix="X"
            number={length}
            value={length.format(pt.x)}
            onCommit={(t) => commitPos("x", t)}
          />
          <Field
            key={`w:${keyBase}`}
            label="Ancho"
            prefix="W"
            number={size}
            value={size.format(dims.width)}
            onCommit={(t) => commitSize("width", t)}
          />
          <button
            type="button"
            className={keepRatio ? "btn transform-link active" : "btn transform-link"}
            aria-label="Mantener proporción"
            title={keepRatio ? "Proporción bloqueada (clic para liberar)" : "Mantener proporción"}
            aria-pressed={keepRatio}
            onClick={() => setKeepRatio((v) => !v)}
          >
            <svg viewBox="0 0 14 26" width="12" height="22" aria-hidden="true">
              <path
                d={
                  keepRatio
                    ? "M4 6h4v4M8 20H4m4 0v-4M8 10v6"
                    : "M4 6h4v3M8 20H4m4 0v-3"
                }
                fill="none"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              {keepRatio ? (
                <rect x="6" y="10" width="4" height="6" rx="1.8" fill="none" stroke="currentColor" strokeWidth="1.3" />
              ) : (
                <path
                  d="M6.2 11.5h3.6M6.2 14.5h3.6"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.2"
                  strokeLinecap="round"
                />
              )}
            </svg>
          </button>
          <Field
            key={`y:${keyBase}`}
            label="Posición Y"
            prefix="Y"
            number={length}
            value={length.format(pt.y)}
            onCommit={(t) => commitPos("y", t)}
          />
          <Field
            key={`h:${keyBase}`}
            label="Alto"
            prefix="H"
            number={size}
            value={size.format(dims.height)}
            onCommit={(t) => commitSize("height", t)}
          />
          <Field
            key={`r:${keyBase}`}
            label="Rotación"
            prefix="R"
            number={angle}
            value={angle.format(sel.rotation)}
            onCommit={commitRotation}
          />
          <div className="transform-rot-steps">
            <button
              type="button"
              className="btn transform-rot-btn"
              aria-label="Rotar 90° a la izquierda"
              title="Rotar −90°"
              onClick={() => stepRotation(-90)}
            >
              −90°
            </button>
            <button
              type="button"
              className="btn transform-rot-btn"
              aria-label="Rotar 90° a la derecha"
              title="Rotar +90°"
              onClick={() => stepRotation(90)}
            >
              +90°
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
