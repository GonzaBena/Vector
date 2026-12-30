import {
  applyCommand,
  booleanCommands,
  canBoolean,
  canCreateIsoView,
  canUngroup,
  clipCommands,
  findNode,
  groupCommands,
  isEditable,
  orderCommands,
  releaseClipCommands,
  toPathCommands,
  ungroupCommands,
  type BooleanOp,
  type Command,
  type GroupNode,
  type VectorDocument,
} from "@vector/core";
import { createIsoView } from "../edit/iso-view";
import { execEdit } from "../edit/run-edit";
import type { Selection } from "../edit/selection";
import type { Action, ActionRegistry, EditorState } from "./registry";

type Order = Parameters<typeof orderCommands>[2];

/** The selected ids still editable in `doc` (the selection may lag a document change). */
const live = (doc: VectorDocument, ids: readonly string[]) => ids.filter((id) => isEditable(doc, id));

/** The state's document and live selection; null without a document. */
function selected(s: EditorState): { doc: VectorDocument; ids: string[] } | null {
  const doc = s.doc.document;
  return doc === null ? null : { doc, ids: live(doc, s.selection) };
}

/** Two or more objects that share a parent (groupCommands' condition: same layer, same group). */
function canGroup(doc: VectorDocument, ids: string[]): boolean {
  if (ids.length < 2) return false;
  const parents = new Set(ids.map((id) => findNode(doc, id)?.parent.id));
  return parents.size === 1;
}

/** The selected groups that can be ungrouped with every child kept in place (see canUngroup). */
function ungroupable(doc: VectorDocument, ids: string[]): GroupNode[] {
  const out: GroupNode[] = [];
  for (const id of ids) {
    const n = findNode(doc, id)?.node;
    if (n?.type === "group" && canUngroup(doc, id)) out.push(n);
  }
  return out;
}

/** The selected clipping groups that can be released with every child kept in place. */
const releasable = (doc: VectorDocument, ids: string[]): GroupNode[] => ungroupable(doc, ids).filter((g) => g.clip);

const CANNOT_UNGROUP = "No se puede desagrupar: el grupo está estirado y su contenido rotado. Enderezá el grupo primero.";

const ORDER: [id: string, label: string, shortcut: string, where: Order][] = [
  ["object.forward", "Traer adelante", "Ctrl+]", "forward"],
  ["object.backward", "Enviar atrás", "Ctrl+[", "backward"],
  ["object.front", "Al frente", "Ctrl+Shift+]", "front"],
  ["object.back", "Al fondo", "Ctrl+Shift+[", "back"],
];

const PATHFINDER: [op: BooleanOp, label: string][] = [
  ["unite", "Unir"],
  ["subtract", "Restar (Menos frente)"],
  ["intersect", "Intersecar"],
  ["exclude", "Excluir"],
  ["divide", "Dividir"],
];

