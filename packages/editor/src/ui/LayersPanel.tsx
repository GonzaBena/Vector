import {
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import {
  createLayer,
  findContainer,
  findNode,
  isEditable,
  reparentCommands,
  type Command,
  type Layer,
  type SceneNode,
  type VectorDocument,
} from "@vector/core";
import type { ActionRegistry } from "../actions/registry";
import { useDocSnapshot, useDocStore } from "../doc/store-context";
import { execGuardedEdit } from "../edit/run-edit";
import type { Selection } from "../edit/selection";
import { ViewContext } from "../view/view-state";
import {
  actionEntry,
  ContextMenu,
  orderSubmenu,
  type ContextMenuEntry,
  type ContextMenuItem,
  type ContextMenuState,
} from "./ContextMenu";
import { Dialog } from "./dialogs/Dialog";
import { Field } from "./Field";
import { LABEL_COLORS } from "./label-colors";
import { LayerThumb } from "./LayerThumb";

type Props = { selection: Selection; registry?: ActionRegistry };

/** What the panel shows at the right of an object (and as its name when it has none). */
export function kindLabel(node: SceneNode): string {
  switch (node.type) {
    case "rect":
      return "rect";
    case "ellipse":
      return "elipse";
    case "line":
      return "línea";
    case "path":
      return "trazado";
    case "text":
      return "texto";
    case "image":
      return "imagen";
    case "reference":
      return "referencia";
    case "group":
      return node.clip ? "recorte" : "grupo";
  }
}

/** The name of a new layer: `Capa N`, N one more than the layers there are (skipping names in use). */
function newLayerName(doc: VectorDocument): string {
  const names = new Set(doc.layers.map((l) => l.name));
  let n = doc.layers.length + 1;
  while (names.has(`Capa ${n}`)) n++;
  return `Capa ${n}`;
}

/** One row of the tree, flattened: a layer (depth 0) or an object (depth ≥ 1). */
type RowData = {
  id: string;
  layer: Layer | null;
  node: SceneNode | null;
  depth: number;
  /** Hidden itself or inside something hidden. */
  dim: boolean;
};

type DragPayload = { kind: "layer" | "nodes"; ids: string[] };
type DropZone = "before" | "after" | "into";
type DropTarget =
  | { kind: "layer"; rowId: string; zone: "before" | "after"; layerId: string; index: number }
  | { kind: "nodes"; rowId: string; zone: DropZone; parentId: string; index: number; expandId?: string };

const DRAG_THRESHOLD_PX = 4;

function containsId(node: SceneNode, id: string): boolean {
  if (node.id === id) return true;
  return node.type === "group" && node.children.some((c) => containsId(c, id));
}

/** Finds which row sits under `clientY` and the vertical fraction (0..1) within it. */
function hitRow(list: HTMLUListElement, clientX: number, clientY: number, target: EventTarget | null): { id: string; frac: number } | null {
  const listRect = list.getBoundingClientRect();
  if (listRect.width > 0 && (clientX < listRect.left - 24 || clientX > listRect.right + 24)) return null;
  const items = list.querySelectorAll<HTMLLIElement>("li[data-row-id]");
  let anyMeasured = false;
  let best: { id: string; frac: number; dist: number } | null = null;
  for (const li of items) {
    const r = li.getBoundingClientRect();
    if (r.height <= 0) continue;
    anyMeasured = true;
    const dist = clientY < r.top ? r.top - clientY : clientY > r.bottom ? clientY - r.bottom : 0;
    if (dist <= 2 && (best === null || dist < best.dist)) {
      const frac = Math.max(0, Math.min(1, (clientY - r.top) / r.height));
      best = { id: li.dataset.rowId!, frac, dist };
      if (dist === 0) break;
    }
  }
  if (best !== null) return { id: best.id, frac: best.frac };
  if (!anyMeasured && target instanceof Element) {
    const li = target.closest<HTMLLIElement>("li[data-row-id]");
    if (li && list.contains(li)) return { id: li.dataset.rowId!, frac: 0.5 };
  }
  return null;
}

/** Computes a validated drop target for `drag` over `hitRowId` at vertical fraction `frac`, or null if invalid/no-op. */
function computeDrop(
  doc: VectorDocument,
  rows: readonly RowData[],
  drag: DragPayload,
  hitRowId: string,
  frac: number,
): DropTarget | null {
  const targetRow = rows.find((r) => r.id === hitRowId);
  if (targetRow === undefined) return null;

  if (drag.kind === "layer") {
    if (targetRow.layer === null) return null;
    const layerId = drag.ids[0]!;
    const from = doc.layers.findIndex((l) => l.id === layerId);
    const targetIdx = doc.layers.findIndex((l) => l.id === targetRow.id);
    if (from < 0 || targetIdx < 0) return null;
    const zone: "before" | "after" = frac < 0.5 ? "before" : "after";
    const slot = zone === "before" ? targetIdx + 1 : targetIdx;
    const index = from < slot ? slot - 1 : slot;
    if (index === from) return null;
    return { kind: "layer", rowId: targetRow.id, zone, layerId, index };
  }

  let zone: DropZone;
  let parentId: string;
  let index: number;
  let expandId: string | undefined;

  if (targetRow.layer !== null) {
    zone = "into";
    parentId = targetRow.layer.id;
    index = targetRow.layer.children.length;
    expandId = targetRow.layer.id;
  } else if (targetRow.node !== null && targetRow.node.type === "group") {
    if (frac < 1 / 3) {
      const found = findNode(doc, targetRow.id);
      if (!found) return null;
      zone = "before";
      parentId = found.parent.id;
      index = found.index + 1;
    } else if (frac > 2 / 3) {
      const found = findNode(doc, targetRow.id);
      if (!found) return null;
      zone = "after";
      parentId = found.parent.id;
      index = found.index;
    } else {
      zone = "into";
      parentId = targetRow.node.id;
      index = targetRow.node.children.length;
      expandId = targetRow.node.id;
    }
  } else if (targetRow.node !== null) {
    const found = findNode(doc, targetRow.id);
    if (!found) return null;
    zone = frac < 0.5 ? "before" : "after";
    parentId = found.parent.id;
    index = zone === "before" ? found.index + 1 : found.index;
  } else {
    return null;
  }

  const container = findContainer(doc, parentId);
  if (!container) return null;
  const targetLocked = "transform" in container ? !isEditable(doc, parentId) : container.locked;
  if (targetLocked) return null;

  const editable = drag.ids.filter((id) => isEditable(doc, id));
  if (editable.length === 0) return null;
  for (const id of editable) {
    const node = findNode(doc, id)?.node;
    if (node && containsId(node, parentId)) return null;
  }

  // Suppress indicator when the drop would leave all nodes in their exact current order.
  const movedSet = new Set(editable);
  if (editable.every((id) => findNode(doc, id)?.parent.id === parentId)) {
    const cur = container.children.map((c) => c.id);
    const slot = Math.max(0, Math.min(index, cur.length));
    const beforeCount = cur.slice(0, slot).filter((id) => movedSet.has(id)).length;
    const kept = cur.filter((id) => !movedSet.has(id));
    const base = slot - beforeCount;
    const movedInOrder = cur.filter((id) => movedSet.has(id));
    const desired = [...kept.slice(0, base), ...movedInOrder, ...kept.slice(base)];
    if (desired.every((id, i) => cur[i] === id)) return null;
  }

  return { kind: "nodes", rowId: targetRow.id, zone, parentId, index, ...(expandId !== undefined ? { expandId } : {}) };
}

/**
 * The document's layers and objects, front (top) to back (bottom): layers fold with the triangle
 * (groups start folded), the eye and the lock toggle visibility and locking, a click selects (Shift
 * adds), a double click renames, and "+ Capa" adds a layer above the active one.
 */
export function LayersPanel({ selection, registry }: Props) {
  const store = useDocStore();
  const view = useContext(ViewContext);
  const doc = useDocSnapshot().document;
  const ids = useSyncExternalStore(selection.onChange, () => selection.ids);
  const picked = useSyncExternalStore(selection.onChange, () => selection.pickedLayer);
  // Layers in this set are folded; groups in it are unfolded (groups start folded).
  const [flipped, setFlipped] = useState<ReadonlySet<string>>(() => new Set());
  const [renaming, setRenaming] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [dragVisual, setDragVisual] = useState<{ ids: ReadonlySet<string>; drop: DropTarget | null } | null>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const cleanupDragRef = useRef<(() => void) | null>(null);
  const suppressClickRef = useRef(false);
  const latestRef = useRef<{ doc: VectorDocument | null; rows: RowData[] }>({ doc: null, rows: [] });

  useEffect(() => () => cleanupDragRef.current?.(), []);

  const flip = (id: string) =>
    setFlipped((s) => {
      const next = new Set(s);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const rows: RowData[] = [];
  if (doc !== null) {
    const visit = (nodes: SceneNode[], depth: number, dim: boolean) => {
      for (let i = nodes.length - 1; i >= 0; i--) {
        const node = nodes[i]!;
        const hidden = dim || !node.visible;
        rows.push({ id: node.id, layer: null, node, depth, dim: hidden });
        if (node.type === "group" && flipped.has(node.id)) visit(node.children, depth + 1, hidden);
      }
    };
    for (let l = doc.layers.length - 1; l >= 0; l--) {
      const layer = doc.layers[l]!;
      rows.push({ id: layer.id, layer, node: null, depth: 0, dim: !layer.visible });
      if (!flipped.has(layer.id)) visit(layer.children, 1, !layer.visible);
    }
  }
  latestRef.current = { doc, rows };

  const startDrag = (row: RowData, e: ReactPointerEvent<HTMLLIElement>) => {
    if (e.button !== 0 || doc === null || renaming !== null) return;
    if ((e.target as HTMLElement).closest("button, input, .layer-rename")) return;

    let payload: DragPayload;
    if (row.layer !== null) {
      payload = { kind: "layer", ids: [row.id] };
    } else {
      if (!isEditable(doc, row.id)) return;
      const dragIds = selection.ids.includes(row.id) ? selection.ids.filter((id) => isEditable(doc, id)) : [row.id];
      if (dragIds.length === 0) return;
      payload = { kind: "nodes", ids: dragIds };
    }

    cleanupDragRef.current?.();
    const pointerId = e.pointerId ?? 0;
    const startX = e.clientX;
    const startY = e.clientY;
    const idSet = new Set(payload.ids);
    let active = false;
    let currentDrop: DropTarget | null = null;

    const finish = (commit: boolean) => {
      cleanupDragRef.current = null;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onKeyDown);
      const drop = currentDrop;
      const wasActive = active;
      active = false;
      currentDrop = null;
      setDragVisual(null);
      if (wasActive) {
        suppressClickRef.current = true;
        window.setTimeout(() => {
          suppressClickRef.current = false;
        }, 0);
      }
      if (!commit || !wasActive || drop === null) return;
      if (drop.kind === "layer") {
        const { layerId, index } = drop;
        void execGuardedEdit(
          store,
          (d): Command[] => {
            const from = d.layers.findIndex((l) => l.id === layerId);
            if (from < 0 || from === index) return [];
            return [{ type: "moveLayer", id: layerId, index }];
          },
          "Reordenar capa",
        );
      } else {
        const { parentId, index, expandId } = drop;
        const movedIds = payload.ids;
        void execGuardedEdit(
          store,
          (d): Command[] => reparentCommands(d, movedIds, parentId, index),
          "Reordenar",
        ).then((done) => {
          if (!done || expandId === undefined) return;
          const latest = store.getSnapshot().document;
          if (latest === null) return;
          const isLayer = latest.layers.some((l) => l.id === expandId);
          setFlipped((s) => {
            if (isLayer) {
              if (!s.has(expandId)) return s;
              const next = new Set(s);
              next.delete(expandId);
              return next;
            }
            if (s.has(expandId)) return s;
            const next = new Set(s);
            next.add(expandId);
            return next;
          });
        });
      }
    };

    const onMove = (ev: PointerEvent) => {
      if ((ev.pointerId ?? 0) !== pointerId) return;
      if (!active) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < DRAG_THRESHOLD_PX) return;
        active = true;
      }
      const list = listRef.current;
      const { doc: curDoc, rows: curRows } = latestRef.current;
      if (list === null || curDoc === null) {
        currentDrop = null;
        setDragVisual({ ids: idSet, drop: null });
        return;
      }
      const hit = hitRow(list, ev.clientX, ev.clientY, ev.target);
      currentDrop = hit === null ? null : computeDrop(curDoc, curRows, payload, hit.id, hit.frac);
      setDragVisual({ ids: idSet, drop: currentDrop });
    };

    const onUp = (ev: PointerEvent) => {
      if ((ev.pointerId ?? 0) !== pointerId) return;
      finish(true);
    };

    const onCancel = (ev: PointerEvent) => {
      if ((ev.pointerId ?? 0) !== pointerId) return;
      finish(false);
    };

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") finish(false);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("keydown", onKeyDown);
    cleanupDragRef.current = () => finish(false);
  };

  const toggle = (row: RowData, key: "visible" | "locked") => {
    const label = key === "visible" ? "Visibilidad" : "Bloqueo";
    void execGuardedEdit(
      store,
      (d): Command[] => {
        if (row.layer !== null) {
          const l = d.layers.find((x) => x.id === row.id);
          return l ? [{ type: "updateLayer", id: row.id, patch: { [key]: !l[key] } }] : [];
        }
        const n = findNode(d, row.id)?.node;
        return n ? [{ type: "updateNode", id: row.id, patch: { [key]: !n[key] } }] : [];
      },
      label,
    );
  };

  const rename = (row: RowData, text: string): boolean => {
    const name = text.trim();
    if (row.layer !== null && name === "") return false;
    void execGuardedEdit(
      store,
      (d): Command[] => {
        if (row.layer !== null) return d.layers.some((l) => l.id === row.id) ? [{ type: "updateLayer", id: row.id, patch: { name } }] : [];
        return findNode(d, row.id) ? [{ type: "updateNode", id: row.id, patch: { name } }] : [];
      },
      "Renombrar",
    );
    return true;
  };

  const select = (row: RowData, e: MouseEvent) => {
    if (doc === null) return;
    if (row.layer !== null) {
      selection.clear();
      selection.chooseLayer(row.id);
      return;
    }
    if (!isEditable(doc, row.id)) return;
    if (e.shiftKey) selection.toggle(row.id);
    else selection.set([row.id]);
  };

  const addLayer = () => {
    let created: string | null = null;
    void execGuardedEdit(
      store,
      (d): Command[] => {
        const layer = createLayer(newLayerName(d));
        const active = selection.activeLayer(d);
        const index = active === null ? d.layers.length : d.layers.findIndex((l) => l.id === active) + 1;
        created = layer.id;
        return [{ type: "createLayer", layer, index }];
      },
      "Nueva capa",
    ).then((done) => {
      if (!done || created === null) return;
      selection.clear();
      selection.chooseLayer(created);
    });
  };

  const deleteLayer = (id: string) => {
    setConfirm(null);
    void execGuardedEdit(
      store,
      (d): Command[] => {
        // A locked layer only changes its visibility, lock and name (it may have been locked meanwhile).
        const l = d.layers.find((x) => x.id === id);
        if (!l || l.locked) return [];
        return [...l.children.map((n): Command => ({ type: "deleteNode", id: n.id })), { type: "deleteLayer", id }];
      },
      "Eliminar capa",
    );
  };

  const askDelete = (layer: Layer) => {
    if (layer.locked) return;
    if (layer.children.length === 0) deleteLayer(layer.id);
    else setConfirm(layer.id);
  };

  /** Tags a layer or a group with `color`; null removes the tag. */
  const setLabel = (row: RowData, color: string | null) => {
    const command: Command = row.layer !== null
      ? { type: "updateLayer", id: row.id, patch: { labelColor: color } }
      : { type: "updateNode", id: row.id, patch: { labelColor: color } };
    void execGuardedEdit(store, () => [command], "Color de etiqueta");
  };

  const labelMenu = (row: RowData, current: string | undefined): ContextMenuItem => ({
    id: "row.label",
    label: "Color de etiqueta",
    submenu: [
      { id: "label.none", label: "Ninguno", checked: current === undefined, run: () => setLabel(row, null) },
      ...LABEL_COLORS.map(({ name, hex }) => ({
        id: `label.${hex}`,
        label: name,
        checked: current === hex,
        run: () => setLabel(row, hex),
      })),
    ],
  });

  const openRowMenu = (row: RowData, e: MouseEvent) => {
    if (doc === null) return;
    e.preventDefault();
    e.stopPropagation();
    if (row.layer !== null) {
      const layer = row.layer;
      selection.clear();
      selection.chooseLayer(layer.id);
      setContextMenu({
        x: e.clientX,
        y: e.clientY,
        items: [
          { id: "layer.rename", label: "Renombrar", run: () => setRenaming(layer.id) },
          { id: "layer.new", label: "Nueva capa", run: addLayer },
          labelMenu(row, layer.labelColor),
          { kind: "separator" },
          { id: "layer.visible", label: layer.visible ? "Ocultar" : "Mostrar", run: () => toggle(row, "visible") },
          { id: "layer.locked", label: layer.locked ? "Desbloquear" : "Bloquear", run: () => toggle(row, "locked") },
          { kind: "separator" },
          { id: "layer.delete", label: "Eliminar capa", disabled: layer.locked, danger: true, run: () => askDelete(layer) },
        ],
      });
      return;
    }
    const node = row.node!;
    if (isEditable(doc, node.id) && !selection.ids.includes(node.id)) selection.set([node.id]);
    const actx = view !== null ? { store, view, selection } : null;
    const state = view !== null ? { doc: store.getSnapshot(), view: view.getSnapshot(), selection: selection.ids } : null;
    const pick = (actionIds: string[]) =>
      registry === undefined || actx === null || state === null
        ? []
        : actionIds
            .map((id) => actionEntry(registry, id, state, actx))
            .filter((x): x is ContextMenuItem => x !== null);
    const items: ContextMenuEntry[] = [
      { id: "node.rename", label: "Renombrar", run: () => setRenaming(node.id) },
      ...pick(["edit.duplicate", "edit.delete"]),
      ...(node.type === "group" ? [labelMenu(row, node.labelColor)] : []),
    ];
    if (registry !== undefined && actx !== null && state !== null) {
      items.push(
        { kind: "separator" },
        ...pick(["object.group", "object.ungroup", "object.clip", "object.releaseClip"]),
        orderSubmenu(registry, state, actx),
      );
    }
    items.push(
      { kind: "separator" },
      { id: "node.visible", label: node.visible ? "Ocultar" : "Mostrar", run: () => toggle(row, "visible") },
      { id: "node.locked", label: node.locked ? "Desbloquear" : "Bloquear", run: () => toggle(row, "locked") },
    );
    setContextMenu({ x: e.clientX, y: e.clientY, items });
  };

  const confirming = doc?.layers.find((l) => l.id === confirm) ?? null;

  return (
    <>
      <div className="layers-head">
        <button type="button" className="btn" disabled={doc === null} onClick={addLayer}>
          + Capa
        </button>
      </div>
      <ul
        ref={listRef}
        className={dragVisual !== null ? "layers dragging" : "layers"}
        role="tree"
        aria-label="Capas"
        onClickCapture={(e) => {
          if (!suppressClickRef.current) return;
          suppressClickRef.current = false;
          e.stopPropagation();
          e.preventDefault();
        }}
      >
        {rows.map((row) => {
          const isLayer = row.layer !== null;
          const item = (row.layer ?? row.node)!;
          const container = isLayer || row.node?.type === "group";
          const open = container && (isLayer ? !flipped.has(row.id) : flipped.has(row.id));
          const chosen = isLayer ? ids.length === 0 && picked === row.id : ids.includes(row.id);
          const name = row.node ? row.node.name || kindLabel(row.node) : row.layer!.name;
          const meta = row.node ? kindLabel(row.node) : open ? null : String(row.layer!.children.length);
          const isDragging = dragVisual !== null && dragVisual.ids.has(row.id);
          const dropZone = dragVisual?.drop?.rowId === row.id ? dragVisual.drop.zone : null;
          const cls = [
            "layer-row",
            isLayer ? "layer" : "child",
            chosen && "selected",
            row.dim && "dim",
            isDragging && "dragging",
            dropZone !== null && `drop-${dropZone}`,
          ]
            .filter(Boolean)
            .join(" ");
          return (
            <li
              key={row.id}
              data-row-id={row.id}
              role="treeitem"
              aria-level={row.depth + 1}
              aria-selected={chosen}
              aria-expanded={container ? open : undefined}
              className={cls}
              data-label={(item as { labelColor?: string }).labelColor}
              style={{ paddingLeft: 6 + 16 * row.depth, "--label": (item as { labelColor?: string }).labelColor } as CSSProperties}
              onPointerDown={(e) => startDrag(row, e)}
              onClick={(e) => select(row, e)}
              onDoubleClick={() => setRenaming(row.id)}
              onContextMenu={(e) => openRowMenu(row, e)}
            >
              {container && (
                <button type="button" className="twisty" aria-label={open ? "Plegar" : "Desplegar"} onClick={stop(() => flip(row.id))}>
                  {open ? "▾" : "▸"}
                </button>
              )}
              {doc !== null && <LayerThumb doc={doc} item={item} />}
              {renaming === row.id ? (
                <Rename value={row.node ? (row.node.name ?? "") : row.layer!.name} onCommit={(t) => rename(row, t)} onDone={() => setRenaming(null)} />
              ) : (
                <span className="name">{name}</span>
              )}
              {meta !== null && <span className="meta">{meta}</span>}
              <span className="row-tools">
                {isLayer && (
                  <IconButton
                    label="Eliminar capa"
                    idle
                    disabled={row.layer!.locked}
                    title={row.layer!.locked ? LOCKED_LAYER : undefined}
                    onClick={() => askDelete(row.layer!)}
                  >
                    <path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />
                  </IconButton>
                )}
                <IconButton label={item.locked ? "Desbloquear" : "Bloquear"} idle={!item.locked} onClick={() => toggle(row, "locked")}>
                  <rect x="5" y="11" width="14" height="10" rx="2" />
                  <path d={item.locked ? "M8 11V7a4 4 0 0 1 8 0v4" : "M8 11V7a4 4 0 0 1 7.5-2"} />
                </IconButton>
                <IconButton label={item.visible ? "Ocultar" : "Mostrar"} idle={item.visible && !isLayer} onClick={() => toggle(row, "visible")}>
                  <path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z" />
                  <circle cx="12" cy="12" r="3" />
                  {!item.visible && <path d="M3 3l18 18" />}
                </IconButton>
              </span>
            </li>
          );
        })}
      </ul>
      {confirming && (
        <Dialog
          title="¿Eliminar la capa?"
          onCancel={() => setConfirm(null)}
          footer={
            <>
              <button type="button" className="btn" data-autofocus onClick={() => setConfirm(null)}>
                Cancelar
              </button>
              <button type="button" className="btn dan" onClick={() => deleteLayer(confirming.id)}>
                Eliminar
              </button>
            </>
          }
        >
          <p>
            <b>{confirming.name}</b> tiene{" "}
            {confirming.children.length === 1
              ? "1 objeto. Se elimina con la capa."
              : `${confirming.children.length} objetos. Se eliminan con la capa.`}
          </p>
        </Dialog>
      )}
      {contextMenu !== null && (
        <ContextMenu x={contextMenu.x} y={contextMenu.y} items={contextMenu.items} onClose={() => setContextMenu(null)} />
      )}
    </>
  );
}

