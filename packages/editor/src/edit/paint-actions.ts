import {
  cmyk,
  convertColor,
  defaultLinearGradient,
  defaultStyle,
  findNode,
  isEditable,
  rgb,
  type Color,
  type ColorMode,
  type Gradient,
  type SceneNode,
  type Stroke,
  type VectorDocument,
} from "@vector/core";
import type { DocStore } from "../doc/doc-store";
import type { ActivePaint, PaintTarget, ViewState } from "../view/view-state";
import { nodeEdits } from "./node-edits";
import type { Selection } from "./selection";
import { colorStroke, FILLED, fillPatch, STROKED } from "./style-patches";

const CLIPPABLE = new Set<SceneNode["type"]>(["rect", "ellipse", "path", "text"]);

export function whiteFor(mode: ColorMode): Color {
  return mode === "cmyk" ? cmyk(0, 0, 0, 0) : rgb(255, 255, 255);
}

export function blackFor(mode: ColorMode): Color {
  return mode === "cmyk" ? cmyk(0, 0, 0, 100) : rgb(0, 0, 0);
}

type StyledNode = SceneNode & {
  style: { fill: Color | null; fillGradient?: Gradient | null; stroke: Stroke | null };
};

export function selectedStyledNodes(doc: VectorDocument | null, ids: readonly string[]): StyledNode[] {
  if (!doc) return [];
  const out: StyledNode[] = [];
  for (const id of ids) {
    const node = findNode(doc, id)?.node;
    if (node && "style" in node) out.push(node as StyledNode);
  }
  return out;
}

/** Whether "Dibujar dentro" has a valid clippable shape or existing clip group target. */
export function canDrawInside(doc: VectorDocument | null, selection: Selection): boolean {
  if (!doc) return false;
  if (selection.scope !== null) {
    const scoped = findNode(doc, selection.scope)?.node;
    if (scoped?.type === "group" && scoped.clip && isEditable(doc, scoped.id)) return true;
  }
  if (selection.ids.length !== 1) return false;
  const f = findNode(doc, selection.ids[0]!);
  if (!f || !isEditable(doc, f.node.id)) return false;
  if (f.node.type === "group" && f.node.clip) return true;
  if (CLIPPABLE.has(f.node.type)) return true;
  if ("type" in f.parent && f.parent.type === "group" && f.parent.clip && isEditable(doc, f.parent.id)) return true;
  return false;
}

export type ResolvedPaint = {
  fill: Color | null;
  fillGradient: Gradient | null;
  stroke: Stroke | null;
  hasStyledSelection: boolean;
  fillKind: "color" | "gradient" | "none" | "mixed";
  strokeKind: "color" | "none" | "mixed";
};

function currentDefaultPaint(doc: VectorDocument, activePaint: ActivePaint | null): ActivePaint {
  if (activePaint) {
    return {
      fill: activePaint.fill ? convertColor(activePaint.fill, doc.colorMode) : null,
      fillGradient: activePaint.fillGradient ?? null,
      stroke: activePaint.stroke
        ? { ...activePaint.stroke, color: convertColor(activePaint.stroke.color, doc.colorMode) }
        : null,
    };
  }
  const def = defaultStyle("shape", doc.colorMode);
  return {
    fill: def.fill,
    fillGradient: def.fillGradient ?? null,
    stroke: def.stroke,
  };
}

