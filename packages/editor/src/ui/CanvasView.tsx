import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  addGuideCommand,
  artboardsBounds,
  deleteGuideCommand,
  findNode,
  hitIsoScene,
  hitTest,
  interpolate,
  isoOutlines,
  isoSceneBounds,
  isSelectable,
  layoutText,
  moveGuideCommand,
  nodeToSubpaths,
  nodeWorldMatrix,
  prepareIsoScene,
  projectIsoScene,
  resolveDocumentCached,
  selectionBox,
  transformSubpaths,
  type Box,
  type GroupNode,
  type GuideLine,
  type IsoCamera,
  type IsoCorner,
  type IsoProjection,
  type IsoScene,
  type Matrix,
  type Point,
  type Subpath,
  type TextNode,
  type VectorDocument,
} from "@vector/core";
import { placeImages } from "../actions/clipboard";
import type { FileFlows } from "../actions/file";
import { dropPdfFile, dropSvgFile } from "../actions/import-export";
import { actionGuards, inTextField, pendingGuards, type ActionRegistry } from "../actions/registry";
import { imageMime } from "../edit/clipboard";
import { isDimensionNodeId, readDimensionInfo } from "../edit/dimension";
import { hasVariableDrag, placeVariable, VARIABLE_DRAG_MIME } from "../edit/place-variable";
import { execGuardedEdit } from "../edit/run-edit";
import { AssetCache } from "../doc/assets";
import type { DocStore } from "../doc/doc-store";
import { useDocSnapshot, useDocStore } from "../doc/store-context";
import type { Selection } from "../edit/selection";
import { Snapper } from "../edit/snapper";
import { BLINK_MS, registerTextEditing, TextEditing } from "../edit/text-edit";
import { listFonts, uploadFont } from "../net/api";
import { artboardTool } from "../tools/artboard";
import { blendTool } from "../tools/blend";
import { brushTool } from "../tools/brush";
import { eraserTool } from "../tools/eraser";
import { freeTransformTool } from "../tools/free-transform";
import { handTool } from "../tools/hand";
import { lassoTool } from "../tools/lasso";
import { measureTool } from "../tools/measure";
import { deepestHit, nodesTool } from "../tools/nodes";
import { orbitTool } from "../tools/orbit";
import { penTool } from "../tools/pen";
import { HIT_PX, onDoubleClickNode, selectTool } from "../tools/select";
import { shapeTool } from "../tools/shape";
import { shapeBuilderTool } from "../tools/shape-builder";
import { startTextEdit, textTool } from "../tools/text";
import {
  measureFrame,
  type CanvasToolId,
  type Hover,
  type FontSupport,
  type MeasureText,
  type Overlay,
  type Tool,
  type ToolContext,
  type ToolPointer,
} from "../tools/types";
import { zoomTool } from "../tools/zoom";
import { IsoCameraMotion } from "../view/iso-camera";
import { wheelZoomFactor } from "../view/viewport";
import {
  ContextMenu,
  emptyCanvasContextItems,
  objectContextItems,
  type ContextMenuState,
} from "./ContextMenu";
import { modalOpen } from "./dialogs/Dialog";
import { TextEditor } from "./TextEditor";
import { scrubbing } from "./use-scrub";
import { drawBlankRuler, drawDocGuides, drawGrid, drawIsoGuides, drawIsoScene, drawOverlay, drawRulers, drawScene, RULER_SIZE, selectionAccentColor } from "../view/draw";
import { useView, useViewSnapshot, type ViewState } from "../view/view-state";

/**
 * `measure`: where the canvas publishes its text measurer (it has the document's fonts).
 * `empty`: what the area shows without a document (App passes Nuevo, Abrir and the recent list).
 */
type Props = {
  selection: Selection;
  registry?: ActionRegistry;
  flows?: FileFlows;
  measure?: { current: MeasureText };
  fonts?: { current: FontSupport | undefined };
  empty?: ReactNode;
};

/** The canvas area's content: the document with its rulers, or the empty state. */
export function CanvasView({ selection, registry, flows, measure, fonts, empty }: Props) {
  const { activeTabId, path, document } = useDocSnapshot();
  if (path === null || document === null) {
    return <div className="canvas-empty">{empty ?? "Abrí o creá un documento desde Archivo"}</div>;
  }
  const tabId = activeTabId ?? path;
  // Keyed by stable tabId so first Save As (`untitled:` → disk) preserves assets and camera.
  return (
    <Surface
      key={tabId}
      tabId={tabId}
      initialPath={path}
      selection={selection}
      registry={registry}
      flows={flows}
      measure={measure}
      fonts={fonts}
    />
  );
}

/** Sets a canvas' backing store to `w`×`h` CSS px at `dpr` (only when it changed: it clears it). */
function sizeCanvas(c: HTMLCanvasElement, w: number, h: number, dpr: number): void {
  const pw = Math.max(1, Math.round(w * dpr));
  const ph = Math.max(1, Math.round(h * dpr));
  if (c.width !== pw) c.width = pw;
  if (c.height !== ph) c.height = ph;
}

/** The floating toolbar's buttons use the arrows, Space and Escape themselves. */
const inFloatingBar = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement && target.closest(".floating-bar") !== null;

/** An open context menu (also the floating toolbar's) takes the keys: its Escape must not reach the tool. */
const contextMenuOpen = (): boolean => document.querySelector(".context-menu") !== null;

/** Wheel delta in px (lines and pages converted). */
function wheelPx(e: WheelEvent, page: number): [number, number] {
  const k = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? page : 1;
  return [e.deltaX * k, e.deltaY * k];
}

