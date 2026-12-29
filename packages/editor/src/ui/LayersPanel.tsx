import {
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import {
  applyCommand,
  canUngroup,
  createGroup,
  createLayer,
  deleteCommands,
  findContainer,
  findNode,
  groupCommands,
  isEditable,
  reparentCommands,
  ungroupCommands,
  type BlendMode,
  type Command,
  type GroupNode,
  type Layer,
  type SceneNode,
  type VectorDocument,
} from "@vector/core";
import type { ActionRegistry } from "../actions/registry";
import { useDocSnapshot, useDocStore } from "../doc/store-context";
import {
  agentMentionBus,
  formatLayerMention,
  formatNodeMention,
  isOverAgentDropzone,
  nodeDisplayName,
} from "../edit/agent-context";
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
import { BLEND_MODE_GROUPS, BLEND_MODE_LABELS } from "./blend-modes";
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
  /** True when this row is the clipping mask (`children[0]` of a `clip: true` group). */
  isClipMask?: boolean;
  /** Color of the owning layer (so children show a subtle Illustrator-style color rail). */
  layerColor: string | undefined;
};

type DragPayload = { kind: "layer" | "nodes"; ids: string[] };
type DropZone = "before" | "after" | "into";
type DropTarget =
  | { kind: "layer"; rowId: string; zone: "before" | "after"; layerId: string; index: number }
  | { kind: "nodes"; rowId: string; zone: DropZone; parentId: string; index: number; expandId?: string };

const DRAG_THRESHOLD_PX = 4;

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

const noopSubscribe = () => () => {};

/**
 * Computes the next `flipped` set with all ancestor layers and groups of `targetIds` (plus
 * `scope` itself and its ancestors) unfolded. Returns `current` unchanged when already open.
 */
function unfoldForSelection(
  doc: VectorDocument,
  current: ReadonlySet<string>,
  targetIds: readonly string[],
  scope: string | null,
): ReadonlySet<string> {
  if (targetIds.length === 0 && scope === null) return current;
  const want = new Set(targetIds);
  if (scope !== null) want.add(scope);

  let next: Set<string> | null = null;
  const openLayer = (id: string) => {
    const set = next ?? current;
    if (!set.has(id)) return;
    if (next === null) next = new Set(current);
    next.delete(id);
  };
  const openGroup = (id: string) => {
    const set = next ?? current;
    if (set.has(id)) return;
    if (next === null) next = new Set(current);
    next.add(id);
  };

  const walk = (nodes: readonly SceneNode[]): boolean => {
    let found = false;
    for (const node of nodes) {
      let matched = want.has(node.id);
      if (node.type === "group") {
        if (node.id === scope) openGroup(node.id);
        if (walk(node.children)) {
          openGroup(node.id);
          matched = true;
        }
      }
      if (matched) found = true;
    }
    return found;
  };

  for (const layer of doc.layers) {
    if (walk(layer.children)) openLayer(layer.id);
  }

  return next ?? current;
}

function findRowElement(list: HTMLUListElement, id: string): HTMLLIElement | null {
  for (const el of list.children) {
    if (el instanceof HTMLLIElement && el.dataset.rowId === id) return el;
  }
  return null;
}

/**
 * Scrolls `row` into view inside `list` without scrolling outer ancestors.
 * Does nothing when `row` is already completely visible inside `list`; otherwise centers it
 * vertically in `list` (falling back to `scrollIntoView` when layout metrics are unavailable).
 */
