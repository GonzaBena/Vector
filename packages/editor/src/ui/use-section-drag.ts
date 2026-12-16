import { useRef, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react";
import type { LayoutState, SectionId } from "../view/layout-state";

/** Pixels a press on a header must travel before it is a drag and not a click. */
const DRAG_DISTANCE = 4;

const sectionOf = (el: EventTarget | null): SectionId | null => {
  const section = (el as HTMLElement | null)?.closest?.<HTMLElement>("[data-section]");
  return (section?.dataset.section as SectionId | undefined) ?? null;
};

const onHeader = (el: EventTarget | null): boolean => (el as HTMLElement | null)?.closest?.(".section-head") != null;

/**
 * Reordering of the side panel's sections by their headers: dragging a header moves its section
 * live to where the pointer is, Alt+ArrowUp/Down moves it one place. Hidden sections do not count
 * as places. The handlers go on the element that holds the sections.
 */
export function useSectionDrag(layout: LayoutState) {
  const drag = useRef<{ id: SectionId; pointerId: number; fromY: number; active: boolean } | null>(null);
  /** The click that follows a drag must not fold the section. */
  const dragged = useRef(false);

  /** The order without `id`: `moveSection`'s indexes count in it. */
  const without = (id: SectionId): SectionId[] => layout.getSnapshot().order.filter((x) => x !== id);

  return {
    onPointerDown(e: PointerEvent<HTMLElement>) {
      const id = sectionOf(e.target);
      if (e.button !== 0 || id === null || !onHeader(e.target)) return;
      drag.current = { id, pointerId: e.pointerId, fromY: e.clientY, active: false };
      dragged.current = false;
    },
    onPointerMove(e: PointerEvent<HTMLElement>) {
      const d = drag.current;
      if (d === null || d.pointerId !== e.pointerId) return;
      if (!d.active) {
        if (Math.abs(e.clientY - d.fromY) < DRAG_DISTANCE) return;
        d.active = true;
        dragged.current = true;
        (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
      }
      // It goes before the first other section whose middle is below the pointer, else last.
      const below = [...e.currentTarget.querySelectorAll<HTMLElement>("[data-section]")].find((s) => {
        if (s.dataset.section === d.id) return false;
        const r = s.getBoundingClientRect();
        return e.clientY < r.top + r.height / 2;
      });
      const rest = without(d.id);
      layout.moveSection(d.id, below ? rest.indexOf(below.dataset.section as SectionId) : rest.length);
    },
    onPointerUp(e: PointerEvent<HTMLElement>) {
      if (drag.current?.pointerId === e.pointerId) drag.current = null;
    },
    onPointerCancel(e: PointerEvent<HTMLElement>) {
      if (drag.current?.pointerId === e.pointerId) drag.current = null;
    },
    onClickCapture(e: MouseEvent<HTMLElement>) {
      if (!dragged.current) return;
      dragged.current = false;
      e.stopPropagation();
      e.preventDefault();
    },
    onKeyDown(e: KeyboardEvent<HTMLElement>) {
      if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
      const id = sectionOf(e.target);
      if (id === null || !onHeader(e.target)) return;
      e.preventDefault();
      const { order, hidden } = layout.getSnapshot();
      const visible = order.filter((x) => !hidden.includes(x));
      const up = e.key === "ArrowUp";
      const neighbor = visible[visible.indexOf(id) + (up ? -1 : 1)];
      if (neighbor === undefined) return;
      const rest = without(id);
      layout.moveSection(id, rest.indexOf(neighbor) + (up ? 0 : 1));
    },
  };
}
