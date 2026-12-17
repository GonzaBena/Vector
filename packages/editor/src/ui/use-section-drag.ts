import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react";
import type { LayoutState, PanelColumn, SectionId } from "../view/layout-state";

/** Pixels a press on a section header or rail icon must travel before it becomes a drag. */
const DRAG_DISTANCE = 4;

export type SectionDropVisual = {
  draggingId: SectionId;
  targetColumn: PanelColumn;
  targetIndex: number;
  /** Which visible section to render the drop line against, or null when dropping into an empty column. */
  indicator: { sectionId: SectionId; edge: "before" | "after" } | null;
};

const sectionOf = (el: EventTarget | null): SectionId | null => {
  const section = (el as HTMLElement | null)?.closest?.<HTMLElement>("[data-section]");
  return (section?.dataset.section as SectionId | undefined) ?? null;
};

const isDragTrigger = (el: EventTarget | null): boolean => {
  const node = el as HTMLElement | null;
  if (!node || node.closest(".section-dock-btn")) return false;
  return node.closest(".section-head, .rail-btn") !== null;
};

/**
 * Reordering and cross-column docking of sidebar sections:
 * - Pointer drag on a section header or compact rail icon shows an explicit drop indicator and
 *   commits once on release (Escape cancels, following modern-web-guidance drag-and-drop).
 * - Keyboard: Alt+ArrowUp/Down reorders within the current column; Alt+ArrowLeft/Right moves the
 *   section between the secondary and main columns.
 */
