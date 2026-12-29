import { deleteCommands, duplicateCommands, findNode, isEditable, isSelectable, moveCommands, type VectorDocument } from "@vector/core";
import { isDimensionNodeId } from "../edit/dimension";
import { execEdit, queueEdit } from "../edit/run-edit";
import type { Selection } from "../edit/selection";
import type { Action, ActionRegistry, EditorState } from "./registry";

/** Arrow keys move the selection by `view.prefs.nudgeMm` (or `nudgeShiftMm` with Shift). */

const hasDoc = (s: EditorState) => s.doc.document !== null;
const hasSelection = (s: EditorState) => s.doc.document !== null && s.selection.length > 0;

/** The selected ids still editable in `doc` (the selection may lag a document change). */
const live = (doc: VectorDocument, selection: Selection) => selection.ids.filter((id) => isEditable(doc, id));

const ARROWS: [key: string, dx: number, dy: number][] = [
  ["ArrowLeft", -1, 0],
  ["ArrowRight", 1, 0],
  ["ArrowUp", 0, -1],
  ["ArrowDown", 0, 1],
];

/** The Editar menu and the arrow keys. Replaces the placeholders. */
export function registerEditActions(r: ActionRegistry): void {
  const actions: Action[] = [
    {
      id: "edit.undo",
      label: "Deshacer",
      menu: "editar",
      shortcut: "Ctrl+Z",
      enabled: (s) => hasDoc(s) && s.doc.canUndo,
      run: ({ store }) => queueEdit(store, () => store.undo()),
    },
    {
      id: "edit.redo",
      label: "Rehacer",
      menu: "editar",
      shortcut: "Ctrl+Shift+Z",
      enabled: (s) => hasDoc(s) && s.doc.canRedo,
      run: ({ store }) => queueEdit(store, () => store.redo()),
    },
    {
      id: "edit.duplicate",
      label: "Duplicar",
      menu: "editar",
      shortcut: "Ctrl+D",
      enabled: hasSelection,
      run: ({ store, selection }) => {
        let copies: string[] = [];
        return execEdit(
          store,
          (doc) => {
            const { commands, newIds } = duplicateCommands(doc, live(doc, selection));
            copies = newIds;
            return commands;
          },
          "Duplicar",
        ).then((done) => {
          if (done) selection.set(copies);
        });
      },
    },
    {
      id: "edit.delete",
      label: "Eliminar",
      menu: "editar",
      shortcut: "Supr, Retroceso",
      enabled: hasSelection,
      run: ({ store, selection }) =>
        execEdit(store, (doc) => deleteCommands(doc, live(doc, selection)), "Eliminar").then(() => undefined),
    },
    {
      id: "edit.selectAll",
      label: "Seleccionar todo",
      menu: "editar",
      shortcut: "Ctrl+A",
      enabled: hasDoc,
      run: ({ store, selection }) => {
        const doc = store.getSnapshot().document;
        if (doc === null) return;
        // Inside a group, everything means its children.
        const scope = selection.scope === null ? null : findNode(doc, selection.scope)?.node;
        const all = scope?.type === "group" ? scope.children : doc.layers.flatMap((l) => l.children);
        selection.set(all.map((n) => n.id).filter((id) => isSelectable(doc, id)));
      },
    },
    {
      id: "edit.deselect",
      label: "Deseleccionar",
      menu: "editar",
      shortcut: "Esc",
      enabled: (s) => s.selection.length > 0,
      run: ({ selection }) => selection.clear(),
    },
  ];
  for (const [key, x, y] of ARROWS) {
    for (const [far, prefix] of [
      [false, ""],
      [true, "Shift+"],
    ] as const) {
      actions.push({
        id: `edit.nudge.${key}${prefix === "" ? "" : ".far"}`,
        label: "Mover",
        shortcut: `${prefix}${key}`,
        enabled: hasDoc,
        run: ({ store, selection, view }) => {
          // With nothing selected, arrow keys pan the canvas (40 px / 160 px with Shift).
          if (selection.ids.length === 0) {
            const px = far ? 160 : 40;
            view.viewport.panBy(-x * px, -y * px);
            return;
          }
          const prefs = view.getSnapshot().prefs;
          const step = far ? prefs.nudgeShiftMm : prefs.nudgeMm;
          return execEdit(
            store,
            (doc) => {
              const movable = live(doc, selection).filter((id) => !isDimensionNodeId(doc, id));
              return movable.length > 0 ? moveCommands(doc, movable, x * step, y * step) : [];
            },
            "Mover",
          ).then(() => undefined);
        },
      });
    }
  }
  for (const a of actions) r.register(a);
}
