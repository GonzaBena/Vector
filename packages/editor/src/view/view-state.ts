import { createContext, useContext, useSyncExternalStore } from "react";
import { DEFAULT_BLEND_OPTIONS, type BlendMeta, type Color, type Gradient, type IsoCorner, type PageAnchor, type Point, type Stroke } from "@vector/core";
import { turnCorner } from "../tools/orbit";
import type { ToolId } from "../tools/types";
import { LayoutState, type LayoutData } from "./layout-state";
import { Preferences, type PreferencesData } from "./preferences";
import { Viewport } from "./viewport";

export type ZoomMode = "in" | "out";
export type FreeTransformMode = "free" | "perspective" | "shear";
export type PaintTarget = "fill" | "stroke";
export type DrawMode = "normal" | "behind" | "inside";
export type ActivePaint = {
  fill: Color | null;
  fillGradient?: Gradient | null;
  stroke: Stroke | null;
};
export type Measurement = {
  from: Point;
  to: Point;
  distMm: number;
  dxMm: number;
  dyMm: number;
  angleDeg: number;
};
export type TabCamera = { zoom: number; panX: number; panY: number };

/** The tools that work in the 3D view; picking any other goes back to the plan. */
const TOOLS_3D: readonly ToolId[] = ["select", "hand", "zoom"];

export type ViewSnapshot = {
  /** The document is seen in 3D from this corner of the plan (null: the plan itself). */
  view3d: IsoCorner | null;
  zoom: number;
  rulers: boolean;
  /** Show the ruler guides saved with the document. */
  guides: boolean;
  /** Guides cannot be created, moved or deleted. */
  guidesLocked: boolean;
  panel: boolean;
  /** Embedded Agent / Terminal sidebar visibility. */
  agentPanel: boolean;
  /** Whether the active Agent / Terminal conversation is expanded to fullscreen over the workspace. */
  agentFullscreen: boolean;
  tool: ToolId;
  /** Direction for clicks with the Zoom tool (`in` = acercar, `out` = alejar). */
  zoomMode: ZoomMode;
  /** Fixed anchor used when resizing the page numerically (defaults to top-left). */
  pageAnchor: PageAnchor;
  /** The artboard the Artboard tool is working on (`null`: the first one; an id that is gone counts as `null`). */
  activeArtboard: string | null;
  /** Snap to the page and to objects while dragging. */
  snap: boolean;
  /** Snap to the grid while dragging (independent of object/page snap and grid visibility). */
  snapGrid: boolean;
  /** Draw the grid on the canvas. */
  grid: boolean;
  /** Active paint target in the toolbar & color panel (`fill` or `stroke`). */
  paintTarget: PaintTarget;
  /** Illustrator-style drawing insertion mode (`normal` = front, `behind` = back, `inside` = clip inside selection). */
  drawMode: DrawMode;
  /** Explicit paint style set by the user with no selection (null = use document color mode defaults). */
  activePaint: ActivePaint | null;
  /** Freehand vector brush stroke width in mm. */
  brushSize: number;
  /** Freehand vector brush smoothing strength (0..100). */
  brushSmooth: number;
  /** Vector eraser diameter in mm. */
  eraserSize: number;
  /** Latest reading from the Measure tool (shown in ContextBar). */
  measurement: Measurement | null;
  /** Free Transform tool mode (`free` | `perspective` | `shear`). */
  freeTransformMode: FreeTransformMode;
  /** Blend tool default options (spacing mode, steps/distance, orientation, direction, easing, appearance). */
  blendOptions: BlendMeta;
  /** User preferences (nudge steps, grid spacing). */
  prefs: PreferencesData;
  /** The side panel's width and sections. */
  layout: LayoutData;
};

/**
 * The pointer over the canvas (page mm; null when it is elsewhere). A store of its own: it changes
 * at pointer rate and only the status bar (and the rulers' mark) show it.
 */
export class CursorStore {
  private current: Point | null = null;
  private readonly listeners = new Set<() => void>();

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };

  get = (): Point | null => this.current;

  set(p: Point | null): void {
    const c = this.current;
    if (p === c || (p && c && p.x === c.x && p.y === c.y)) return;
    this.current = p;
    for (const fn of [...this.listeners]) fn();
  }
}

/** An on/off value with its own listeners, told only when it changes. */
export class FlagStore {
  private current = false;
  private readonly listeners = new Set<() => void>();

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };

  get = (): boolean => this.current;

  set(v: boolean): void {
    if (v === this.current) return;
    this.current = v;
    for (const fn of [...this.listeners]) fn();
  }
}

