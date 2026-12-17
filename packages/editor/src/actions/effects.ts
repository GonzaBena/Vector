import { findNode, isEditable, isOutlineActive, type Command, type EffectKind } from "@vector/core";
import { execGuardedEdit } from "../edit/run-edit";
import type { FileFlows } from "./file";
import type { ActionRegistry, EditorState } from "./registry";

/** Editable selected node ids that can receive live effects (excludes references). */
export function editableEffectTargets(s: EditorState): string[] {
  const doc = s.doc.document;
  if (doc === null) return [];
  const out: string[] = [];
  for (const id of s.selection) {
    if (!isEditable(doc, id)) continue;
    const node = findNode(doc, id)?.node;
    if (node && node.type !== "reference") out.push(id);
  }
  return out;
}

function hasAnyEffect(s: EditorState): boolean {
  const doc = s.doc.document;
  if (doc === null) return false;
  return editableEffectTargets(s).some((id) => {
    const fx = findNode(doc, id)?.node.effects;
    return fx !== undefined && Object.keys(fx).length > 0;
  });
}

function expandableOutlineNodeId(s: EditorState): string | null {
  const doc = s.doc.document;
  if (doc === null) return null;
  const targets = editableEffectTargets(s);
  if (targets.length !== 1) return null;
  const id = targets[0]!;
  const node = findNode(doc, id)?.node;
  return node && isOutlineActive(node.effects?.outline) ? id : null;
}

const EFFECT_ITEMS: { id: string; tab: EffectKind; label: string }[] = [
  { id: "effects.outline", tab: "outline", label: "Borde / Contorno…" },
  { id: "effects.blur", tab: "blur", label: "Desenfoque…" },
  { id: "effects.dropShadow", tab: "dropShadow", label: "Sombra paralela…" },
  { id: "effects.outerGlow", tab: "outerGlow", label: "Resplandor exterior…" },
  { id: "effects.colorAdjust", tab: "colorAdjust", label: "Ajustes de color…" },
];

/** Registers the top-level "Efectos" menu actions (non-destructive node effects). */
export function registerEffectActions(r: ActionRegistry, flows: FileFlows): void {
  const hasTargets = (s: EditorState) => editableEffectTargets(s).length > 0;
  const disabledHint = (s: EditorState) => (hasTargets(s) ? undefined : "Seleccioná al menos un objeto");

  for (const item of EFFECT_ITEMS) {
    r.register({
      id: item.id,
      label: item.label,
      menu: "efectos",
      enabled: hasTargets,
      title: disabledHint,
      checked: (s) => {
        const doc = s.doc.document;
        if (!doc) return false;
        const targets = editableEffectTargets(s);
        return targets.length > 0 && targets.some((id) => findNode(doc, id)?.node.effects?.[item.tab]?.enabled === true);
      },
      run: () => flows.show({ kind: "effects", tab: item.tab }),
    });
  }

  r.register({
    id: "effects.expandOutline",
    label: "Expandir contorno a trazado",
    menu: "efectos",
    enabled: (s) => expandableOutlineNodeId(s) !== null,
    title: (s) =>
      expandableOutlineNodeId(s) !== null
        ? "Convierte el borde/contorno en un trazado Bézier editable (línea de corte)"
        : "Seleccioná un objeto con efecto Borde / Contorno activo",
    run: async (ctx) => {
      const id = expandableOutlineNodeId({
        doc: ctx.store.getSnapshot(),
        view: ctx.view.getSnapshot(),
        selection: ctx.selection.ids,
      });
      if (!id) return;
      try {
        const res = await ctx.store.op<{ pathId: string }>({ op: "expandOutline", nodeId: id });
        if (res.pathId) ctx.selection.set([res.pathId]);
      } catch (e: unknown) {
        ctx.store.reportError(e);
      }
    },
  });

  r.register({
    id: "effects.clearAll",
    label: "Quitar todos los efectos",
    menu: "efectos",
    enabled: hasAnyEffect,
    title: (s) => (hasAnyEffect(s) ? undefined : "La selección no tiene efectos aplicados"),
    run: (ctx) => {
      const ids = ctx.selection.ids;
      void execGuardedEdit(
        ctx.store,
        (doc) => {
          const cmds: Command[] = [];
          for (const id of ids) {
            if (!isEditable(doc, id)) continue;
            const node = findNode(doc, id)?.node;
            if (node?.effects && Object.keys(node.effects).length > 0) {
              cmds.push({ type: "updateNode", id, patch: { effects: null } });
            }
          }
          return cmds;
        },
        "Quitar efectos",
      );
    },
  });
}