function revealRow(list: HTMLUListElement, row: HTMLLIElement): void {
  const listRect = list.getBoundingClientRect();
  const rowRect = row.getBoundingClientRect();
  if (listRect.height > 0 && rowRect.height > 0) {
    if (rowRect.top >= listRect.top && rowRect.bottom <= listRect.bottom) return;
    const viewportH = list.clientHeight > 0 ? list.clientHeight : listRect.height;
    const offset = rowRect.top - listRect.top + list.scrollTop;
    list.scrollTop = Math.max(0, offset - (viewportH - rowRect.height) / 2);
    return;
  }
  if (typeof row.scrollIntoView === "function") {
    row.scrollIntoView({ block: "center", inline: "nearest" });
  }
}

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

  const dropIndexFor = (found: { parent: Layer | GroupNode; index: number }, z: "before" | "after"): number => {
    const inClip = "clip" in found.parent && found.parent.clip;
    if (!inClip) return z === "before" ? found.index + 1 : found.index;
    // In a clip group, index 0 (the mask) is displayed on top, followed by children[n-1..1].
    const maskId = found.parent.children[0]?.id;
    const draggingMask = maskId !== undefined && drag.ids.includes(maskId);
    if (found.index === 0) {
      if (z === "before") return 0;
      return draggingMask ? 0 : found.parent.children.length;
    }
    if (z === "before") {
      if (draggingMask && found.index === found.parent.children.length - 1) return 0;
      return found.index + 1;
    }
    if (draggingMask && found.index === 1) return 2;
    return found.index;
  };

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
      index = dropIndexFor(found, "before");
    } else if (frac > 2 / 3) {
      const found = findNode(doc, targetRow.id);
      if (!found) return null;
      zone = "after";
      parentId = found.parent.id;
      index = dropIndexFor(found, "after");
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
    index = dropIndexFor(found, zone);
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
 * Illustrator-style Layers panel:
 * - Layers and objects front (top) to back (bottom), with clickable color dots and inherited layer color rails.
 * - Double-click any layer or object to rename inline.
 * - Click, Ctrl/Cmd+click (toggle), and Shift+click (range) multi-select BOTH objects and layers.
 * - Bottom studio toolbar for Grouping, Ungrouping, adding a layer, and Deleting selected objects or layers.
 */
export function LayersPanel({ selection, registry }: Props) {
  const store = useDocStore();
  const view = useContext(ViewContext);
  const doc = useDocSnapshot().document;
  const ids = useSyncExternalStore(selection.onChange, () => selection.ids);
  const scope = useSyncExternalStore(selection.onChange, () => selection.scope);
  const pickedLayers = useSyncExternalStore(selection.onChange, () => selection.pickedLayers);
  const capasCollapsed = useSyncExternalStore(
    view ? view.layout.subscribe : noopSubscribe,
    () => view?.layout.getSnapshot().collapsed.includes("capas") ?? false,
  );
  // Layers in this set are folded; groups in it are unfolded (groups start folded).
  const [flipped, setFlipped] = useState<ReadonlySet<string>>(() => new Set());
  const [renaming, setRenaming] = useState<string | null>(null);
  const [editingTarget, setEditingTarget] = useState<{ kind: "layer" | "group"; id: string } | null>(null);
  const [confirmIds, setConfirmIds] = useState<string[] | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [colorPopover, setColorPopover] = useState<{ row: RowData; x: number; y: number } | null>(null);
  const [dragVisual, setDragVisual] = useState<{ ids: ReadonlySet<string>; drop: DropTarget | null } | null>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const anchorRef = useRef<string | null>(null);
  const cleanupDragRef = useRef<(() => void) | null>(null);
  const suppressClickRef = useRef(false);
  const latestRef = useRef<{ doc: VectorDocument | null; rows: RowData[] }>({ doc: null, rows: [] });
  const prevSelRef = useRef<{ ids: readonly string[]; scope: string | null }>({ ids: [], scope: null });
  const panelSelIdsRef = useRef<readonly string[] | null>(null);
  const pendingScrollIdRef = useRef<string | null>(null);

  useEffect(() => () => cleanupDragRef.current?.(), []);

  // When selection changes from outside the panel (canvas click, entering a group, Nodes tool,
  // Variables panel, etc.), unfold ancestor layers/groups and queue scrolling the item into view.
  useLayoutEffect(() => {
    if (doc === null) return;
    const prev = prevSelRef.current;
    const selChanged = !sameIds(ids, prev.ids) || scope !== prev.scope;
    if (!selChanged) return;
    prevSelRef.current = { ids, scope };

    if (panelSelIdsRef.current === ids) {
      panelSelIdsRef.current = null;
      return;
    }
    panelSelIdsRef.current = null;

    const scopeEntered = scope !== null && scope !== prev.scope;
    if (ids.length === 0 && !scopeEntered) {
      pendingScrollIdRef.current = null;
      return;
    }

    const prevSet = new Set(prev.ids);
    const newlyAdded = ids.filter((id) => !prevSet.has(id));
    pendingScrollIdRef.current = newlyAdded.at(-1) ?? ids.at(-1) ?? scope;

    setFlipped((cur) => unfoldForSelection(doc, cur, ids, scope));
  }, [doc, ids, scope]);

  // Once the target row is in the DOM (after any unfolding) and Capas is open, scroll it into view.
  useLayoutEffect(() => {
    const targetId = pendingScrollIdRef.current;
    if (targetId === null || capasCollapsed) return;
    const list = listRef.current;
    if (list === null) return;
    const rowEl = findRowElement(list, targetId);
    if (rowEl === null) return;
    pendingScrollIdRef.current = null;
    revealRow(list, rowEl);
  }, [doc, flipped, ids, scope, capasCollapsed]);

  const flip = (id: string) =>
    setFlipped((s) => {
      const next = new Set(s);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const rows: RowData[] = [];
  if (doc !== null) {
    const visit = (nodes: SceneNode[], depth: number, dim: boolean, layerColor: string | undefined, inClip = false) => {
      const pushNode = (node: SceneNode, isClipMask: boolean) => {
        const hidden = dim || !node.visible;
        const color = node.type === "group" && node.labelColor ? node.labelColor : layerColor;
        rows.push({
          id: node.id,
          layer: null,
          node,
          depth,
          dim: hidden,
          ...(isClipMask ? { isClipMask: true } : {}),
          layerColor: color,
        });
        if (node.type === "group" && flipped.has(node.id)) visit(node.children, depth + 1, hidden, color, node.clip);
      };
      if (inClip && nodes.length > 0) {
        // Illustrator convention: inside a clipping group, the mask (children[0]) sits on top,
        // and the clipped content sits below it front-to-back (children[n-1..1]).
        pushNode(nodes[0]!, true);
        for (let i = nodes.length - 1; i >= 1; i--) pushNode(nodes[i]!, false);
        return;
      }
      for (let i = nodes.length - 1; i >= 0; i--) pushNode(nodes[i]!, false);
    };
    for (let l = doc.layers.length - 1; l >= 0; l--) {
      const layer = doc.layers[l]!;
      rows.push({ id: layer.id, layer, node: null, depth: 0, dim: !layer.visible, layerColor: layer.labelColor });
      if (!flipped.has(layer.id)) visit(layer.children, 1, !layer.visible, layer.labelColor);
    }
  }
  latestRef.current = { doc, rows };

  const activeLayerIds = ids.length === 0 ? pickedLayers.filter((id) => doc?.layers.some((l) => l.id === id)) : [];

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
    let agentHoverMention: { label: string; text: string } | null = null;

    const buildDragMention = (curDoc: VectorDocument): { label: string; text: string } | null => {
      if (payload.kind === "layer") {
        const layer = curDoc.layers.find((l) => l.id === payload.ids[0]);
        return layer ? { label: `capa «${layer.name}»`, text: formatLayerMention(layer) } : null;
      }
      const nodes = payload.ids
        .map((id) => findNode(curDoc, id)?.node)
        .filter((n): n is SceneNode => n !== undefined);
      if (nodes.length === 0) return null;
      if (nodes.length === 1) {
        const n = nodes[0]!;
        return { label: `«${nodeDisplayName(n)}»`, text: formatNodeMention(n) };
      }
      return {
        label: `${nodes.length} objetos`,
        text: nodes.map((n) => formatNodeMention(n).trim()).join(" ") + " ",
      };
    };

    const finish = (commit: boolean) => {
      cleanupDragRef.current = null;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onKeyDown);
      const drop = currentDrop;
      const mentionDrop = agentHoverMention;
      const wasActive = active;
      active = false;
      currentDrop = null;
      agentHoverMention = null;
      agentMentionBus.setPointerDrag(null);
      setDragVisual(null);
      if (wasActive) {
        suppressClickRef.current = true;
        window.setTimeout(() => {
          suppressClickRef.current = false;
        }, 0);
      }
      if (!commit || !wasActive) return;
      if (drop === null && mentionDrop !== null) {
        agentMentionBus.emitMention(mentionDrop.label, mentionDrop.text);
        return;
      }
      if (drop === null) return;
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
          (d): Command[] => {
            const cmds = reparentCommands(d, movedIds, parentId, index);
            const dest = findContainer(d, parentId);
            // Moving a legacy fit:"fill" image into or within a clip group should keep its placed size.
            if (dest && "clip" in dest && dest.clip) {
              for (const id of movedIds) {
                const n = findNode(d, id)?.node;
                if (n?.type === "image" && n.fit !== "keep") {
                  cmds.push({ type: "updateNode", id, patch: { fit: "keep" } });
                }
              }
            }
            return cmds;
          },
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
      if (currentDrop === null && isOverAgentDropzone(ev.clientX, ev.clientY)) {
        const mention = buildDragMention(curDoc);
        agentHoverMention = mention;
        agentMentionBus.setPointerDrag(mention ? { ...mention, over: true } : null);
      } else {
        agentHoverMention = null;
        agentMentionBus.setPointerDrag(null);
      }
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

  const toggleLayersProp = (layerIds: readonly string[], key: "visible" | "locked", value: boolean) => {
    const label = key === "visible" ? "Visibilidad" : "Bloqueo";
    void execGuardedEdit(
      store,
      (d): Command[] =>
        layerIds.flatMap((id): Command[] => {
          const l = d.layers.find((x) => x.id === id);
          return l && l[key] !== value ? [{ type: "updateLayer", id, patch: { [key]: value } }] : [];
        }),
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
    const isMeta = e.ctrlKey || e.metaKey;

    if (row.layer !== null) {
      if (isMeta) {
        selection.toggleLayer(row.id);
        anchorRef.current = row.id;
        return;
      }
      if (e.shiftKey) {
        const layerRows = rows.filter((r) => r.layer !== null);
        const anchorId = anchorRef.current ?? selection.pickedLayer;
        const aIdx = anchorId !== null ? layerRows.findIndex((r) => r.id === anchorId) : -1;
        const bIdx = layerRows.findIndex((r) => r.id === row.id);
        if (aIdx >= 0 && bIdx >= 0) {
          const [lo, hi] = aIdx <= bIdx ? [aIdx, bIdx] : [bIdx, aIdx];
          selection.setLayers(layerRows.slice(lo, hi + 1).map((r) => r.id));
          return;
        }
        selection.toggleLayer(row.id);
        anchorRef.current = row.id;
        return;
      }
      selection.setLayers([row.id]);
      anchorRef.current = row.id;
      return;
    }

    if (!isEditable(doc, row.id)) return;
    if (isMeta) {
      selection.toggle(row.id);
      panelSelIdsRef.current = selection.ids;
      anchorRef.current = row.id;
      return;
    }
    if (e.shiftKey) {
      const nodeRows = rows.filter((r) => r.node !== null);
      const anchorId = anchorRef.current ?? selection.ids.at(-1) ?? null;
      const aIdx = anchorId !== null ? nodeRows.findIndex((r) => r.id === anchorId) : -1;
      const bIdx = nodeRows.findIndex((r) => r.id === row.id);
      if (aIdx >= 0 && bIdx >= 0) {
        const [lo, hi] = aIdx <= bIdx ? [aIdx, bIdx] : [bIdx, aIdx];
        const range = nodeRows
          .slice(lo, hi + 1)
          .map((r) => r.id)
          .filter((id) => isEditable(doc, id));
        selection.set(range);
        panelSelIdsRef.current = selection.ids;
        return;
      }
      selection.toggle(row.id);
      panelSelIdsRef.current = selection.ids;
      anchorRef.current = row.id;
      return;
    }
    selection.set([row.id]);
    panelSelIdsRef.current = selection.ids;
    anchorRef.current = row.id;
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
      selection.setLayers([created]);
      anchorRef.current = created;
    });
  };

  const deleteLayersNow = (layerIds: readonly string[]) => {
    setConfirmIds(null);
    const idSet = new Set(layerIds);
    void execGuardedEdit(
      store,
      (d): Command[] => {
        // Locked layers are never deleted (a layer may have been locked while confirming).
        const targets = d.layers.filter((l) => idSet.has(l.id) && !l.locked);
        if (targets.length === 0) return [];
        const cmds: Command[] = [];
        for (const l of targets) {
          for (const n of l.children) cmds.push({ type: "deleteNode", id: n.id });
          cmds.push({ type: "deleteLayer", id: l.id });
        }
        return cmds;
      },
      layerIds.length > 1 ? "Eliminar capas" : "Eliminar capa",
    );
  };

  const askDeleteLayers = (layersToDelete: readonly Layer[]) => {
    const unlocked = layersToDelete.filter((l) => !l.locked);
    if (unlocked.length === 0) return;
    if (unlocked.every((l) => l.children.length === 0)) {
      deleteLayersNow(unlocked.map((l) => l.id));
    } else {
      setConfirmIds(unlocked.map((l) => l.id));
    }
  };

  const askDelete = (layer: Layer) => askDeleteLayers([layer]);

  /** Groups selected objects (same or different parents) OR merges/groups multiple selected layers. */
  const groupSelection = () => {
    if (doc === null) return;
    if (ids.length >= 2) {
      let createdGroup: string | null = null;
      void execGuardedEdit(
        store,
        (d): Command[] => {
          const liveIds = ids.filter((id) => isEditable(d, id));
          if (liveIds.length < 2) return [];
          const parents = new Set(liveIds.map((id) => findNode(d, id)?.parent.id));
          if (parents.size === 1) {
            const batch = groupCommands(d, liveIds);
            const create = batch.type === "batch" ? batch.commands[0] : undefined;
            createdGroup = create?.type === "createNode" ? create.node.id : null;
            return [batch];
          }
          // Cross-layer / cross-parent grouping: place the new group in the topmost selected object's layer.
          const topId = liveIds.at(-1)!;
          const topFound = findNode(d, topId);
          if (!topFound) return [];
          const group = createGroup([]);
          createdGroup = group.id;
          const createCmd: Command = { type: "createNode", parentId: topFound.parent.id, index: topFound.index + 1, node: group };
          const nextDoc = applyCommand(d, createCmd).doc;
          const moveCmds = reparentCommands(nextDoc, liveIds, group.id, 0);
          return [createCmd, ...moveCmds];
        },
        "Agrupar",
      ).then((done) => {
        if (done && createdGroup !== null) selection.set([createdGroup]);
      });
      return;
    }

    if (activeLayerIds.length >= 2) {
      let createdGroup: string | null = null;
      let keptLayerId: string | null = null;
      const targetSet = new Set(activeLayerIds);
      void execGuardedEdit(
        store,
        (d): Command[] => {
          const unlocked = d.layers.filter((l) => targetSet.has(l.id) && !l.locked);
          if (unlocked.length < 2) return [];
          const topLayer = unlocked.at(-1)!;
          const others = unlocked.slice(0, -1);
          keptLayerId = topLayer.id;

          const childIds = unlocked.flatMap((l) => l.children.map((c) => c.id)).filter((id) => isEditable(d, id));
          const cmds: Command[] = [];
          let curDoc = d;

          if (childIds.length > 0) {
            const group = createGroup([], { name: topLayer.name });
            createdGroup = group.id;
            const createCmd: Command = { type: "createNode", parentId: topLayer.id, index: topLayer.children.length, node: group };
            curDoc = applyCommand(curDoc, createCmd).doc;
            cmds.push(createCmd);
            const moveCmds = reparentCommands(curDoc, childIds, group.id, 0);
            for (const c of moveCmds) curDoc = applyCommand(curDoc, c).doc;
            cmds.push(...moveCmds);
          }

          for (const other of others) {
            const liveOther = curDoc.layers.find((l) => l.id === other.id);
            if (!liveOther) continue;
            // Only delete layers that have no remaining locked children.
            if (liveOther.children.length === 0) {
              cmds.push({ type: "deleteLayer", id: other.id });
            }
          }
          return cmds;
        },
        "Agrupar capas",
      ).then((done) => {
        if (!done) return;
        if (createdGroup !== null) selection.set([createdGroup]);
        else if (keptLayerId !== null) selection.setLayers([keptLayerId]);
      });
    }
  };

  const ungroupSelection = () => {
    if (doc === null || ids.length === 0) return;
    let nextIds: string[] = [];
    void execGuardedEdit(
      store,
      (d): Command[] => {
        const liveIds = ids.filter((id) => isEditable(d, id));
        const groups = liveIds
          .map((id) => findNode(d, id)?.node)
          .filter((n): n is GroupNode => n?.type === "group" && canUngroup(d, n.id));
        if (groups.length === 0) return [];
        const cmds: Command[] = [];
        const freed = new Map<string, string[]>();
        let cur = d;
        for (const g of groups) {
          if (!canUngroup(cur, g.id)) continue;
          const c = ungroupCommands(cur, g.id);
          cur = applyCommand(cur, c).doc;
          cmds.push(c);
          freed.set(g.id, g.children.map((n) => n.id));
        }
        nextIds = liveIds.flatMap((id) => freed.get(id) ?? [id]);
        return cmds;
      },
      "Desagrupar",
    ).then((done) => {
      const latest = store.getSnapshot().document;
      if (done && latest !== null) selection.set(nextIds.filter((id) => isEditable(latest, id)));
    });
  };

  const deleteSelection = () => {
    if (doc === null) return;
    if (ids.length > 0) {
      void execGuardedEdit(
        store,
        (d) => deleteCommands(d, ids.filter((id) => isEditable(d, id))),
        "Eliminar",
      );
      return;
    }
    if (activeLayerIds.length > 0) {
      const targets = doc.layers.filter((l) => activeLayerIds.includes(l.id));
      askDeleteLayers(targets);
    }
  };

  /** Tags a layer, multiple selected layers, or one/more selected groups with `color`; null removes the tag. */
  const setLabel = (row: RowData, color: string | null) => {
    if (row.layer !== null) {
      const targetIds =
        activeLayerIds.length > 1 && activeLayerIds.includes(row.id) ? activeLayerIds : [row.id];
      const commands: Command[] = targetIds.map((id) => ({
        type: "updateLayer",
        id,
        patch: { labelColor: color },
      }));
      void execGuardedEdit(store, () => commands, "Color de etiqueta");
      return;
    }
    const groupIds =
      doc !== null && ids.length > 1 && ids.includes(row.id)
        ? ids.filter((id) => findNode(doc, id)?.node.type === "group")
        : [row.id];
    const targets = groupIds.length > 0 ? groupIds : [row.id];
    const commands: Command[] = targets.map((id) => ({
      type: "updateNode",
      id,
      patch: { labelColor: color },
    }));
    void execGuardedEdit(store, () => commands, "Color de etiqueta");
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

  const openColorPopover = (row: RowData, e: MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    const r = e.currentTarget.getBoundingClientRect();
    setColorPopover((cur) => (cur?.row.id === row.id ? null : { row, x: r.left, y: r.bottom + 4 }));
  };

  const openRowMenu = (row: RowData, e: MouseEvent) => {
    if (doc === null) return;
    e.preventDefault();
    e.stopPropagation();
    setColorPopover(null);

    if (row.layer !== null) {
      const layer = row.layer;
      const inMulti = activeLayerIds.length > 1 && activeLayerIds.includes(layer.id);
      if (!inMulti) {
        selection.setLayers([layer.id]);
        anchorRef.current = layer.id;
      }

      if (inMulti) {
        const selectedLayers = doc.layers.filter((l) => activeLayerIds.includes(l.id));
        const unlocked = selectedLayers.filter((l) => !l.locked);
        const anyVisible = selectedLayers.some((l) => l.visible);
        const anyUnlocked = unlocked.length > 0;
        const commonColor = selectedLayers.every((l) => l.labelColor === layer.labelColor) ? layer.labelColor : undefined;
        setContextMenu({
          x: e.clientX,
          y: e.clientY,
          items: [
            { id: "layers.group", label: `Agrupar ${selectedLayers.length} capas`, disabled: unlocked.length < 2, run: groupSelection },
            labelMenu(row, commonColor),
            { kind: "separator" },
            {
              id: "layers.visible",
              label: anyVisible ? "Ocultar seleccionadas" : "Mostrar seleccionadas",
              run: () => toggleLayersProp(activeLayerIds, "visible", !anyVisible),
            },
            {
              id: "layers.locked",
              label: anyUnlocked ? "Bloquear seleccionadas" : "Desbloquear seleccionadas",
              run: () => toggleLayersProp(activeLayerIds, "locked", anyUnlocked),
            },
            { kind: "separator" },
            {
              id: "layers.delete",
              label: `Eliminar ${selectedLayers.length} capas`,
              disabled: unlocked.length === 0,
              danger: true,
              run: () => askDeleteLayers(selectedLayers),
            },
          ],
        });
        return;
      }

      setContextMenu({
        x: e.clientX,
        y: e.clientY,
        items: [
          { id: "layer.options", label: "Opciones de capa…", run: () => setEditingTarget({ kind: "layer", id: layer.id }) },
          { id: "layer.rename", label: "Renombrar", run: () => setRenaming(layer.id) },
          { id: "layer.new", label: "Nueva capa", run: addLayer },
          {
            id: "layer.mention",
            label: "Mencionar en Agente",
            run: () => {
              view?.setAgentPanel(true);
              agentMentionBus.emitMention(`capa «${layer.name}»`, formatLayerMention(layer));
            },
          },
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
    if (isEditable(doc, node.id) && !selection.ids.includes(node.id)) {
      selection.set([node.id]);
      panelSelIdsRef.current = selection.ids;
    }
    const actx = view !== null ? { store, view, selection } : null;
    const state = view !== null ? { doc: store.getSnapshot(), view: view.getSnapshot(), selection: selection.ids } : null;
    const pick = (actionIds: string[]) =>
      registry === undefined || actx === null || state === null
        ? []
        : actionIds
            .map((id) => actionEntry(registry, id, state, actx))
            .filter((x): x is ContextMenuItem => x !== null);
    const items: ContextMenuEntry[] = [
      ...(node.type === "group"
        ? [{ id: "node.options", label: "Opciones de grupo…", run: () => setEditingTarget({ kind: "group", id: node.id }) }]
        : []),
      { id: "node.rename", label: "Renombrar", run: () => setRenaming(node.id) },
      {
        id: "node.mention",
        label: "Mencionar en Agente",
        run: () => {
          view?.setAgentPanel(true);
          agentMentionBus.emitMention(`«${nodeDisplayName(node)}»`, formatNodeMention(node));
        },
      },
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

  const onTreeKeyDown = (e: ReactKeyboardEvent<HTMLUListElement>) => {
    if (renaming !== null || doc === null) return;
    if ((e.key === "Delete" || e.key === "Backspace") && activeLayerIds.length > 0) {
      e.preventDefault();
      e.stopPropagation();
      deleteSelection();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "g" && !e.shiftKey && activeLayerIds.length >= 2) {
      e.preventDefault();
      e.stopPropagation();
      groupSelection();
      return;
    }
    if (e.key === "F2") {
      const targetId = ids.length === 1 ? ids[0]! : activeLayerIds.length === 1 ? activeLayerIds[0]! : null;
      if (targetId !== null) {
        e.preventDefault();
        setRenaming(targetId);
      }
    }
  };

  const editableSelectedNodes = doc === null ? [] : ids.filter((id) => isEditable(doc, id));
  const unlockedSelectedLayers =
    doc === null ? [] : doc.layers.filter((l) => activeLayerIds.includes(l.id) && !l.locked);

  const canGroupSel = editableSelectedNodes.length >= 2 || unlockedSelectedLayers.length >= 2;
  const canUngroupSel =
    doc !== null &&
    editableSelectedNodes.some((id) => {
      const n = findNode(doc, id)?.node;
      return n?.type === "group" && canUngroup(doc, id);
    });
  const canDeleteSel = editableSelectedNodes.length > 0 || unlockedSelectedLayers.length > 0;

  const selectionSummary =
    editableSelectedNodes.length > 1
      ? `${editableSelectedNodes.length} objetos`
      : activeLayerIds.length > 1
        ? `${activeLayerIds.length} capas`
        : null;

  const confirmingLayers =
    confirmIds === null || doc === null ? [] : doc.layers.filter((l) => confirmIds.includes(l.id));
  const confirmingObjects = confirmingLayers.reduce((sum, l) => sum + l.children.length, 0);
  const editingItem = (() => {
    if (editingTarget === null || doc === null) return null;
    if (editingTarget.kind === "layer") {
      const layer = doc.layers.find((l) => l.id === editingTarget.id);
      return layer ? ({ kind: "layer", layer } as const) : null;
    }
    const found = findNode(doc, editingTarget.id)?.node;
    return found && found.type === "group" ? ({ kind: "group", group: found } as const) : null;
  })();

  const saveContainerOptions = (
    target: { kind: "layer" | "group"; id: string },
    patch: { name?: string; labelColor?: string | null; visible?: boolean; locked?: boolean },
    label: string,
  ) => {
    setEditingTarget(null);
    if (Object.keys(patch).length === 0) return;
    void execGuardedEdit(
      store,
      (d): Command[] => {
        if (target.kind === "layer") {
          return d.layers.some((l) => l.id === target.id) ? [{ type: "updateLayer", id: target.id, patch }] : [];
        }
        return findNode(d, target.id)?.node.type === "group" ? [{ type: "updateNode", id: target.id, patch }] : [];
      },
      label,
    );
  };

  const blendTarget = (() => {
    if (!doc) return null;
    if (ids.length > 0) {
      const selectedNodes = ids.flatMap((id) => findNode(doc, id)?.node ?? []);
      if (selectedNodes.length === 0) return null;
      const first = selectedNodes[0]!.blendMode ?? "normal";
      const mixed = selectedNodes.some((n) => (n.blendMode ?? "normal") !== first);
      return {
        kind: "nodes" as const,
        value: mixed ? ("__mixed__" as const) : first,
        disabled: selectedNodes.every((n) => !isEditable(doc, n.id)),
      };
    }
    const targetLayerIds = activeLayerIds.length > 0 ? activeLayerIds : doc.layers[0] ? [doc.layers[0].id] : [];
    const targetLayers = doc.layers.filter((l) => targetLayerIds.includes(l.id));
    if (targetLayers.length === 0) return null;
    const first = targetLayers[0]!.blendMode ?? "normal";
    const mixed = targetLayers.some((l) => (l.blendMode ?? "normal") !== first);
    return {
      kind: "layers" as const,
      layerIds: targetLayers.map((l) => l.id),
      value: mixed ? ("__mixed__" as const) : first,
      disabled: targetLayers.every((l) => l.locked),
    };
  })();

  const applyLayerOrNodeBlend = (next: BlendMode) => {
    if (!blendTarget) return;
    const patchValue = next === "normal" ? null : next;
    void execGuardedEdit(
      store,
      (d): Command[] => {
        if (blendTarget.kind === "nodes") {
          const out: Command[] = [];
          for (const id of ids) {
            const node = findNode(d, id)?.node;
            if (!node || !isEditable(d, id)) continue;
            if ((node.blendMode ?? "normal") === next) continue;
            out.push({ type: "updateNode", id, patch: { blendMode: patchValue } });
          }
          return out;
        }
        const out: Command[] = [];
        for (const id of blendTarget.layerIds) {
          const layer = d.layers.find((l) => l.id === id);
          if (!layer || layer.locked) continue;
          if ((layer.blendMode ?? "normal") === next) continue;
          out.push({ type: "updateLayer", id, patch: { blendMode: patchValue } });
        }
        return out;
      },
      "Modo de fusión",
    );
  };

  return (
    <div className="layers-wrap">
      {doc !== null && (
        <div className="layers-blend-bar">
          <span className="layers-blend-lbl">Fusión</span>
          <select
            className="vin layers-blend-select"
            aria-label="Modo de fusión de capa"
            disabled={!blendTarget || blendTarget.disabled}
            value={blendTarget?.value ?? "normal"}
            onChange={(e) => {
              const v = e.currentTarget.value;
              if (v !== "__mixed__") applyLayerOrNodeBlend(v as BlendMode);
            }}
          >
            {blendTarget?.value === "__mixed__" && (
              <option value="__mixed__" disabled>
                Mixto
              </option>
            )}
            {BLEND_MODE_GROUPS.map((g) => (
              <optgroup key={g.label} label={g.label}>
                {g.modes.map((m) => (
                  <option key={m} value={m}>
                    {BLEND_MODE_LABELS[m]}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </div>
      )}
      <ul
        ref={listRef}
        className={dragVisual !== null ? "layers dragging" : "layers"}
        role="tree"
        aria-label="Capas"
        tabIndex={0}
        onKeyDown={onTreeKeyDown}
        onClickCapture={(e) => {
          if (!suppressClickRef.current) return;
          suppressClickRef.current = false;
          e.stopPropagation();
          e.preventDefault();
        }}
      >
        {rows.map((row) => {
          const isLayer = row.layer !== null;
          const isGroup = row.node?.type === "group";
          const item = (row.layer ?? row.node)!;
          const container = isLayer || isGroup;
          const open = container && (isLayer ? !flipped.has(row.id) : flipped.has(row.id));
          const chosen = isLayer ? activeLayerIds.includes(row.id) : ids.includes(row.id);
          const name = row.node ? row.node.name || kindLabel(row.node) : row.layer!.name;
          const meta = row.node ? kindLabel(row.node) : open ? null : String(row.layer!.children.length);
          const isDragging = dragVisual !== null && dragVisual.ids.has(row.id);
          const dropZone = dragVisual?.drop?.rowId === row.id ? dragVisual.drop.zone : null;
          const ownLabel = (item as { labelColor?: string }).labelColor;
          const railColor = ownLabel ?? row.layerColor;
          const cls = [
            "layer-row",
            isLayer ? "layer" : "child",
            row.isClipMask && "clip-mask",
            chosen && "selected",
            row.dim && "dim",
            isDragging && "dragging",
            dropZone !== null && `drop-${dropZone}`,
            !isLayer && ownLabel === undefined && railColor !== undefined && "inherited-label",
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
              data-label={ownLabel}
              style={
                {
                  paddingLeft: 8 + 14 * row.depth,
                  "--label": railColor,
                } as CSSProperties
              }
              onPointerDown={(e) => startDrag(row, e)}
              onClick={(e) => select(row, e)}
              onDoubleClick={() => {
                if (isLayer) setEditingTarget({ kind: "layer", id: row.id });
                else if (isGroup) setEditingTarget({ kind: "group", id: row.id });
                else setRenaming(row.id);
              }}
              onContextMenu={(e) => openRowMenu(row, e)}
            >
              {container ? (
                <button
                  type="button"
                  className={open ? "twisty is-open" : "twisty"}
                  aria-label={open ? "Plegar" : "Desplegar"}
                  title={open ? "Plegar" : "Desplegar"}
                  onClick={stop(() => flip(row.id))}
                  onDoubleClick={(e) => e.stopPropagation()}
                >
                  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M6 4l4 4-4 4" />
                  </svg>
                </button>
              ) : (
                <span className="twisty-spacer" aria-hidden="true" />
              )}
              {(isLayer || isGroup) && (
                <button
                  type="button"
                  className={`layer-color-dot${ownLabel ? " has-color" : ""}`}
                  aria-label={`Color de etiqueta de ${name}`}
                  title="Cambiar color de etiqueta"
                  style={ownLabel ? { background: ownLabel } : undefined}
                  onClick={(e) => openColorPopover(row, e)}
                  onDoubleClick={(e) => e.stopPropagation()}
                />
              )}
              {doc !== null && <LayerThumb doc={doc} item={item} />}
              {renaming === row.id ? (
                <Rename
                  value={row.node ? (row.node.name ?? "") : row.layer!.name}
                  onCommit={(t) => rename(row, t)}
                  onDone={() => setRenaming(null)}
                />
              ) : (
                <span className="name" title={row.isClipMask ? `${name} (máscara de recorte)` : name}>
                  {name}
                </span>
              )}
              {item.blendMode && item.blendMode !== "normal" && (
                <span className="layer-blend-badge" title={`Modo de fusión: ${BLEND_MODE_LABELS[item.blendMode]}`}>
                  {BLEND_MODE_LABELS[item.blendMode]}
                </span>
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

      <div className="layers-foot" role="toolbar" aria-label="Acciones de capas">
        <button type="button" className="btn layers-add-btn" disabled={doc === null} onClick={addLayer}>
          + Capa
        </button>
        {selectionSummary !== null && <span className="layers-sel-count">{selectionSummary}</span>}
        <div className="layers-foot-actions">
          <button
            type="button"
            className="foot-icon-btn"
            aria-label="Agrupar selección"
            title="Agrupar selección (Ctrl+G)"
            disabled={!canGroupSel}
            onClick={groupSelection}
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="2.2" y="2.2" width="5.2" height="5.2" rx="1" />
              <rect x="8.6" y="8.6" width="5.2" height="5.2" rx="1" />
              <path d="M9.5 3.2h4v4M6.5 12.8h-4v-4" strokeDasharray="1.8 1.6" />
            </svg>
          </button>
          <button
            type="button"
            className="foot-icon-btn"
            aria-label="Desagrupar selección"
            title="Desagrupar selección (Ctrl+Shift+G)"
            disabled={!canUngroupSel}
            onClick={ungroupSelection}
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="2" y="2" width="5.2" height="5.2" rx="1" />
              <rect x="8.8" y="8.8" width="5.2" height="5.2" rx="1" />
              <path d="M11 2.8 13.4 2.8M13.4 2.8 13.4 5.2M5 13.2 2.6 13.2M2.6 13.2 2.6 10.8" />
            </svg>
          </button>
          <button
            type="button"
            className="foot-icon-btn dan"
            aria-label="Eliminar selección"
            title="Eliminar selección (Supr)"
            disabled={!canDeleteSel}
            onClick={deleteSelection}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />
            </svg>
          </button>
        </div>
      </div>

      {colorPopover !== null && (
        <LabelColorPopover
          x={colorPopover.x}
          y={colorPopover.y}
          current={((colorPopover.row.layer ?? colorPopover.row.node) as { labelColor?: string }).labelColor}
          onPick={(hex) => {
            setLabel(colorPopover.row, hex);
            setColorPopover(null);
          }}
          onClose={() => setColorPopover(null)}
        />
      )}

      {confirmingLayers.length > 0 && (
        <Dialog
          title={confirmingLayers.length === 1 ? "¿Eliminar la capa?" : `¿Eliminar ${confirmingLayers.length} capas?`}
          onCancel={() => setConfirmIds(null)}
          footer={
            <>
              <button type="button" className="btn" data-autofocus onClick={() => setConfirmIds(null)}>
                Cancelar
              </button>
              <button
                type="button"
                className="btn dan"
                onClick={() => deleteLayersNow(confirmingLayers.map((l) => l.id))}
              >
                Eliminar
              </button>
            </>
          }
        >
          {confirmingLayers.length === 1 ? (
            <p>
              <b>{confirmingLayers[0]!.name}</b> tiene{" "}
              {confirmingLayers[0]!.children.length === 1
                ? "1 objeto. Se elimina con la capa."
                : `${confirmingLayers[0]!.children.length} objetos. Se eliminan con la capa.`}
            </p>
          ) : (
            <p>
              Las <b>{confirmingLayers.length} capas</b> seleccionadas contienen{" "}
              {confirmingObjects === 1
                ? "1 objeto. Se elimina con ellas."
                : `${confirmingObjects} objetos. Se eliminan con ellas.`}
            </p>
          )}
        </Dialog>
      )}

      {editingItem !== null && (
        <ContainerOptionsDialog
          key={`${editingItem.kind}:${editingItem.kind === "layer" ? editingItem.layer.id : editingItem.group.id}`}
          item={editingItem}
          onSave={(patch, label) =>
            saveContainerOptions(
              {
                kind: editingItem.kind,
                id: editingItem.kind === "layer" ? editingItem.layer.id : editingItem.group.id,
              },
              patch,
              label,
            )
          }
          onCancel={() => setEditingTarget(null)}
        />
      )}

      {contextMenu !== null && (
        <ContextMenu x={contextMenu.x} y={contextMenu.y} items={contextMenu.items} onClose={() => setContextMenu(null)} />
      )}
    </div>
  );
}

/** Illustrator-style Options modal opened by double-clicking a layer or group row. */
function ContainerOptionsDialog({
  item,
  onSave,
  onCancel,
}: {
  item: { kind: "layer"; layer: Layer } | { kind: "group"; group: GroupNode };
  onSave(patch: { name?: string; labelColor?: string | null; visible?: boolean; locked?: boolean }, label: string): void;
  onCancel(): void;
}) {
  const isLayer = item.kind === "layer";
  const target = isLayer ? item.layer : item.group;
  const initialName = isLayer ? item.layer.name : (item.group.name ?? "");
  const [name, setName] = useState(initialName);
  const [labelColor, setLabelColor] = useState<string | null>(target.labelColor ?? null);
  const [visible, setVisible] = useState(target.visible);
  const [locked, setLocked] = useState(target.locked);
  const inputRef = useRef<HTMLInputElement>(null);

  useLayoutEffect(() => {
    inputRef.current?.select();
  }, []);

  const trimmed = name.trim();
  const valid = !isLayer || trimmed !== "";
  const colorName = labelColor === null ? "Ninguno" : (LABEL_COLORS.find((c) => c.hex === labelColor)?.name ?? labelColor);
  const objectCount = target.children.length;
  const subtitle = objectCount === 1 ? "1 objeto" : `${objectCount} objetos`;
  const title = isLayer ? "Opciones de capa" : "Opciones de grupo";

  const submit = () => {
    if (!valid) return;
    const patch: { name?: string; labelColor?: string | null; visible?: boolean; locked?: boolean } = {};
    if (trimmed !== initialName) patch.name = trimmed;
    if ((labelColor ?? undefined) !== target.labelColor) patch.labelColor = labelColor;
    if (visible !== target.visible) patch.visible = visible;
    if (locked !== target.locked) patch.locked = locked;
    const keys = Object.keys(patch);
    const label = keys.length === 1 && keys[0] === "name" ? "Renombrar" : title;
    onSave(patch, label);
  };

  return (
    <Dialog
      title={title}
      subtitle={subtitle}
      onCancel={onCancel}
      onDefault={submit}
      canDefault={valid}
      footer={
        <>
          <button type="button" className="btn" onClick={onCancel}>
            Cancelar
          </button>
          <button type="button" className="btn pri" disabled={!valid} onClick={submit}>
            Guardar
          </button>
        </>
      }
    >
      <div className="layer-options-form">
        <label className="lbl">
          Nombre
          <input
            ref={inputRef}
            className="vin"
            data-autofocus
            placeholder={isLayer ? undefined : kindLabel(item.group)}
            value={name}
            aria-invalid={!valid}
            onChange={(e) => setName(e.target.value)}
          />
        </label>

        <div className="lbl">
          <span className="layer-options-color-head">
            <span>Color de etiqueta</span>
            <span className="layer-options-color-name">
              {labelColor !== null && <span className="layer-options-dot" style={{ background: labelColor }} aria-hidden="true" />}
              {colorName}
            </span>
          </span>
          <div className="label-swatches layer-options-swatches" role="group" aria-label="Color de etiqueta">
            <button
              type="button"
              className={`label-swatch none${labelColor === null ? " active" : ""}`}
              aria-label="Ninguno"
              aria-pressed={labelColor === null}
              title="Sin color"
              onClick={() => setLabelColor(null)}
            />
            {LABEL_COLORS.map(({ name: cName, hex }) => (
              <button
                key={hex}
                type="button"
                className={`label-swatch${labelColor === hex ? " active" : ""}`}
                aria-label={cName}
                aria-pressed={labelColor === hex}
                title={cName}
                style={{ background: hex }}
                onClick={() => setLabelColor(hex)}
              />
            ))}
          </div>
        </div>

        <div className="layer-options-checks">
          <label className="chk">
            <input type="checkbox" checked={visible} onChange={(e) => setVisible(e.target.checked)} />
            Visible
          </label>
          <label className="chk">
            <input type="checkbox" checked={locked} onChange={(e) => setLocked(e.target.checked)} />
            {isLayer ? "Bloqueada" : "Bloqueado"}
          </label>
        </div>
      </div>
    </Dialog>
  );
}

/** Compact floating palette opened when clicking a layer or group color dot. */
function LabelColorPopover({
  x,
  y,
  current,
  onPick,
  onClose,
}: {
  x: number;
  y: number;
  current: string | undefined;
  onPick(hex: string | null): void;
  onClose(): void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const pad = 8;
    const left = r.width > 0 && x + r.width > window.innerWidth - pad ? Math.max(pad, window.innerWidth - r.width - pad) : Math.max(pad, x);
    const top = r.height > 0 && y + r.height > window.innerHeight - pad ? Math.max(pad, y - r.height - 24) : Math.max(pad, y);
    setPos({ left, top });
  }, [x, y]);

  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  return (
    <div
      ref={ref}
      className="label-popover"
      role="dialog"
      aria-label="Color de etiqueta"
      style={{ left: pos.left, top: pos.top }}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="label-swatches">
        <button
          type="button"
          className={`label-swatch none${current === undefined ? " active" : ""}`}
          aria-label="Ninguno"
          aria-pressed={current === undefined}
          title="Sin color"
          onClick={() => onPick(null)}
        />
        {LABEL_COLORS.map(({ name, hex }) => (
          <button
            key={hex}
            type="button"
            className={`label-swatch${current === hex ? " active" : ""}`}
            aria-label={name}
            aria-pressed={current === hex}
            title={name}
            style={{ background: hex }}
            onClick={() => onPick(hex)}
          />
        ))}
      </div>
    </div>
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
  useLayoutEffect(() => {
    const input = ref.current?.querySelector("input");
    if (input) {
      input.focus();
      input.select();
    }
  }, []);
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