function Surface({
  tabId,
  initialPath,
  selection,
  registry,
  flows,
  measure,
  fonts,
}: {
  tabId: string;
  initialPath: string;
  selection: Selection;
  registry: Props["registry"];
  flows: Props["flows"];
  measure: Props["measure"];
  fonts: Props["fonts"];
}) {
  const store = useDocStore();
  const view = useView();
  const { rulers, tool, grid, prefs, guides: showGuides, guidesLocked, brushSize, eraserSize, measurement, freeTransformMode } =
    useViewSnapshot();
  const hostRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<HTMLCanvasElement>(null);
  const topRef = useRef<HTMLCanvasElement>(null);
  const leftRef = useRef<HTMLCanvasElement>(null);
  const invalidateRef = useRef<(scene: boolean) => void>(() => {});
  const beginGuideRef = useRef<((axis: "x" | "y", e: PointerEvent) => void) | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [missingFonts, setMissingFonts] = useState<string[]>([]);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  // The text being edited, shared by the Text tool, the drawing and the invisible field.
  const [editing] = useState(() => new TextEditing());

  useEffect(() => {
    const host = hostRef.current!;
    const scene = sceneRef.current!;
    return mountSurface({
      tabId,
      initialPath,
      store,
      view,
      selection,
      registry,
      flows,
      measure,
      fonts,
      editing,
      host,
      scene,
      topRef,
      leftRef,
      invalidateRef,
      beginGuideRef,
      setProblem,
      setMissingFonts,
      setContextMenu,
    });
  }, [tabId, store, view, selection, registry, flows, measure, fonts, editing]);

  // Hiding or showing the rulers moves the canvas by their size: keep the page where it was.
  const shownRulers = useRef(rulers);
  useEffect(() => {
    if (shownRulers.current === rulers) return;
    shownRulers.current = rulers;
    const d = rulers ? -RULER_SIZE : RULER_SIZE;
    view.viewport.panBy(d, d);
  }, [rulers, view]);

  useEffect(() => {
    invalidateRef.current(true);
  }, [rulers, tool, grid, prefs, showGuides, brushSize, eraserSize, measurement, freeTransformMode]);

  return (
    <>
      {rulers && (
        <>
          <div className="ruler ruler-corner" aria-hidden="true" />
          <div
            className="ruler ruler-top"
            aria-hidden="true"
            onPointerDown={(e) => !guidesLocked && e.button === 0 && beginGuideRef.current?.("y", e.nativeEvent)}
          >
            <canvas ref={topRef} />
          </div>
          <div
            className="ruler ruler-left"
            aria-hidden="true"
            onPointerDown={(e) => !guidesLocked && e.button === 0 && beginGuideRef.current?.("x", e.nativeEvent)}
          >
            <canvas ref={leftRef} />
          </div>
        </>
      )}
      <div ref={hostRef} className={rulers ? "canvas-host" : "canvas-host no-rulers"}>
        <canvas ref={sceneRef} aria-label="Lienzo" role="img" />
        <TextEditor editing={editing} viewport={view.viewport} store={store} />
      </div>
      {missingFonts.length > 0 && (
        <div className="canvas-banner" role="status">
          {missingFonts.length === 1
            ? `Falta la fuente «${missingFonts[0]}» · mostrando con reemplazo`
            : `Faltan las fuentes ${missingFonts.map((f) => `«${f}»`).join(", ")} · mostrando con reemplazo`}
        </div>
      )}
      {problem !== null && (
        <div className="canvas-problem" role="status">
          No se puede dibujar el documento: {problem}
        </div>
      )}
      {contextMenu !== null && (
        <ContextMenu x={contextMenu.x} y={contextMenu.y} items={contextMenu.items} onClose={() => setContextMenu(null)} />
      )}
    </>
  );
}

type Mount = {
  tabId: string;
  initialPath: string;
  store: DocStore;
  view: ViewState;
  selection: Selection;
  registry: Props["registry"];
  flows: Props["flows"];
  measure: Props["measure"];
  fonts: Props["fonts"];
  editing: TextEditing;
  host: HTMLDivElement;
  scene: HTMLCanvasElement;
  topRef: { current: HTMLCanvasElement | null };
  leftRef: { current: HTMLCanvasElement | null };
  invalidateRef: { current: (scene: boolean) => void };
  /** Starts dragging a new guide out of a ruler (set by the surface while mounted). */
  beginGuideRef: { current: ((axis: "x" | "y", e: PointerEvent) => void) | null };
  setProblem(p: string | null): void;
  setMissingFonts(families: string[]): void;
  setContextMenu(m: ContextMenuState | null): void;
};

/**
 * Wires the canvas: assets, redraws (one per animation frame, only when something changed), size,
 * pointer, wheel and keys. Returns the teardown.
 */