/** A click handler that does not reach the row (which would select it). */
const stop = (fn: () => void) => (e: MouseEvent) => {
  e.stopPropagation();
  fn();
};

/** A row's icon toggle; `idle` ones show only while the pointer is over the row. */
const LOCKED_LAYER = "Desbloqueá la capa para eliminarla";

/** `title` replaces the label as tooltip (the reason a disabled button cannot act). */
function IconButton({
  label,
  idle,
  disabled,
  title,
  onClick,
  children,
}: {
  label: string;
  idle: boolean;
  disabled?: boolean;
  title?: string;
  onClick(): void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className={idle ? "row-tool idle" : "row-tool"}
      aria-label={label}
      title={title ?? label}
      disabled={disabled}
      onClick={stop(onClick)}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
        {children}
      </svg>
    </button>
  );
}

/** The name as a field: Enter or leaving it commits (Field), Esc cancels; either way it closes. */
function Rename({ value, onCommit, onDone }: { value: string; onCommit(text: string): boolean; onDone(): void }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => ref.current?.querySelector("input")?.focus(), []);
  return (
    <span
      ref={ref}
      className="name"
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === "Escape") onDone();
      }}
      onBlur={onDone}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <Field label="Nombre" value={value} onCommit={onCommit} className="vin layer-rename" />
    </span>
  );
}
