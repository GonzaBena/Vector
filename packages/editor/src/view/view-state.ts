import { createContext, useContext, useSyncExternalStore } from "react";
import type { Point } from "@vector/core";
import type { ToolId } from "../tools/types";
import { Viewport } from "./viewport";

export type ViewSnapshot = {
  zoom: number;
  /** The pointer over the canvas, page mm; null when it is elsewhere. */
  cursor: Point | null;
  rulers: boolean;
  panel: boolean;
  tool: ToolId;
};

/**
 * How the editor shows the document: the viewport, the pointer position, rulers and side panel
 * on/off, and the active tool. Same subscribe/getSnapshot pattern as DocStore; panning alone
 * makes no new snapshot (nothing outside the canvas shows the pan).
 */
export class ViewState {
  readonly viewport = new Viewport();
  private snap: ViewSnapshot = { zoom: 1, cursor: null, rulers: true, panel: true, tool: "select" };
  private readonly listeners = new Set<() => void>();

  constructor() {
    this.viewport.onChange(() => {
      if (this.viewport.zoom !== this.snap.zoom) this.update({ zoom: this.viewport.zoom });
    });
  }

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };

  getSnapshot = (): ViewSnapshot => this.snap;

  setCursor(p: Point | null): void {
    if (p === this.snap.cursor || (p && this.snap.cursor && p.x === this.snap.cursor.x && p.y === this.snap.cursor.y)) return;
    this.update({ cursor: p });
  }

  setTool(tool: ToolId): void {
    if (tool !== this.snap.tool) this.update({ tool });
  }

  toggleRulers(): void {
    this.update({ rulers: !this.snap.rulers });
  }

  togglePanel(): void {
    this.update({ panel: !this.snap.panel });
  }

  private update(patch: Partial<ViewSnapshot>): void {
    this.snap = { ...this.snap, ...patch };
    for (const fn of [...this.listeners]) fn();
  }
}

export const ViewContext = createContext<ViewState | null>(null);

export function useView(): ViewState {
  const view = useContext(ViewContext);
  if (view === null) throw new Error("useView outside <ViewContext>");
  return view;
}

export function useViewSnapshot(): ViewSnapshot {
  const view = useView();
  return useSyncExternalStore(view.subscribe, view.getSnapshot);
}