function mountSurface(m: Mount): () => void {
  const { store, view, scene, host } = m;
  const vp = view.viewport;
  const cache = new AssetCache(m.initialPath);
  const offs: (() => void)[] = [];
  let frame = 0;
  let sceneDirty = true;
  let rulersDirty = true;
  let overlay: Overlay | null = null;
  const savedCamera = view.getTabCamera(m.tabId);
  let fitted = savedCamera !== undefined;
  if (savedCamera !== undefined) vp.restore(savedCamera);
  let syncedZoom = vp.zoom;
  offs.push(() => {
    const stillOpen = store.getSnapshot().tabs.some((t) => t.id === m.tabId);
    if (stillOpen && fitted) view.saveTabCamera(m.tabId, { zoom: vp.zoom, panX: vp.panX, panY: vp.panY });
    else if (!stillOpen) view.deleteTabCamera(m.tabId);
  });
  let problem: string | null = null;
  let lastMissingKey = "";
  /** Texts that overflow their box, for the document they were computed for (and the fonts then). */
  let overflow: { doc: VectorDocument; fonts: number; items: { id: string; matrix: Matrix; box: Box }[] } | null = null;
  let fontsEpoch = 0;

  const overflowOf = (doc: VectorDocument): { id: string; matrix: Matrix; box: Box }[] => {
    if (overflow && overflow.doc === doc && overflow.fonts === fontsEpoch) return overflow.items;
    const items: { id: string; matrix: Matrix; box: Box }[] = [];
    try {
      // Same arguments as drawScene's, so that both share one resolution.
      const resolved = resolveDocumentCached(doc, cache.fonts, { fallbackFont: cache.fallbackFonts });
      for (const issue of resolved.issues) {
        if (issue.kind !== "text_overflow") continue;
        const node = findNode(doc, issue.nodeId)?.node;
        if (node?.type === "text" && node.mode === "box") {
          items.push({ id: node.id, matrix: nodeWorldMatrix(doc, node.id), box: { x: 0, y: 0, width: node.width, height: node.height } });
        }
      }
    } catch {
      // a document that cannot be resolved is the scene's problem, not the marker's
    }
    overflow = { doc, fonts: fontsEpoch, items };
    return items;
  };

  // ---- The 3D view: a way of seeing the document, never an edit.
  let scene3d: { doc: VectorDocument; fonts: number; scene: IsoScene } | null = null;
  let projected: { scene: IsoScene; camera: IsoCamera; view: IsoProjection } | null = null;
  const project = (camera: IsoCamera): IsoProjection | null => {
    const doc = store.displayDocument;
    if (doc === null) return null;
    if (scene3d === null || scene3d.doc !== doc || scene3d.fonts !== fontsEpoch) scene3d = { doc, fonts: fontsEpoch, scene: prepareIsoScene(doc, measureText) };
    const { scene } = scene3d;
    if (projected === null || projected.scene !== scene || projected.camera !== camera) projected = { scene, camera, view: projectIsoScene(scene, camera) };
    return projected.view;
  };
  const motion = new IsoCameraMotion({
    viewport: vp,
    bounds: (camera) => {
      const p = project(camera);
      return p && isoSceneBounds(p);
    },
    ground: (camera) => project(camera)?.ground ?? [1, 0, 0, 1, 0, 0],
    still: () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false,
  });
  /** The plan point under a screen point, also with the plan tilted. */
  const planPoint = (screen: Point): Point => motion.toPlan(screen);
  let shown3d: IsoCorner | null = null;
  /** Takes the camera where the view state says. */
  const follow3d = (animate = true) => {
    const corner = view.getSnapshot().view3d;
    const doc = store.displayDocument;
    if (corner === shown3d || doc === null || !fitted || vp.width <= 0 || vp.height <= 0) return;
    shown3d = corner;
    const b = artboardsBounds(doc);
    const p = vp.toScreen(b), q = vp.toScreen({ x: b.x + b.width, y: b.y + b.height });
    const framed = p.x >= -1 && p.y >= -1 && q.x <= vp.width + 1 && q.y <= vp.height + 1;
    motion.show(corner, animate ? performance.now() : -Infinity, framed);
    if (!animate) motion.step(performance.now());
    invalidate(true);
  };

  /** The guide being dragged (new, or an existing one by its id): shown instead of the saved one. */
  let dragGuide: GuideLine | null = null;
  const shownGuides = (doc: VectorDocument): GuideLine[] => {
    const saved = doc.guides ?? [];
    if (dragGuide === null) return saved;
    const drag = dragGuide;
    return [...saved.filter((x) => x.id !== drag.id), drag];
  };

  const draw = () => {
    frame = 0;
    const doc = store.displayDocument;
    if (doc === null || vp.width <= 0 || vp.height <= 0) return;
    const dpr = window.devicePixelRatio || 1;
    if (motion.moving) {
      motion.step(performance.now());
      sceneDirty = rulersDirty = true;
      if (motion.moving) invalidate(true);
      else sync();
    }
    const view3d = motion.active ? project(motion.current) : null;
    if (sceneDirty && view3d !== null) {
      sceneDirty = false;
      sizeCanvas(scene, vp.width, vp.height, dpr);
      const g = scene.getContext("2d");
      if (g) {
        const err = drawIsoScene(g, view3d, isoOutlines(view3d, m.selection.ids), vp, cache, dpr);
        if (overlay?.marquee) drawOverlay(g, { marquee: overlay.marquee }, vp, dpr);
        if (overlay) drawIsoGuides(g, view3d, overlay, vp, dpr);
        const next = err && !cache.loading ? err.message : null;
        if (next !== problem) m.setProblem((problem = next));
      }
    }
    if (sceneDirty) {
      sceneDirty = false;
      sizeCanvas(scene, vp.width, vp.height, dpr);
      const g = scene.getContext("2d");
      if (g) {
        const editedText = m.editing.session;
        const err = drawScene(g, doc, vp, cache, dpr);
        const viewNow = view.getSnapshot();
        if (viewNow.grid) for (const a of doc.artboards) drawGrid(g, vp, a, viewNow.prefs.gridMm, viewNow.prefs.gridMajorEvery);
        if (viewNow.guides) drawDocGuides(g, shownGuides(doc), vp);
        const ids = m.selection.ids;
        const transformIds = ids.filter((id) => !isDimensionNodeId(doc, id));
        const selectedDim = ids.length === 1 ? readDimensionInfo(doc, ids[0]!) : null;
        const frame = transformIds.length > 0 ? selectionBox(doc, transformIds, measureText) : null;
        const scoped = m.selection.scope !== null ? selectionBox(doc, [m.selection.scope], measureText) : null;
        const selectionColor = selectionAccentColor(doc, transformIds.length > 0 ? transformIds : ids);
        const scopeColor = m.selection.scope !== null ? selectionAccentColor(doc, [m.selection.scope]) : undefined;
        let clipMask: { subpaths: Subpath[]; color?: string } | undefined;
        const activeClipGroup = ((): GroupNode | null => {
          if (m.selection.scope !== null) {
            const sn = findNode(doc, m.selection.scope)?.node;
            if (sn?.type === "group" && sn.clip) return sn;
          }
          if (ids.length > 0) {
            const firstParent = findNode(doc, ids[0]!)?.parent;
            if (
              firstParent &&
              "type" in firstParent &&
              firstParent.type === "group" &&
              firstParent.clip &&
              ids.every((id) => findNode(doc, id)?.parent.id === firstParent.id)
            ) {
              return firstParent;
            }
          }
          return null;
        })();
        if (activeClipGroup !== null) {
          const maskNode = activeClipGroup.children[0];
          if (maskNode && maskNode.type !== "text" && maskNode.type !== "group") {
            const subpaths = transformSubpaths(nodeToSubpaths(maskNode), nodeWorldMatrix(doc, maskNode.id));
            const maskColor = selectionAccentColor(doc, [activeClipGroup.id]);
            clipMask = maskColor !== undefined ? { subpaths, color: maskColor } : { subpaths };
          }
        }
        const tool = activeTool();
        const shownFrame = frame && !tool?.frameless ? frame : null;
        const activeOverflowIds = new Set(ids);
        if (editedText !== null) activeOverflowIds.add(editedText.id);
        const visibleOverflow = overflowOf(doc).filter((item) => activeOverflowIds.has(item.id));
        drawOverlay(
          g,
          {
            overflow: visibleOverflow,
            ...(selectedDim ? { dimensionHandle: { p: selectedDim.handleWorld } } : {}),
            ...tool?.overlay?.(ctx),
            ...overlay,
            ...(hover.screen === null && gesture === null ? { cursorCircle: undefined } : {}),
            ...(shownFrame ? { selection: shownFrame } : {}),
            ...(selectionColor !== undefined ? { selectionColor } : {}),
            ...(scoped ? { scope: scoped } : {}),
            ...(scopeColor !== undefined ? { scopeColor } : {}),
            ...(clipMask ? { clipMask } : {}),
          },
          vp,
          dpr,
        );
        // While fonts/images are arriving a failure is expected; say it only once they are in.
        const next = err && !cache.loading ? err.message : null;
        if (next !== problem) m.setProblem((problem = next));
        const missing = !cache.loading ? cache.missingFamilies(doc) : [];
        const missingKey = missing.join("\0");
        if (missingKey !== lastMissingKey) {
          lastMissingKey = missingKey;
          m.setMissingFonts(missing);
        }
      }
    }
    if (rulersDirty) {
      rulersDirty = false;
      const cursor = view.cursor.get();
      const top = m.topRef.current;
      const left = m.leftRef.current;
      const gt = top && (sizeCanvas(top, vp.width, RULER_SIZE, dpr), top.getContext("2d"));
      if (gt && view3d) drawBlankRuler(gt, vp.width, RULER_SIZE, dpr);
      else if (gt) drawRulers(gt, vp, "horizontal", cursor, dpr);
      const gl = left && (sizeCanvas(left, RULER_SIZE, vp.height, dpr), left.getContext("2d"));
      if (gl && view3d) drawBlankRuler(gl, RULER_SIZE, vp.height, dpr);
      else if (gl) drawRulers(gl, vp, "vertical", cursor, dpr);
    }
  };

  const invalidate = (sceneToo: boolean) => {
    if (sceneToo) sceneDirty = true;
    rulersDirty = true;
    frame ||= requestAnimationFrame(draw);
  };
  m.invalidateRef.current = invalidate;

  const sync = () => {
    const doc = store.displayDocument;
    if (doc) void cache.sync(doc, vp.zoom);
  };
  sync();

  const fitOnce = () => {
    const doc = store.displayDocument;
    if (fitted || doc === null || vp.width <= 0 || vp.height <= 0) return;
    fitted = true;
    vp.fitRect(artboardsBounds(doc));
  };

  offs.push(
    store.subscribe(() => {
      const snap = store.getSnapshot();
      if (snap.activeTabId === m.tabId && snap.path !== null && snap.path !== cache.path) {
        cache.setPath(snap.path);
      }
      sync();
      fitOnce();
      follow3d(false);
      invalidate(true);
    }),
    cache.onChange(() => {
      fontsEpoch++;
      m.editing.session && m.editing.fontsChanged();
      invalidate(true);
    }),
    m.editing.subscribe(() => invalidate(true)),
    m.selection.onChange(() => invalidate(true)),
    vp.onChange(() => {
      motion.viewportChanged();
      // The images are not made again at every step of a camera movement: once, when it ends.
      if (vp.zoom !== syncedZoom && !motion.moving) {
        syncedZoom = vp.zoom;
        sync();
      }
      invalidate(true);
    }),
  );

  const ro = new ResizeObserver(() => {
    const r = host.getBoundingClientRect();
    if (r.width !== vp.width || r.height !== vp.height) vp.setSize(r.width, r.height);
    fitOnce();
    follow3d(false);
  });
  ro.observe(host);
  offs.push(() => ro.disconnect());

  // ---------- tools ----------

  const hand = handTool();
  const tools: Partial<Record<CanvasToolId, Tool>> = {
    select: selectTool({ onDoubleClickNode: (node, c) => startTextEdit(m.editing, node, c) || onDoubleClickNode(node, c) }),
    nodes: nodesTool({ onDoubleClickText: (node, c) => startTextEdit(m.editing, node, c) }),
    lasso: lassoTool(),
    rect: shapeTool("rect"),
    ellipse: shapeTool("ellipse"),
    line: shapeTool("line"),
    pen: penTool(),
    brush: brushTool(),
    eraser: eraserTool(),
    shapeBuilder: shapeBuilderTool(),
    freeTransform: freeTransformTool(),
    blend: blendTool(),
    text: textTool(m.editing),
    artboard: artboardTool(),
    measure: measureTool("measure"),
    dimension: measureTool("dimension"),
    hand,
    zoom: zoomTool(),
  };
  let gesture: Tool | null = null;
  let spaceHeld = false;
  /** Where the pointer is and modifier states: what the hover cursor depends on. */
  const hover: Hover = { screen: null, alt: false, shift: false };
  let hoverFrame = 0;

  function measureText(n: TextNode): Box {
    const frameBox = { x: 0, y: 0, width: n.width, height: n.height };
    const doc = store.displayDocument;
    if (doc === null) return frameBox;
    try {
      return layoutText(n, interpolate(n.content, doc.variables).text, cache.fonts).bounds;
    } catch {
      return frameBox;
    }
  }
  if (m.measure) m.measure.current = measureText;
  let families: Promise<Awaited<ReturnType<typeof listFonts>>> | null = null;
  const listFamilies = (opts?: { refresh?: boolean }) => {
    if (opts?.refresh) families = null;
    return (families ??= listFonts().catch((e: unknown) => ((families = null), Promise.reject(e))));
  };
  const fontSupport: FontSupport = {
    ensureFont: (family, weight, style) => cache.ensureSystemFont(family, weight, style),
    listFonts: listFamilies,
    uploadFont,
  };
  if (m.fonts) m.fonts.current = fontSupport;
  const ctx: ToolContext = {
    store,
    viewport: vp,
    selection: m.selection,
    setOverlay: (o) => {
      overlay = o;
      invalidate(true);
    },
    measureText,
    text: {
      fonts: cache.fonts,
      ...fontSupport,
    },
    setTool: (id) => view.setTool(id),
    prefs: () => view.getSnapshot().prefs,
    zoomMode: () => view.getSnapshot().zoomMode,
    drawMode: () => view.getSnapshot().drawMode,
    activePaint: () => view.getSnapshot().activePaint,
    brushSize: () => view.getSnapshot().brushSize,
    brushSmooth: () => view.getSnapshot().brushSmooth,
    eraserSize: () => view.getSnapshot().eraserSize,
    measurement: () => view.getSnapshot().measurement,
    setMeasurement: (measurement) => view.setMeasurement(measurement),
    freeTransformMode: () => view.getSnapshot().freeTransformMode,
    blendOptions: () => view.getSnapshot().blendOptions,
    activeArtboard: () => view.getSnapshot().activeArtboard,
    setActiveArtboard: (id) => view.setActiveArtboard(id),
    snapper: (exclude) => {
      const doc = store.getSnapshot().document;
      if (doc === null) throw new Error("snapper without a document");
      return new Snapper(doc, exclude, vp, view.getSnapshot(), measureText, m.selection.scope);
    },
  };

  // ---- Ruler guides: dragged out of a rulers, moved by grabbing them, deleted by dropping them back on the ruler.
  const GUIDE_HIT_PX = 4;
  let guideSeq = 0;
  const guideValue = (axis: "x" | "y", screen: Point): number => {
    const page = vp.toPage(screen);
    return Math.round((axis === "x" ? page.x : page.y) * 100) / 100;
  };
  /** The saved guide under `screen`, when guides are shown and not locked. */
  const guideUnder = (screen: Point): GuideLine | null => {
    const v = view.getSnapshot();
    const doc = store.getSnapshot().document;
    if (motion.active || !v.guides || v.guidesLocked || doc === null) return null;
    for (const g of doc.guides ?? []) {
      const p = vp.toScreen({ x: g.at, y: g.at });
      if (Math.abs((g.axis === "x" ? p.x - screen.x : p.y - screen.y)) <= GUIDE_HIT_PX) return g;
    }
    return null;
  };
  const guideGesture = (axis: "x" | "y", id: string, isNew: boolean): Tool => {
    const finish = (e: ToolPointer) => {
      dragGuide = null;
      invalidate(true);
      const onRuler = (axis === "x" ? e.screen.x : e.screen.y) < 0;
      const at = guideValue(axis, e.screen);
      if (isNew) {
        if (!onRuler) void execGuardedEdit(store, (d) => [addGuideCommand(d, { id, axis, at })], "Añadir guía");
      } else if (onRuler) {
        void execGuardedEdit(store, (d) => (d.guides?.some((x) => x.id === id) ? [deleteGuideCommand(d, id)] : []), "Eliminar guía");
      } else {
        void execGuardedEdit(store, (d) => (d.guides?.some((x) => x.id === id && x.at !== at) ? [moveGuideCommand(d, id, at)] : []), "Mover guía");
      }
    };
    const show = (e: ToolPointer) => {
      dragGuide = { id, axis, at: guideValue(axis, e.screen) };
      invalidate(true);
    };
    return {
      id: "select",
      cursor: axis === "x" ? "ew-resize" : "ns-resize",
      onPointerDown: show,
      onPointerMove: show,
      onPointerUp: finish,
      onPointerCancel() {
        dragGuide = null;
        invalidate(true);
      },
    };
  };
  m.beginGuideRef.current = (axis, e) => {
    if (gesture !== null || motion.active) return;
    e.preventDefault();
    if (typeof scene.setPointerCapture === "function") scene.setPointerCapture(e.pointerId);
    gesture = guideGesture(axis, `g${Date.now().toString(36)}${guideSeq++}`, true);
    gesture.onPointerDown(pointer(e), ctx);
    updateCursor();
  };
  offs.push(() => {
    m.beginGuideRef.current = null;
  });

  const hit3d = (screen: Point): string | null => {
    const seen = project(motion.current);
    if (seen === null) return null;
    const scope = m.selection.scope;
    return hitIsoScene(seen, vp.toPage(screen), HIT_PX / vp.pxPerMm(), measureText, scope !== null ? { scope } : {});
  };
  const orbit = orbitTool({
    hit: hit3d,
    moving: () => motion.moving,
    turn: (dir) => view.turnView3d(dir),
    leave: () => view.toggleView3d(),
  });
  view.frame3d = () => {
    motion.frame(performance.now());
    invalidate(true);
  };
  offs.push(
    view.subscribe(() => follow3d()),
    () => {
      view.frame3d = null;
    },
  );

  const activeTool = (): Tool | null => {
    if (spaceHeld) return hand;
    const id = view.getSnapshot().tool;
    if (motion.active && id !== "hand" && id !== "zoom") return orbit;
    return tools[view.getSnapshot().tool as CanvasToolId] ?? null;
  };
  // The cursor is written straight to the canvas (never React state): moves don't re-render.
  const updateCursor = () => {
    if (hoverFrame) cancelAnimationFrame(hoverFrame);
    hoverFrame = 0;
    const tool = gesture ?? activeTool();
    const overGuide = gesture === null && hover.screen !== null ? guideUnder(hover.screen) : null;
    const cursor =
      overGuide !== null
        ? overGuide.axis === "x"
          ? "ew-resize"
          : "ns-resize"
        : tool === null
          ? "default"
          : (tool.cursorAt?.(hover, ctx) ?? tool.cursor);
    if (scene.style.cursor !== cursor) scene.style.cursor = cursor;
  };
  /** Recomputes the cursor at the next frame: at most once per frame however many moves come. */
  const scheduleCursor = () => {
    hoverFrame ||= requestAnimationFrame(updateCursor);
  };
  updateCursor();
  // Switching tools lets the one left finish what it has pending (the pen's open path).
  let current = view.getSnapshot().tool;
  const leaveTool = () => {
    const next = view.getSnapshot().tool;
    if (next === current) return;
    const left = tools[current as CanvasToolId];
    current = next;
    left?.onDeactivate?.(ctx);
  };
  offs.push(
    view.subscribe(leaveTool),
    view.subscribe(updateCursor),
    // What is under the pointer changes when the selection, the document or the view does.
    m.selection.onChange(scheduleCursor),
    m.editing.subscribe(scheduleCursor),
    store.subscribe(scheduleCursor),
    vp.onChange(scheduleCursor),
    () => cancelAnimationFrame(hoverFrame),
  );

  /** Click count of the latest press: pointerdown's own `detail` is 0, so presses close in time and place are counted here. */
  const clicks = { count: 1, at: 0, x: 0, y: 0 };
  const countPress = (e: PointerEvent) => {
    // Only primary presses count; a middle press (pan) neither continues nor starts a series.
    if (e.button !== 0) {
      clicks.count = 1;
      clicks.at = -Infinity;
      return;
    }
    const close = e.timeStamp - clicks.at < 400 && Math.hypot(e.clientX - clicks.x, e.clientY - clicks.y) < 5;
    clicks.count = close ? clicks.count + 1 : 1;
    clicks.at = e.timeStamp;
    clicks.x = e.clientX;
    clicks.y = e.clientY;
  };

  const isAlt = (e: { altKey: boolean; getModifierState?: (key: string) => boolean }): boolean =>
    e.altKey || (typeof e.getModifierState === "function" && e.getModifierState("AltGraph"));

  /** The event as the tools see it; it also moves the hover point. */
  const pointer = (e: PointerEvent): ToolPointer => {
    const r = scene.getBoundingClientRect();
    const screen = { x: e.clientX - r.left, y: e.clientY - r.top };
    const alt = isAlt(e);
    hover.screen = screen;
    hover.alt = alt;
    hover.shift = e.shiftKey;
    return { screen, page: planPoint(screen), shift: e.shiftKey, alt, ctrl: e.ctrlKey || e.metaKey, button: e.button, detail: clicks.count };
  };

  const onDown = (e: PointerEvent) => {
    if (gesture !== null || (e.button !== 0 && e.button !== 1)) return;
    // A value being typed in a field is committed now, to the objects it was typed for: the press may
    // change the selection, and the field would go away with it before its own blur.
    const typing = document.activeElement;
    if (typing instanceof HTMLInputElement) typing.blur();
    if (e.button === 0 && !spaceHeld) {
      const start = pointer(e);
      const grabbed = guideUnder(start.screen);
      if (grabbed !== null) {
        e.preventDefault();
        if (typeof scene.setPointerCapture === "function") scene.setPointerCapture(e.pointerId);
        gesture = guideGesture(grabbed.axis, grabbed.id, false);
        gesture.onPointerDown(start, ctx);
        updateCursor();
        return;
      }
    }
    const tool = e.button === 1 ? hand : activeTool();
    if (tool === null) return;
    // Not for the middle button: canceling pointerdown suppresses its mousedown, whose
    // cancellation (onMouseDown) is what stops the primary-selection paste on Linux.
    if (e.button !== 1) e.preventDefault();
    if (typeof scene.setPointerCapture === "function") scene.setPointerCapture(e.pointerId);
    gesture = tool;
    countPress(e);
    tool.onPointerDown(pointer(e), ctx);
    updateCursor();
  };
  const onMove = (e: PointerEvent) => {
    const p = pointer(e);
    view.cursor.set(p.page);
    invalidate(false);
    // A press that became a drag does not count towards a double click.
    if (gesture !== null && Math.hypot(e.clientX - clicks.x, e.clientY - clicks.y) >= 5) {
      clicks.at = -Infinity;
      view.gesture.set(true);
    }
    gesture?.onPointerMove(p, ctx);
    if (gesture === null) activeTool()?.onHover?.(p, ctx);
    scheduleCursor();
  };
  const onUp = (e: PointerEvent) => {
    const tool = gesture;
    if (tool === null) return;
    gesture = null;
    view.gesture.set(false);
    tool.onPointerUp(pointer(e), ctx);
    updateCursor();
    // The press may have moved the focus off the field: it types the text.
    if (m.editing.session !== null) m.editing.requestFocus();
  };
  // A press on the canvas must not take the focus from the text field: its default action is
  // the focus move (canceling pointerdown alone does not stop it in every browser).
  const onMouseDown = (e: MouseEvent) => {
    if (m.editing.session !== null || e.button === 1) e.preventDefault();
  };
  scene.addEventListener("mousedown", onMouseDown);
  offs.push(() => scene.removeEventListener("mousedown", onMouseDown));
  // The middle button only pans: on Linux its default action pastes the primary selection
  // (fired on release), and on Windows it starts autoscroll.
  const onMiddleDefault = (e: MouseEvent) => {
    if (e.button === 1) e.preventDefault();
  };
  scene.addEventListener("mouseup", onMiddleDefault);
  scene.addEventListener("auxclick", onMiddleDefault);
  offs.push(() => scene.removeEventListener("mouseup", onMiddleDefault));
  offs.push(() => scene.removeEventListener("auxclick", onMiddleDefault));
  // Actions (shortcuts, menus) run after the text being typed is committed.
  actionGuards.add(m.editing.commitPending);
  offs.push(() => actionGuards.delete(m.editing.commitPending));
  offs.push(registerTextEditing(m.editing));
  const onCancel = (e: PointerEvent) => {
    const tool = gesture;
    if (tool === null) return;
    gesture = null;
    view.gesture.set(false);
    if (tool.onPointerCancel) tool.onPointerCancel(ctx);
    else tool.onPointerUp(pointer(e), ctx);
    updateCursor();
  };
  const onLeave = () => {
    view.cursor.set(null);
    hover.screen = null;
    const t = activeTool()?.id;
    if (gesture === null && (t === "brush" || t === "eraser" || t === "measure" || t === "dimension" || overlay?.cursorCircle)) {
      if (t === "measure" || t === "dimension") {
        overlay = null;
      } else if (overlay?.cursorCircle) {
        const { cursorCircle: _, ...rest } = overlay;
        overlay = Object.keys(rest).length > 0 ? rest : null;
      }
      invalidate(true);
    } else {
      invalidate(false);
    }
  };
  const onContextMenu = (e: MouseEvent) => {
    if (!m.registry) return;
    const doc = store.getSnapshot().document;
    if (doc === null) return;
    e.preventDefault();
    const r = scene.getBoundingClientRect();
    const screen = { x: e.clientX - r.left, y: e.clientY - r.top };
    const p: ToolPointer = {
      screen,
      page: planPoint(screen),
      shift: e.shiftKey,
      alt: e.altKey,
      ctrl: e.ctrlKey || e.metaKey,
      button: e.button,
    };
    const actx = { store, view, selection: m.selection };
    const toolItems = activeTool()?.contextItems?.(p, ctx) ?? null;
    if (toolItems && toolItems.length > 0) {
      const state = { doc: store.getSnapshot(), view: view.getSnapshot(), selection: m.selection.ids };
      m.setContextMenu({
        x: e.clientX,
        y: e.clientY,
        items: [...toolItems, { kind: "separator" }, ...objectContextItems(m.registry, state, actx)],
      });
      return;
    }
    const hit = motion.active
      ? hit3d(screen)
      : activeTool()?.id === "nodes"
        ? deepestHit(doc, p.page, HIT_PX / vp.pxPerMm(), measureText)
        : hitTest(
            doc,
            p.page,
            HIT_PX / vp.pxPerMm(),
            measureText,
            m.selection.scope !== null ? { scope: m.selection.scope } : {},
          );
    if (hit !== null) {
      if (!m.selection.ids.includes(hit) && isSelectable(doc, hit)) m.selection.set([hit]);
      const state = { doc: store.getSnapshot(), view: view.getSnapshot(), selection: m.selection.ids };
      m.setContextMenu({ x: e.clientX, y: e.clientY, items: objectContextItems(m.registry, state, actx) });
    } else {
      const state = { doc: store.getSnapshot(), view: view.getSnapshot(), selection: m.selection.ids };
      m.setContextMenu({ x: e.clientX, y: e.clientY, items: emptyCanvasContextItems(m.registry, state, actx) });
    }
  };
  scene.addEventListener("contextmenu", onContextMenu);
  offs.push(() => scene.removeEventListener("contextmenu", onContextMenu));
  scene.addEventListener("pointerdown", onDown);
  scene.addEventListener("pointermove", onMove);
  scene.addEventListener("pointerup", onUp);
  scene.addEventListener("pointercancel", onCancel);
  scene.addEventListener("pointerleave", onLeave);
  offs.push(() => {
    scene.removeEventListener("pointerdown", onDown);
    scene.removeEventListener("pointermove", onMove);
    scene.removeEventListener("pointerup", onUp);
    scene.removeEventListener("pointercancel", onCancel);
    scene.removeEventListener("pointerleave", onLeave);
  });

  // The wheel scrolls (Shift: sideways); Ctrl+wheel (and trackpad pinch) zooms at the pointer.
  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    let [dx, dy] = wheelPx(e, vp.height);
    if (e.ctrlKey || e.metaKey) {
      const r = scene.getBoundingClientRect();
      vp.zoomAt({ x: e.clientX - r.left, y: e.clientY - r.top }, wheelZoomFactor(dy));
      return;
    }
    if (e.shiftKey && dx === 0) [dx, dy] = [dy, 0];
    vp.panBy(-dx, -dy);
  };
  host.addEventListener("wheel", onWheel, { passive: false });
  offs.push(() => host.removeEventListener("wheel", onWheel));

  // Dropping a variable from VariablesPanel creates a linked node right where it landed;
  // dropping PNG/JPG/WebP files adds an image each, centered where they were dropped (one `Importar`);
  // dropping a PDF imports directly if single-page or opens DropPdfDialog to pick a page.
  const clearVarDrop = () => {
    host.classList.remove("is-var-drop");
  };
  const onDragOver = (e: DragEvent) => {
    if (hasVariableDrag(e.dataTransfer)) {
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
      host.classList.add("is-var-drop");
      const r = scene.getBoundingClientRect();
      view.cursor.set(planPoint({ x: e.clientX - r.left, y: e.clientY - r.top }));
      invalidate(false);
      return;
    }
    if (e.dataTransfer?.types.includes("Files")) e.preventDefault();
  };
  const onDragLeave = (e: DragEvent) => {
    if (host.contains(e.relatedTarget as Node | null)) return;
    if (host.classList.contains("is-var-drop")) {
      clearVarDrop();
      view.cursor.set(null);
      invalidate(false);
    }
  };
  const onDrop = (e: DragEvent) => {
    clearVarDrop();
    const varName = typeof e.dataTransfer?.getData === "function" ? e.dataTransfer.getData(VARIABLE_DRAG_MIME) : "";
    if (varName) {
      e.preventDefault();
      const r = scene.getBoundingClientRect();
      const at = planPoint({ x: e.clientX - r.left, y: e.clientY - r.top });
      void placeVariable(store, m.selection, varName, at, { fonts: fontSupport });
      return;
    }
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (files.length === 0) return;
    e.preventDefault();
    const r = scene.getBoundingClientRect();
    const at = planPoint({ x: e.clientX - r.left, y: e.clientY - r.top });
    const images = files.filter((f) => imageMime(f) !== null);
    const svgs = files.filter((f) => imageMime(f) === null && (f.type === "image/svg+xml" || /\.svg$/i.test(f.name)));
    const pdfs = files.filter((f) => imageMime(f) === null && (f.type === "application/pdf" || /\.pdf$/i.test(f.name)));
    if (images.length === 0 && svgs.length === 0 && pdfs.length === 0) return;
    const actx = { store, view, selection: m.selection };
    const run = async () => {
      if (images.length > 0) await placeImages(actx, images, "Importar", at);
      for (const svg of svgs) await dropSvgFile(store, m.selection, svg, at);
      for (const pdf of pdfs) await dropPdfFile(store, m.selection, pdf, at, m.flows);
    };
    const pending = pendingGuards();
    void (pending === null ? run() : pending.then(run));
  };
  host.addEventListener("dragover", onDragOver);
  host.addEventListener("dragleave", onDragLeave);
  host.addEventListener("drop", onDrop);
  window.addEventListener("dragend", clearVarDrop);
  offs.push(() => {
    clearVarDrop();
    host.removeEventListener("dragover", onDragOver);
    host.removeEventListener("dragleave", onDragLeave);
    host.removeEventListener("drop", onDrop);
    window.removeEventListener("dragend", clearVarDrop);
  });

  // Keys go to the tool before the shortcuts (capture phase): a tool that uses one prevents its
  // default, and App's shortcut handler skips prevented events. Space held = temporary hand.
  const onAlt = (e: KeyboardEvent) => {
    const down = e.type === "keydown";
    let changed = false;
    if (e.key === "Alt" || e.key === "AltGraph") {
      if (hover.alt !== down) {
        hover.alt = down;
        changed = true;
      }
    } else if (e.key === "Shift") {
      if (hover.shift !== down) {
        hover.shift = down;
        changed = true;
      }
    }
    if (changed) updateCursor();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    onAlt(e);
    if (scrubbing() || inTextField(e.target) || inFloatingBar(e.target) || modalOpen() || contextMenuOpen()) return;
    if (e.code === "Space") {
      e.preventDefault();
      if (!spaceHeld) {
        spaceHeld = true;
        updateCursor();
      }
      return;
    }
    const tool = gesture ?? activeTool();
    if (tool?.onKey?.(e, ctx)) {
      e.preventDefault();
      // Esc ends a drag: the cursor is the hover's again.
      updateCursor();
    }
  };
  const onKeyUp = (e: KeyboardEvent) => {
    onAlt(e);
    if (e.code !== "Space" || !spaceHeld) return;
    e.preventDefault();
    spaceHeld = false;
    updateCursor();
  };
  const onBlur = () => {
    spaceHeld = false;
    hover.alt = false;
    hover.shift = false;
    updateCursor();
  };
  window.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("keyup", onKeyUp, true);
  window.addEventListener("blur", onBlur);
  offs.push(() => {
    window.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("keyup", onKeyUp, true);
    window.removeEventListener("blur", onBlur);
  });

  // The caret blinks: while a text is edited the overlay is redrawn on its period.
  const blink = setInterval(() => {
    if (m.editing.session !== null) invalidate(true);
  }, BLINK_MS / 2);
  offs.push(() => clearInterval(blink));

  invalidate(true);

  return () => {
    m.editing.session?.cancel();
    // The tab keeps the plan's own zoom and pan, not the 3D view's.
    motion.show(null, -Infinity, false);
    motion.step(performance.now());
    for (const off of offs) off();
    if (frame) cancelAnimationFrame(frame);
    m.invalidateRef.current = () => {};
    if (m.measure?.current === measureText) m.measure.current = measureFrame;
    if (m.fonts?.current === fontSupport) m.fonts.current = undefined;
    cache.dispose();
    view.cursor.set(null);
    view.gesture.set(false);
  };
}