/** Resolves the fill/stroke currently represented by the toolbar & color panel. */
export function resolveCurrentPaint(
  doc: VectorDocument | null,
  ids: readonly string[],
  activePaint: ActivePaint | null,
): ResolvedPaint {
  if (!doc) {
    return {
      fill: rgb(255, 255, 255),
      fillGradient: null,
      stroke: defaultStyle("line", "rgb").stroke,
      hasStyledSelection: false,
      fillKind: "color",
      strokeKind: "color",
    };
  }
  const styled = selectedStyledNodes(doc, ids);
  if (styled.length === 0) {
    const p = currentDefaultPaint(doc, activePaint);
    return {
      fill: p.fill,
      fillGradient: p.fillGradient ?? null,
      stroke: p.stroke,
      hasStyledSelection: false,
      fillKind: p.fillGradient ? "gradient" : p.fill ? "color" : "none",
      strokeKind: p.stroke ? "color" : "none",
    };
  }
  const first = styled[0]!;
  const fillKey = (n: StyledNode) =>
    n.style.fillGradient ? `g:${JSON.stringify(n.style.fillGradient)}` : n.style.fill ? `c:${JSON.stringify(n.style.fill)}` : "none";
  const strokeKey = (n: StyledNode) => (n.style.stroke ? JSON.stringify(n.style.stroke.color) : "none");
  const sameFill = styled.every((n) => fillKey(n) === fillKey(first));
  const sameStroke = styled.every((n) => strokeKey(n) === strokeKey(first));
  return {
    fill: sameFill ? first.style.fill : first.style.fill,
    fillGradient: sameFill ? (first.style.fillGradient ?? null) : null,
    stroke: first.style.stroke,
    hasStyledSelection: true,
    fillKind: !sameFill ? "mixed" : first.style.fillGradient ? "gradient" : first.style.fill ? "color" : "none",
    strokeKind: !sameStroke ? "mixed" : first.style.stroke ? "color" : "none",
  };
}

/** Previews or commits a solid color onto the active paint target (`fill` or `stroke`). */
export function applyPaintColor(
  store: DocStore,
  view: ViewState,
  selection: Selection,
  target: PaintTarget,
  color: Color,
  opts?: { preview?: boolean },
): void {
  const doc = store.getSnapshot().document;
  if (!doc) return;
  const converted = convertColor(color, doc.colorMode);
  const styled = selectedStyledNodes(doc, selection.ids);
  if (styled.length > 0) {
    const edit = nodeEdits(store, selection.ids);
    const patch = target === "fill" ? fillPatch(() => converted) : colorStroke(() => converted);
    if (opts?.preview) {
      edit.preview(patch);
      return;
    }
    void edit.apply(target === "fill" ? "Relleno" : "Trazo", patch);
  }
  if (!opts?.preview) {
    const cur = currentDefaultPaint(doc, view.getSnapshot().activePaint);
    const defStroke = defaultStyle("line", doc.colorMode).stroke!;
    view.setActivePaint(
      target === "fill"
        ? { ...cur, fill: converted, fillGradient: null }
        : { ...cur, stroke: cur.stroke ? { ...cur.stroke, color: converted } : { ...defStroke, color: converted } },
    );
  }
}

/** Clears any live color preview on the store. */
export function clearPaintPreview(store: DocStore): void {
  store.setPreview(null);
}

/** Applies Solid, Gradient, or None to the active paint target (or updates default paint when none selected). */
export function applyPaintKind(
  store: DocStore,
  view: ViewState,
  selection: Selection,
  target: PaintTarget,
  kind: "solid" | "gradient" | "none",
): void {
  const doc = store.getSnapshot().document;
  if (!doc) return;
  const styled = selectedStyledNodes(doc, selection.ids);
  const cur = currentDefaultPaint(doc, view.getSnapshot().activePaint);
  const defStroke = defaultStyle("line", doc.colorMode).stroke!;

  if (kind === "gradient") {
    view.setPaintTarget("fill");
    const grad = cur.fillGradient ?? defaultLinearGradient(doc.colorMode);
    if (styled.length > 0) {
      const edit = nodeEdits(store, selection.ids);
      void edit.apply("Degradado", (node) => {
        if (!FILLED.has(node.type)) return null;
        if (node.style.fillGradient) return null;
        const nextGrad = node.style.fill
          ? {
              ...defaultLinearGradient(doc.colorMode),
              stops: [
                { offset: 0, color: node.style.fill },
                { offset: 1, color: whiteFor(doc.colorMode) },
              ],
            }
          : defaultLinearGradient(doc.colorMode);
        return { style: { fill: null, fillGradient: nextGrad } };
      });
    }
    view.setActivePaint({ ...cur, fill: null, fillGradient: grad });
    return;
  }

  if (kind === "none") {
    if (styled.length > 0) {
      const edit = nodeEdits(store, selection.ids);
      if (target === "fill") void edit.apply("Sin relleno", fillPatch(() => null));
      else void edit.apply("Sin trazo", colorStroke(() => null));
    }
    view.setActivePaint(
      target === "fill" ? { ...cur, fill: null, fillGradient: null } : { ...cur, stroke: null },
    );
    return;
  }

  // kind === "solid"
  if (target === "fill") {
    const fallback = cur.fill ?? cur.fillGradient?.stops[0]?.color ?? whiteFor(doc.colorMode);
    if (styled.length > 0) {
      const edit = nodeEdits(store, selection.ids);
      void edit.apply("Relleno", (node) => {
        if (!FILLED.has(node.type)) return null;
        const nextColor = node.style.fill ?? node.style.fillGradient?.stops[0]?.color ?? fallback;
        if (!node.style.fillGradient && node.style.fill) return null;
        return { style: { fill: nextColor, fillGradient: null } };
      });
    }
    view.setActivePaint({ ...cur, fill: fallback, fillGradient: null });
  } else {
    const fallback = cur.stroke?.color ?? blackFor(doc.colorMode);
    if (styled.length > 0) {
      const edit = nodeEdits(store, selection.ids);
      void edit.apply("Trazo", (node) => {
        if (!STROKED.has(node.type)) return null;
        if (node.style.stroke) return null;
        return { style: { stroke: { ...defStroke, color: fallback } } };
      });
    }
    view.setActivePaint({ ...cur, stroke: cur.stroke ?? { ...defStroke, color: fallback } });
  }
}

