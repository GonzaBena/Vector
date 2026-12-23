import {
  alignCommands,
  alignTargets,
  findNode,
  isSelectable,
  selectionBox,
  type Box,
  type SceneNode,
  type VectorDocument,
} from "@vector/core";
import { shortcutLabel, type ActionContext, type ActionRegistry, type EditorState } from "../../actions/registry";
import { execGuardedEdit } from "../../edit/run-edit";
import type { MeasureText } from "../../tools/types";
import { frameGeometry, ROTATE_RADIUS_PX } from "../../view/handles";
import type { Viewport } from "../../view/viewport";
import { ALIGN } from "../AlignSection";
import { actionEntry, effectsSubmenu, orderSubmenu, type ContextMenuEntry, type ContextMenuItem } from "../ContextMenu";

/** What the floating toolbar offers for a selection. No React here. */

export type BarKind = "image" | "text" | "shape" | "group" | "clip" | "multi" | "other";
export type IconName =
  | "trace" | "removeBg" | "replace" | "ungroup" | "enter" | "releaseClip" | "group" | "align" | "unite" | "clip" | "toPath";

export type BarItem = {
  id: string;
  label: string;
  /** The button's tooltip. */
  tip: string;
  icon: IconName | null;
  disabled: boolean;
  run?(): void;
  /** Opens this menu instead of running. */
  menu?: ContextMenuEntry[];
};

const SHAPES = new Set<SceneNode["type"]>(["rect", "ellipse", "line", "path"]);

/** Which bar `ids` get; null when there is nothing to see (no objects, or all of them hidden). */
export function barKind(doc: VectorDocument, ids: readonly string[]): BarKind | null {
  if (!ids.some((id) => isSelectable(doc, id))) return null;
  const nodes = ids.flatMap((id) => findNode(doc, id)?.node ?? []);
  if (nodes.every((n) => n.type === "text")) return "text";
  if (nodes.length > 1) return "multi";
  const node = nodes[0]!;
  if (node.type === "image") return "image";
  if (node.type === "group") return node.clip ? "clip" : "group";
  return SHAPES.has(node.type) ? "shape" : "other";
}

/** `[action, label, icon]` of the bar's buttons; "align" and "unite" open a menu. */
type Spec = [action: string, label: string, icon: IconName];
const SPECS: Record<BarKind, Spec[]> = {
  image: [
    ["image.trace", "Calcar…", "trace"],
    ["image.removeBackground", "Quitar fondo…", "removeBg"],
    ["image.replace", "Reemplazar…", "replace"],
  ],
  group: [
    ["object.ungroup", "Desagrupar", "ungroup"],
    ["object.enter", "Entrar", "enter"],
  ],
  clip: [
    ["object.releaseClip", "Soltar máscara", "releaseClip"],
    ["object.enter", "Entrar", "enter"],
  ],
  multi: [
    ["object.group", "Agrupar", "group"],
    ["align", "Alinear", "align"],
    ["object.pathfinder", "Unir", "unite"],
    ["object.clip", "Recorte", "clip"],
  ],
  shape: [["object.toPath", "A trayecto", "toPath"]],
  text: [],
  other: [],
};

type Build = [registry: ActionRegistry, state: EditorState, ctx: ActionContext, measure: MeasureText];

function alignItem(state: EditorState, ctx: ActionContext, measure: MeasureText): ContextMenuItem {
  const doc = state.doc.document;
  const ids = state.selection;
  return {
    id: "bar.align",
    label: "Alinear",
    disabled: doc === null || alignTargets(doc, ids, measure).length < 2,
    submenu: ALIGN.map(({ mode, label }) => ({
      id: `bar.align.${mode}`,
      label,
      run: () => void execGuardedEdit(ctx.store, (d) => alignCommands(d, ids, mode, "selection", measure), label),
    })),
  };
}

export function barItems(kind: BarKind, ...[registry, state, ctx, measure]: Build): BarItem[] {
  return SPECS[kind].flatMap(([id, label, icon]): BarItem[] => {
    if (id === "align") {
      const { disabled = false, submenu } = alignItem(state, ctx, measure);
      return [{ id: "bar.align", label, tip: "Alinear entre sí", icon, disabled, menu: submenu! }];
    }
    const a = registry.get(id);
    if (a === undefined) return [];
    const keys = shortcutLabel(a.shortcut);
    const item = {
      id,
      label,
      tip: a.title?.(state) ?? (keys ? `${a.label} (${keys})` : a.label),
      icon,
      disabled: !a.enabled(state),
    };
    if (a.submenu === undefined) return [{ ...item, run: () => void a.run(ctx) }];
    const menu = a.submenu(state).map(
      (s): ContextMenuItem => ({ id: s.id, label: s.label, disabled: s.disabled ?? false, run: () => s.run(ctx) }),
    );
    return [{ ...item, menu }];
  });
}

/** The ⋯ menu. */
export function moreItems(kind: BarKind, ...[registry, state, ctx, measure]: Build): ContextMenuEntry[] {
  const pick = (id: string, overrides?: Parameters<typeof actionEntry>[4]) => actionEntry(registry, id, state, ctx, overrides) ?? [];
  const several: ContextMenuEntry[] =
    kind === "text" && state.selection.length > 1
      ? [pick("object.group"), alignItem(state, ctx, measure), { kind: "separator" as const }].flat()
      : [];
  return [
    several,
    pick("edit.duplicate"),
    orderSubmenu(registry, state, ctx),
    effectsSubmenu(registry, state, ctx),
    pick("object.lock"),
    { kind: "separator" as const },
    pick("edit.delete", { danger: true }),
  ].flat();
}

/**
 * The selection as seen on the canvas (CSS px of the viewport): the upright box around its turned
 * outline, taller where the rotation circle sticks out above or below, so the bar leaves it free.
 */
export function selectionScreenBox(
  doc: VectorDocument,
  ids: readonly string[],
  viewport: Viewport,
  measure: MeasureText,
): Box | null {
  const sel = selectionBox(doc, [...ids], measure);
  if (sel === null) return null;
  const { corners, rotate } = frameGeometry(sel, viewport);
  const xs = corners.map((p) => p.x);
  const ys = [...corners.map((p) => p.y), rotate.y - ROTATE_RADIUS_PX, rotate.y + ROTATE_RADIUS_PX];
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  return { x: left, y: top, width: Math.max(...xs) - left, height: Math.max(...ys) - top };
}