export function useSectionDrag(layout: LayoutState, onDragStart?: () => void) {
  const [dragVisual, setDragVisual] = useState<SectionDropVisual | null>(null);
  const drag = useRef<{
    id: SectionId;
    pointerId: number;
    fromX: number;
    fromY: number;
    active: boolean;
    host: HTMLElement;
    latest: SectionDropVisual | null;
  } | null>(null);
  /** The click that immediately follows a completed drag must not also fold/toggle the section. */
  const dragged = useRef(false);

  const clearDrag = () => {
    drag.current = null;
    setDragVisual(null);
    document.documentElement.classList.remove("dragging-sections");
  };

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape" && drag.current?.active) {
        e.preventDefault();
        dragged.current = true;
        clearDrag();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      document.documentElement.classList.remove("dragging-sections");
    };
  }, []);

  /** Computes the target column, insertion index (in full column list without `id`), and indicator. */
  const computeDrop = (host: HTMLElement, draggingId: SectionId, clientX: number, clientY: number): SectionDropVisual | null => {
    const snap = layout.getSnapshot();
    const cols = [...host.querySelectorAll<HTMLElement>("[data-dock-column]")];
    if (cols.length === 0) return null;

    // Pick the column under clientX; if outside all columns, pick the nearest horizontally.
    let targetColEl: HTMLElement = cols[0]!;
    let bestDist = Infinity;
    for (const colEl of cols) {
      const r = colEl.getBoundingClientRect();
      if (r.width <= 0 && r.height <= 0) continue;
      const dist = clientX < r.left ? r.left - clientX : clientX > r.right ? clientX - r.right : 0;
      if (dist < bestDist) {
        bestDist = dist;
        targetColEl = colEl;
      }
    }
    const targetColumn = (targetColEl.dataset.dockColumn as PanelColumn | undefined) ?? "main";
    const fullTargetList = (targetColumn === "main" ? snap.main : snap.secondary).filter((x) => x !== draggingId);
    const items = [...targetColEl.querySelectorAll<HTMLElement>("[data-section]")].filter(
      (el) => el.dataset.section !== draggingId && el.dataset.column === targetColumn,
    );

    if (items.length === 0) {
      return { draggingId, targetColumn, targetIndex: fullTargetList.length, indicator: null };
    }

    const below = items.find((el) => {
      const r = el.getBoundingClientRect();
      return clientY < r.top + r.height / 2;
    });

    if (below) {
      const belowId = below.dataset.section as SectionId;
      const idx = fullTargetList.indexOf(belowId);
      return {
        draggingId,
        targetColumn,
        targetIndex: idx >= 0 ? idx : 0,
        indicator: { sectionId: belowId, edge: "before" },
      };
    }

    const lastId = items.at(-1)!.dataset.section as SectionId;
    const idx = fullTargetList.indexOf(lastId);
    return {
      draggingId,
      targetColumn,
      targetIndex: idx >= 0 ? idx + 1 : fullTargetList.length,
      indicator: { sectionId: lastId, edge: "after" },
    };
  };

  /** True when dropping `v` would leave the section in its exact current column and slot. */
  const isNoop = (v: SectionDropVisual): boolean => {
    const snap = layout.getSnapshot();
    const curCol = layout.columnOf(v.draggingId);
    if (curCol !== v.targetColumn) return false;
    const list = curCol === "main" ? snap.main : snap.secondary;
    const without = list.filter((x) => x !== v.draggingId);
    const at = Math.min(without.length, Math.max(0, v.targetIndex));
    const next = [...without.slice(0, at), v.draggingId, ...without.slice(at)];
    return next.every((x, i) => x === list[i]);
  };

  const handlers = {
    onPointerDown(e: PointerEvent<HTMLElement>) {
      const id = sectionOf(e.target);
      if (e.button !== 0 || id === null || !isDragTrigger(e.target)) return;
      drag.current = {
        id,
        pointerId: e.pointerId,
        fromX: e.clientX,
        fromY: e.clientY,
        active: false,
        host: e.currentTarget,
        latest: null,
      };
      dragged.current = false;
    },
    onPointerMove(e: PointerEvent<HTMLElement>) {
      const d = drag.current;
      if (d === null || d.pointerId !== e.pointerId) return;
      if (!d.active) {
        if (Math.hypot(e.clientX - d.fromX, e.clientY - d.fromY) < DRAG_DISTANCE) return;
        d.active = true;
        dragged.current = true;
        onDragStart?.();
        document.documentElement.classList.add("dragging-sections");
        (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
      }
      const next = computeDrop(d.host, d.id, e.clientX, e.clientY);
      const visual = next && isNoop(next) ? { ...next, indicator: null } : next;
      d.latest = next;
      setDragVisual(visual);
    },
    onPointerUp(e: PointerEvent<HTMLElement>) {
      const d = drag.current;
      if (d === null || d.pointerId !== e.pointerId) return;
      const finalDrop = d.active ? d.latest : null;
      clearDrag();
      if (finalDrop !== null && !isNoop(finalDrop)) {
        layout.moveSection(finalDrop.draggingId, finalDrop.targetColumn, finalDrop.targetIndex);
      }
    },
    onPointerCancel(e: PointerEvent<HTMLElement>) {
      if (drag.current?.pointerId === e.pointerId) clearDrag();
    },
    onClickCapture(e: MouseEvent<HTMLElement>) {
      if (!dragged.current) return;
      dragged.current = false;
      e.stopPropagation();
      e.preventDefault();
    },
    onKeyDown(e: KeyboardEvent<HTMLElement>) {
      if (!e.altKey) return;
      if (e.key !== "ArrowUp" && e.key !== "ArrowDown" && e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      const id = sectionOf(e.target);
      if (id === null || !isDragTrigger(e.target)) return;
      e.preventDefault();

      const snap = layout.getSnapshot();
      const col = layout.columnOf(id);

      if (e.key === "ArrowLeft" && col === "main") {
        layout.moveSection(id, "secondary", snap.secondary.length);
        return;
      }
      if (e.key === "ArrowRight" && col === "secondary") {
        layout.moveSection(id, "main", snap.main.length);
        return;
      }
      if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;

      const list = col === "main" ? snap.main : snap.secondary;
      const visible = list.filter((x) => !snap.hidden.includes(x));
      const up = e.key === "ArrowUp";
      const neighbor = visible[visible.indexOf(id) + (up ? -1 : 1)];
      if (neighbor === undefined) return;
      const rest = list.filter((x) => x !== id);
      layout.moveSection(id, col, rest.indexOf(neighbor) + (up ? 0 : 1));
    },
  };

  return { handlers, dragVisual };
}