/** The Objeto menu: group, ungroup, stacking order, lock, hide and show, over the selection. */
export function registerObjectActions(r: ActionRegistry): void {
  const actions: Action[] = [
    {
      id: "object.group",
      label: "Agrupar",
      menu: "objeto",
      shortcut: "Ctrl+G",
      enabled: (s) => {
        const x = selected(s);
        return x !== null && canGroup(x.doc, x.ids);
      },
      run: ({ store, selection }) => {
        let group: string | null = null;
        return execEdit(
          store,
          (doc) => {
            const ids = live(doc, selection.ids);
            if (!canGroup(doc, ids)) return [];
            const batch = groupCommands(doc, ids);
            const create = batch.type === "batch" ? batch.commands[0] : undefined;
            group = create?.type === "createNode" ? create.node.id : null;
            return [batch];
          },
          "Agrupar",
        ).then((done) => {
          if (done && group !== null) selection.set([group]);
        });
      },
    },
    {
      id: "object.ungroup",
      label: "Desagrupar",
      menu: "objeto",
      shortcut: "Ctrl+Shift+G",
      enabled: (s) => {
        const x = selected(s);
        return x !== null && ungroupable(x.doc, x.ids).length > 0;
      },
      title: (s) => {
        const x = selected(s);
        if (x === null || ungroupable(x.doc, x.ids).length > 0) return undefined;
        const blocked = x.ids.some((id) => findNode(x.doc, id)?.node.type === "group" && !canUngroup(x.doc, id));
        return blocked ? CANNOT_UNGROUP : undefined;
      },
      run: ({ store, selection }) => {
        let next: string[] = [];
        return execEdit(
          store,
          (doc) => {
            const ids = live(doc, selection.ids);
            const groups = ungroupable(doc, ids);
            // Each ungroup shifts its siblings: build each one against the document the previous left.
            // A group inside another selected one may stop being representable once the outer one
            // is gone: it is then left as it is.
            const commands: Command[] = [];
            const freed = new Map<string, string[]>();
            let d = doc;
            for (const g of groups) {
              if (!canUngroup(d, g.id)) continue;
              const c = ungroupCommands(d, g.id);
              d = applyCommand(d, c).doc;
              commands.push(c);
              freed.set(g.id, g.children.map((n) => n.id));
            }
            next = ids.flatMap((id) => freed.get(id) ?? [id]);
            return commands;
          },
          "Desagrupar",
        ).then((done) => {
          // A freed child that is locked never enters the selection (a hidden one does).
          const doc = store.getSnapshot().document;
          if (done && doc !== null) selection.set(live(doc, next));
        });
      },
    },
    {
      // What a double click on the group does; not in a menu.
      id: "object.enter",
      label: "Entrar al grupo",
      enabled: (s) => {
        const x = selected(s);
        return x !== null && x.ids.length === 1 && findNode(x.doc, x.ids[0]!)?.node.type === "group";
      },
      run: ({ selection }) => {
        const [id] = selection.ids;
        if (id !== undefined) selection.enter(id);
      },
    },
    {
      id: "object.clip",
      label: "Crear máscara de recorte",
      menu: "objeto",
      shortcut: "Ctrl+7",
      enabled: (s) => {
        const x = selected(s);
        return x !== null && canGroup(x.doc, x.ids);
      },
      run: ({ store, selection }) => {
        let group: string | null = null;
        return execEdit(
          store,
          (doc) => {
            const ids = live(doc, selection.ids);
            if (!canGroup(doc, ids)) return [];
            const made = clipCommands(doc, ids);
            group = made.groupId;
            // Images in older documents may carry the legacy `fit: "fill"` default: keep their
            // placed size/position when clipping unless the user explicitly opts into Cubrir/Encajar.
            const maskId = ids
              .map((id) => findNode(doc, id)!)
              .reduce((a, b) => (b.index > a.index ? b : a)).node.id;
            const keepCmds: Command[] = ids
              .filter((id) => id !== maskId)
              .flatMap((id): Command[] => {
                const n = findNode(doc, id)?.node;
                return n?.type === "image" && n.fit !== "keep" ? [{ type: "updateNode", id, patch: { fit: "keep" } }] : [];
              });
            return [made.command, ...keepCmds];
          },
          "Máscara de recorte",
        ).then((done) => {
          if (done && group !== null) selection.set([group]);
        });
      },
    },
    {
      id: "object.releaseClip",
      label: "Soltar máscara",
      menu: "objeto",
      shortcut: "Ctrl+Alt+7",
      enabled: (s) => {
        const x = selected(s);
        return x !== null && releasable(x.doc, x.ids).length > 0;
      },
      run: ({ store, selection }) => {
        let next: string[] = [];
        return execEdit(
          store,
          (doc) => {
            const ids = live(doc, selection.ids);
            // Each release shifts its siblings: build each against the document the previous left.
            const commands: Command[] = [];
            const freed = new Map<string, string[]>();
            let d = doc;
            for (const g of releasable(doc, ids)) {
              if (!canUngroup(d, g.id)) continue;
              const c = releaseClipCommands(d, g.id);
              d = applyCommand(d, c).doc;
              commands.push(c);
              freed.set(g.id, g.children.map((n) => n.id));
            }
            next = ids.flatMap((id) => freed.get(id) ?? [id]);
            return commands;
          },
          "Soltar máscara",
        ).then((done) => {
          const doc = store.getSnapshot().document;
          if (done && doc !== null) selection.set(live(doc, next));
        });
      },
    },
    {
      id: "object.toPath",
      label: "Convertir a trayecto",
      menu: "objeto",
      shortcut: "Ctrl+Shift+O",
      enabled: (s) => {
        const x = selected(s);
        return x !== null && toPathCommands(x.doc, x.ids).length > 0;
      },
      run: ({ store, selection }) =>
        execEdit(store, (doc) => toPathCommands(doc, live(doc, selection.ids)), "Convertir a trayecto").then(() => undefined),
    },
    {
      id: "object.pathfinder",
      label: "Buscatrazos",
      menu: "objeto",
      enabled: (s) => {
        const x = selected(s);
        return x !== null && canBoolean(x.doc, x.ids);
      },
      submenu: () =>
        PATHFINDER.map(([op, label]) => ({
          id: `object.pathfinder.${op}`,
          label,
          run: ({ store, selection }) => {
            let resultId: string | null = null;
            void execEdit(
              store,
              (doc) => {
                const res = booleanCommands(doc, live(doc, selection.ids), op);
                resultId = res.resultId;
                return res.commands;
              },
              `Buscatrazos: ${label}`,
            ).then((done) => {
              if (done && resultId !== null) selection.set([resultId]);
            });
          },
        })),
      run: () => {},
    },
    {
      id: "object.isoView",
      label: "Crear vista isométrica",
      menu: "objeto",
      enabled: (s) => {
        const x = selected(s);
        return x !== null && canCreateIsoView(x.doc, x.ids);
      },
      run: ({ store, selection }) => createIsoView(store, selection),
    },
    ...ORDER.map(
      ([id, label, shortcut, where]): Action => ({
        id,
        label,
        menu: "objeto",
        shortcut,
        enabled: (s) => {
          const x = selected(s);
          return x !== null && x.ids.length > 0 && orderCommands(x.doc, x.ids, where).length > 0;
        },
        run: ({ store, selection }) =>
          execEdit(store, (doc) => orderCommands(doc, live(doc, selection.ids), where), label).then(() => undefined),
      }),
    ),
    {
      id: "object.lock",
      label: "Bloquear",
      menu: "objeto",
      enabled: (s) => (selected(s)?.ids.length ?? 0) > 0,
      run: ({ store, selection }) =>
        execEdit(store, (doc) => patchAll(doc, selection, { locked: true }), "Bloqueo").then(() => undefined),
    },
    // Ocultar and Mostrar touch only the objects they change: with nothing to change they are
    // disabled, and a step never holds a no-op (no empty undo step).
    {
      id: "object.hide",
      label: "Ocultar",
      menu: "objeto",
      enabled: (s) => {
        const x = selected(s);
        return x !== null && withVisibility(x.doc, x.ids, true).length > 0;
      },
      run: ({ store, selection }) =>
        execEdit(store, (doc) => setVisible(doc, selection, false), "Visibilidad").then(() => undefined),
    },
    {
      id: "object.show",
      label: "Mostrar",
      menu: "objeto",
      enabled: (s) => {
        const x = selected(s);
        return x !== null && withVisibility(x.doc, x.ids, false).length > 0;
      },
      run: ({ store, selection }) =>
        execEdit(store, (doc) => setVisible(doc, selection, true), "Visibilidad").then(() => undefined),
    },
  ];
  for (const a of actions) r.register(a);
}

/** `patch` on every selected object still editable in `doc` (deleted or locked ones are skipped; hidden ones are kept). */
function patchAll(doc: VectorDocument, selection: Selection, patch: Record<string, unknown>): Command[] {
  return live(doc, selection.ids).map((id): Command => ({ type: "updateNode", id, patch }));
}

/** The ids whose own `visible` is `visible`. */
const withVisibility = (doc: VectorDocument, ids: string[], visible: boolean) =>
  ids.filter((id) => findNode(doc, id)?.node.visible === visible);

/** Shows or hides the selected objects still editable in `doc` that are not so already. */
function setVisible(doc: VectorDocument, selection: Selection, visible: boolean): Command[] {
  return withVisibility(doc, live(doc, selection.ids), !visible).map((id): Command => ({ type: "updateNode", id, patch: { visible } }));
}