/**
 * How the editor shows the document: the viewport, rulers and side panel on/off, and the active
 * tool, plus the pointer position in its own store (`cursor`). Same subscribe/getSnapshot pattern
 * as DocStore; panning and pointer moves make no new snapshot (the layout does not show them).
 */
export class ViewState {
  readonly viewport = new Viewport();
  readonly cursor = new CursorStore();
  /** Something is being dragged on the canvas (moving, scaling, drawing, panning…). */
  readonly gesture = new FlagStore();
  readonly prefs: Preferences;
  /** How the side panel is laid out (its width; later, which sections it shows). */
  readonly layout: LayoutState;
  /** Frames everything in the 3D view (set by the canvas while it is mounted). */
  frame3d: (() => void) | null = null;
  /** The corner the 3D view was last seen from. */
  private corner3d: IsoCorner = "se";
  private readonly tabCameras = new Map<string, TabCamera>();
  private snap: ViewSnapshot;
  private readonly listeners = new Set<() => void>();

  constructor(prefs: Preferences = new Preferences(), layout: LayoutState = new LayoutState()) {
    this.prefs = prefs;
    this.layout = layout;
    this.snap = {
      view3d: null,
      zoom: 1,
      rulers: true,
      guides: true,
      guidesLocked: false,
      panel: true,
      agentPanel: false,
      agentFullscreen: false,
      tool: "select",
      zoomMode: "in",
      pageAnchor: "nw",
      activeArtboard: null,
      snap: true,
      snapGrid: false,
      grid: false,
      paintTarget: "fill",
      drawMode: "normal",
      activePaint: null,
      brushSize: 2,
      brushSmooth: 50,
      eraserSize: 6,
      measurement: null,
      freeTransformMode: "free",
      blendOptions: { ...DEFAULT_BLEND_OPTIONS },
      prefs: prefs.getSnapshot(),
      layout: layout.getSnapshot(),
    };
    this.layout.subscribe(() => {
      this.update({ layout: this.layout.getSnapshot() });
    });
    this.viewport.onChange(() => {
      if (this.viewport.zoom !== this.snap.zoom) this.update({ zoom: this.viewport.zoom });
    });
    this.prefs.subscribe(() => {
      this.update({ prefs: this.prefs.getSnapshot() });
    });
  }

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };

  getSnapshot = (): ViewSnapshot => this.snap;

  setTool(tool: ToolId): void {
    const leave3d = this.snap.view3d !== null && !TOOLS_3D.includes(tool);
    if (tool !== this.snap.tool || leave3d) this.update({ tool, ...(leave3d ? { view3d: null } : {}) });
  }

  /** Shows the document in 3D, or goes back to the plan. */
  toggleView3d(): void {
    if (this.snap.view3d !== null) this.update({ view3d: null });
    else this.update({ view3d: this.corner3d, ...(TOOLS_3D.includes(this.snap.tool) ? {} : { tool: "select" }) });
  }

  /** Turns the 3D view to the next corner. */
  turnView3d(dir: 1 | -1): void {
    if (this.snap.view3d === null) return;
    this.corner3d = turnCorner(this.snap.view3d, dir);
    this.update({ view3d: this.corner3d });
  }

  setZoomMode(zoomMode: ZoomMode): void {
    if (zoomMode !== this.snap.zoomMode) this.update({ zoomMode });
  }

  setPageAnchor(pageAnchor: PageAnchor): void {
    if (pageAnchor !== this.snap.pageAnchor) this.update({ pageAnchor });
  }

  setActiveArtboard(activeArtboard: string | null): void {
    if (activeArtboard !== this.snap.activeArtboard) this.update({ activeArtboard });
  }

  toggleRulers(): void {
    this.update({ rulers: !this.snap.rulers });
  }

  toggleGuides(): void {
    this.update({ guides: !this.snap.guides });
  }

  toggleGuidesLocked(): void {
    this.update({ guidesLocked: !this.snap.guidesLocked });
  }

  togglePanel(): void {
    this.update({ panel: !this.snap.panel });
  }

  toggleAgentPanel(): void {
    const next = !this.snap.agentPanel;
    this.update({ agentPanel: next, ...(!next ? { agentFullscreen: false } : {}) });
  }

  setAgentPanel(open: boolean): void {
    if (open === this.snap.agentPanel) return;
    this.update({ agentPanel: open, ...(!open ? { agentFullscreen: false } : {}) });
  }

  toggleAgentFullscreen(): void {
    if (!this.snap.agentPanel) {
      this.update({ agentPanel: true, agentFullscreen: true });
      return;
    }
    this.update({ agentFullscreen: !this.snap.agentFullscreen });
  }

  setAgentFullscreen(fullscreen: boolean): void {
    if (fullscreen === this.snap.agentFullscreen) return;
    this.update({ agentFullscreen: fullscreen, ...(fullscreen ? { agentPanel: true } : {}) });
  }

  toggleSnap(): void {
    this.update({ snap: !this.snap.snap });
  }

  toggleSnapGrid(): void {
    this.update({ snapGrid: !this.snap.snapGrid });
  }

  toggleGrid(): void {
    this.update({ grid: !this.snap.grid });
  }

  setPaintTarget(paintTarget: PaintTarget): void {
    if (paintTarget !== this.snap.paintTarget) this.update({ paintTarget });
  }

  togglePaintTarget(): void {
    this.update({ paintTarget: this.snap.paintTarget === "fill" ? "stroke" : "fill" });
  }

  setDrawMode(drawMode: DrawMode): void {
    if (drawMode !== this.snap.drawMode) this.update({ drawMode });
  }

  cycleDrawMode(allowInside = true): void {
    const order: DrawMode[] = allowInside ? ["normal", "behind", "inside"] : ["normal", "behind"];
    const idx = order.indexOf(this.snap.drawMode);
    this.update({ drawMode: order[(idx + 1) % order.length]! });
  }

  setActivePaint(activePaint: ActivePaint | null): void {
    this.update({ activePaint });
  }

  setBrushSize(mm: number): void {
    if (!Number.isFinite(mm)) return;
    const next = Math.round(Math.min(100, Math.max(0.2, mm)) * 10) / 10;
    if (next !== this.snap.brushSize) this.update({ brushSize: next });
  }

  setBrushSmooth(pct: number): void {
    if (!Number.isFinite(pct)) return;
    const next = Math.round(Math.min(100, Math.max(0, pct)));
    if (next !== this.snap.brushSmooth) this.update({ brushSmooth: next });
  }

  setEraserSize(mm: number): void {
    if (!Number.isFinite(mm)) return;
    const next = Math.round(Math.min(100, Math.max(0.5, mm)) * 10) / 10;
    if (next !== this.snap.eraserSize) this.update({ eraserSize: next });
  }

  setMeasurement(measurement: Measurement | null): void {
    this.update({ measurement });
  }

  setFreeTransformMode(freeTransformMode: FreeTransformMode): void {
    if (freeTransformMode !== this.snap.freeTransformMode) this.update({ freeTransformMode });
  }

  setBlendOptions(patch: Partial<BlendMeta>): void {
    const cur = this.snap.blendOptions;
    const next: BlendMeta = {
      ...cur,
      ...patch,
      steps: Math.max(1, Math.min(200, Math.round(patch.steps ?? cur.steps))),
      distanceMm: Math.max(0.5, Math.round((patch.distanceMm ?? cur.distanceMm) * 10) / 10),
    };
    this.update({ blendOptions: next });
  }

  saveTabCamera(tabId: string, cam: TabCamera): void {
    this.tabCameras.set(tabId, { zoom: cam.zoom, panX: cam.panX, panY: cam.panY });
  }

  getTabCamera(tabId: string): TabCamera | undefined {
    return this.tabCameras.get(tabId);
  }

  deleteTabCamera(tabId: string): void {
    this.tabCameras.delete(tabId);
  }

  private update(patch: Partial<ViewSnapshot>): void {
    this.snap = { ...this.snap, ...patch };
    for (const fn of [...this.listeners]) fn();
  }
}

export const ViewContext = createContext<ViewState | null>(null);

export function useOptionalView(): ViewState | null {
  return useContext(ViewContext);
}

export function useView(): ViewState {
  const view = useContext(ViewContext);
  if (view === null) throw new Error("useView outside <ViewContext>");
  return view;
}

export function useViewSnapshot(): ViewSnapshot {
  const view = useView();
  return useSyncExternalStore(view.subscribe, view.getSnapshot);
}

/** The pointer over the canvas, page mm (null elsewhere); re-renders only its readers. */
export function useCursor(): Point | null {
  const { cursor } = useView();
  return useSyncExternalStore(cursor.subscribe, cursor.get);
}