/** Swaps fill and stroke colors (`Shift+X`). */
export function swapFillAndStroke(store: DocStore, view: ViewState, selection: Selection): void {
  const doc = store.getSnapshot().document;
  if (!doc) return;
  const styled = selectedStyledNodes(doc, selection.ids);
  const defStroke = defaultStyle("line", doc.colorMode).stroke!;
  if (styled.length > 0) {
    const edit = nodeEdits(store, selection.ids);
    void edit.apply("Intercambiar relleno y trazo", (node) => {
      if (!FILLED.has(node.type) && !STROKED.has(node.type)) return null;
      const oldFillColor = node.style.fill ?? node.style.fillGradient?.stops[0]?.color ?? null;
      const oldStrokeColor = node.style.stroke?.color ?? null;
      const nextFill = FILLED.has(node.type) ? oldStrokeColor : node.style.fill;
      const nextStroke =
        STROKED.has(node.type)
          ? oldFillColor
            ? { ...(node.style.stroke ?? defStroke), color: oldFillColor }
            : null
          : node.style.stroke;
      return {
        style: {
          fill: nextFill,
          ...(node.style.fillGradient ? { fillGradient: null } : {}),
          stroke: nextStroke,
        },
      };
    });
  }
  const cur = currentDefaultPaint(doc, view.getSnapshot().activePaint);
  const oldFill = cur.fill ?? cur.fillGradient?.stops[0]?.color ?? null;
  const oldStroke = cur.stroke?.color ?? null;
  view.setActivePaint({
    fill: oldStroke,
    fillGradient: null,
    stroke: oldFill ? { ...(cur.stroke ?? defStroke), color: oldFill } : null,
  });
}

/** Resets fill to white and stroke to black (`D`). */
export function resetDefaultPaint(store: DocStore, view: ViewState, selection: Selection): void {
  const doc = store.getSnapshot().document;
  if (!doc) return;
  const white = whiteFor(doc.colorMode);
  const black = blackFor(doc.colorMode);
  const defStroke = { ...defaultStyle("line", doc.colorMode).stroke!, color: black };
  const styled = selectedStyledNodes(doc, selection.ids);
  if (styled.length > 0) {
    const edit = nodeEdits(store, selection.ids);
    void edit.apply("Colores por defecto", (node) => {
      if (!FILLED.has(node.type) && !STROKED.has(node.type)) return null;
      return {
        style: {
          ...(FILLED.has(node.type) ? { fill: white, fillGradient: null } : {}),
          ...(STROKED.has(node.type) ? { stroke: { ...(node.style.stroke ?? defStroke), color: black } } : {}),
        },
      };
    });
  }
  view.setActivePaint({ fill: white, fillGradient: null, stroke: defStroke });
}
