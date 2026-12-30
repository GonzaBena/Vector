import { useEffect, useRef, type PointerEvent } from "react";

type Options = {
  enabled: boolean;
  /** The value when the drag starts; null when the field holds no number (nothing to scrub). */
  start(): number | null;
  min: number;
  max: number;
  /** Change per pixel dragged (default 1; Alt scales by 0.1). */
  step?: number;
  /** Shows `text` while dragging; null when the drag ended with nothing to send. */
  preview(text: string | null): void;
  /** The drag ended on release with `text`: the one value to send. */
  commit(text: string): void;
  format(n: number): string;
};

type Drag = { pointerId: number; fromX: number; value: number; text: string | null };

/** Pixels the pointer must travel before a press becomes a drag (a plain click does nothing). */
const DEAD_ZONE = 1;

/** The drag in progress in any field. */
let active: Drag | null = null;
/** Whether a field's value is being dragged: the canvas then leaves the keys (Esc) to it. */
export const scrubbing = (): boolean => active !== null;

/**
 * Drag-to-change for a numeric field: the pointer moving right raises the value by 1 per pixel
 * (0.1 with Alt held), left lowers it, within the field's range. The field only previews while
 * dragging and sends a single value on release, so one drag is one undo step. Esc or a cancelled
 * pointer drops the drag and shows the original value. Returns the handlers for the drag handle.
 */
export function useScrub(o: Options) {
  const drag = useRef<Drag | null>(null);
  const latest = useRef(o);
  latest.current = o;

  const end = (commit: boolean) => {
    const d = drag.current;
    drag.current = null;
    if (d === null) return;
    active = null;
    // The last preview stays until the value sent replaces it: showing the old one between would flicker.
    if (commit && d.text !== null) latest.current.commit(d.text);
    else latest.current.preview(null);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || drag.current === null) return;
      // Esc only drops the drag: it does not also deselect or leave the 3D view.
      e.preventDefault();
      e.stopImmediatePropagation();
      end(false);
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      if (drag.current !== null) active = null;
    };
  }, []);

  if (!o.enabled) return {};
  return {
    onPointerDown(e: PointerEvent<HTMLElement>) {
      if (e.button !== 0) return;
      const value = latest.current.start();
      if (value === null) return;
      e.preventDefault();
      active = drag.current = { pointerId: e.pointerId, fromX: e.clientX, value, text: null };
      e.currentTarget.setPointerCapture?.(e.pointerId);
    },
    onPointerMove(e: PointerEvent<HTMLElement>) {
      const d = drag.current;
      if (d === null || e.pointerId !== d.pointerId) return;
      const dx = e.clientX - d.fromX;
      if (Math.abs(dx) < DEAD_ZONE && d.text === null) return;
      const { min, max, step = 1, format, preview } = latest.current;
      const next = Math.min(max, Math.max(min, d.value + dx * step * (e.altKey ? 0.1 : 1)));
      d.text = format(next);
      preview(d.text);
    },
    onPointerUp(e: PointerEvent<HTMLElement>) {
      if (drag.current?.pointerId === e.pointerId) end(true);
    },
    onPointerCancel(e: PointerEvent<HTMLElement>) {
      if (drag.current?.pointerId === e.pointerId) end(false);
    },
  };
}
