import { useRef, type KeyboardEvent, type PointerEvent } from "react";
import type { LayoutState } from "../view/layout-state";

/** Pixels an arrow key moves the panel's edge. */
const KEY_STEP = 16;

/**
 * The grip on the side panel's left edge: drag it to change the panel's width (left widens),
 * arrows step it by 16 px, a double click restores the default width.
 */
export function PanelResizer({ layout, width }: { layout: LayoutState; width: number }) {
  const drag = useRef<{ pointerId: number; fromX: number; width: number } | null>(null);
  const set = (px: number) => layout.setWidth(px, window.innerWidth);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    set(width + (e.key === "ArrowLeft" ? KEY_STEP : -KEY_STEP));
  };

  const end = (e: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointerId === e.pointerId) drag.current = null;
  };

  return (
    <div
      className="panel-grip"
      role="separator"
      aria-orientation="vertical"
      aria-label="Ancho del panel"
      aria-valuenow={width}
      aria-valuemin={200}
      aria-valuemax={480}
      tabIndex={0}
      onKeyDown={onKeyDown}
      onDoubleClick={() => layout.resetWidth()}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        drag.current = { pointerId: e.pointerId, fromX: e.clientX, width };
        e.currentTarget.setPointerCapture?.(e.pointerId);
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (d !== null && d.pointerId === e.pointerId) set(d.width + (d.fromX - e.clientX));
      }}
      onPointerUp={end}
      onPointerCancel={end}
    />
  );
}
