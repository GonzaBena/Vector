import { artboardsBounds } from "@vector/core";
import { applyPaintKind, canDrawInside, resetDefaultPaint, swapFillAndStroke } from "../edit/paint-actions";
import { SECTION_IDS, SECTION_LABELS } from "../view/layout-state";
import { zoomStep } from "../view/viewport";
import type { ViewState } from "../view/view-state";
import type { Action, ActionRegistry, EditorState } from "./registry";

const hasDoc = (s: EditorState) => s.doc.document !== null;
const in3d = (s: EditorState) => hasDoc(s) && s.view.view3d !== null;
const center = (v: ViewState) => ({ x: v.viewport.width / 2, y: v.viewport.height / 2 });

/** The Ver menu and the tools' letters (shortcut-only actions). Replaces the placeholders. */
export function registerViewActions(r: ActionRegistry): void {
  const actions: Action[] = [
    {
      id: "view.zoomIn",
      label: "Acercar",
      menu: "ver",
      shortcut: "Ctrl++",
      enabled: hasDoc,
      run: ({ view }) => view.viewport.setZoom(zoomStep(view.viewport.zoom, 1), center(view)),
    },
    {
      id: "view.zoomOut",
      label: "Alejar",
      menu: "ver",
      shortcut: "Ctrl+−",
      enabled: hasDoc,
      run: ({ view }) => view.viewport.setZoom(zoomStep(view.viewport.zoom, -1), center(view)),
    },
    {
      id: "view.fit",
      label: "Ajustar página",
      menu: "ver",
      shortcut: "Ctrl+0",
      enabled: hasDoc,
      run: ({ view, store }) => {
        const doc = store.displayDocument;
        if (view.getSnapshot().view3d !== null && view.frame3d) view.frame3d();
        else if (doc) view.viewport.fitRect(artboardsBounds(doc));
      },
    },
    {
      id: "view.actual",
      label: "Tamaño real",
      menu: "ver",
      shortcut: "Ctrl+1",
      enabled: hasDoc,
      run: ({ view }) => view.viewport.setZoom(1, center(view)),
    },
    {
      id: "view.3d",
      label: "Vista 3D",
      menu: "ver",
      shortcut: "Shift+3",
      enabled: hasDoc,
      checked: (s) => s.view.view3d !== null,
      run: ({ view }) => view.toggleView3d(),
    },
    // In the 3D view the canvas takes the left and right arrows for these two.
    { id: "view.3dLeft", label: "Girar vista 3D a la izquierda", menu: "ver", enabled: in3d, run: ({ view }) => view.turnView3d(-1) },
    { id: "view.3dRight", label: "Girar vista 3D a la derecha", menu: "ver", enabled: in3d, run: ({ view }) => view.turnView3d(1) },
    {
      id: "view.rulers",
      label: "Reglas",
      menu: "ver",
      shortcut: "Ctrl+R",
      enabled: () => true,
      checked: (s) => s.view.rulers,
      run: ({ view }) => view.toggleRulers(),
    },
    {
      id: "view.guides",
      label: "Mostrar guías",
      menu: "ver",
      enabled: hasDoc,
      checked: (s) => s.view.guides,
      run: ({ view }) => view.toggleGuides(),
    },
    {
      id: "view.guidesLock",
      label: "Bloquear guías",
      menu: "ver",
      enabled: hasDoc,
      checked: (s) => s.view.guidesLocked,
      run: ({ view }) => view.toggleGuidesLocked(),
    },
    {
      id: "view.grid",
      label: "Cuadrícula",
      menu: "ver",
      shortcut: "Ctrl+'",
      enabled: () => true,
      checked: (s) => s.view.grid,
      run: ({ view }) => view.toggleGrid(),
    },
    {
      id: "view.snap",
      label: "Ajustar a objetos",
      menu: "ver",
      shortcut: "Ctrl+Shift+'",
      enabled: () => true,
      checked: (s) => s.view.snap,
      run: ({ view }) => view.toggleSnap(),
    },
    {
      id: "view.snapGrid",
      label: "Ajustar a cuadrícula",
      menu: "ver",
      enabled: () => true,
      checked: (s) => s.view.snapGrid,
      run: ({ view }) => view.toggleSnapGrid(),
    },
    {
      id: "view.panel",
      label: "Panel lateral",
      menu: "ver",
      shortcut: "F7",
      enabled: () => true,
      checked: (s) => s.view.panel,
      run: ({ view }) => view.togglePanel(),
    },
    {
      id: "view.agent",
      label: "Agente / Terminal",
      menu: "ver",
      shortcut: "Ctrl+J",
      enabled: () => true,
      checked: (s) => s.view.agentPanel,
      run: ({ view }) => view.toggleAgentPanel(),
    },
    { id: "tool.select", label: "Seleccionar", shortcut: "V", enabled: () => true, run: ({ view }) => view.setTool("select") },
    { id: "tool.nodes", label: "Nodos", shortcut: "A", enabled: () => true, run: ({ view }) => view.setTool("nodes") },
    { id: "tool.lasso", label: "Lazo", shortcut: "Q", enabled: () => true, run: ({ view }) => view.setTool("lasso") },
    { id: "tool.rect", label: "Rectángulo", shortcut: "M", enabled: () => true, run: ({ view }) => view.setTool("rect") },
    { id: "tool.ellipse", label: "Elipse", shortcut: "L", enabled: () => true, run: ({ view }) => view.setTool("ellipse") },
    { id: "tool.line", label: "Línea", shortcut: "\\", enabled: () => true, run: ({ view }) => view.setTool("line") },
    { id: "tool.pen", label: "Pluma", shortcut: "P", enabled: () => true, run: ({ view }) => view.setTool("pen") },
    { id: "tool.brush", label: "Pincel", shortcut: "B", enabled: () => true, run: ({ view }) => view.setTool("brush") },
    { id: "tool.eraser", label: "Goma", shortcut: "Shift+E", enabled: () => true, run: ({ view }) => view.setTool("eraser") },
    { id: "tool.shapeBuilder", label: "Creador de formas", shortcut: "Shift+M", enabled: () => true, run: ({ view }) => view.setTool("shapeBuilder") },
    { id: "tool.freeTransform", label: "Transformación libre", shortcut: "E", enabled: () => true, run: ({ view }) => view.setTool("freeTransform") },
    { id: "tool.blend", label: "Fusión", shortcut: "W", enabled: () => true, run: ({ view }) => view.setTool("blend") },
    { id: "tool.text", label: "Texto", shortcut: "T", enabled: () => true, run: ({ view }) => view.setTool("text") },
    { id: "tool.artboard", label: "Mesa de trabajo", shortcut: "Shift+O", enabled: () => true, run: ({ view }) => view.setTool("artboard") },
    { id: "tool.measure", label: "Medidas", shortcut: "K", enabled: () => true, run: ({ view }) => view.setTool("measure") },
    { id: "tool.dimension", label: "Cota", shortcut: "Shift+K", enabled: () => true, run: ({ view }) => view.setTool("dimension") },
    { id: "tool.hand", label: "Mano", shortcut: "H", enabled: () => true, run: ({ view }) => view.setTool("hand") },
    { id: "tool.zoom", label: "Zoom", shortcut: "Z", enabled: () => true, run: ({ view }) => view.setTool("zoom") },
    {
      id: "tool.sizeDown",
      label: "Reducir tamaño de pincel/goma",
      shortcut: "[",
      enabled: (s) => s.view.tool === "brush" || s.view.tool === "eraser",
      run: ({ view }) => {
        const snap = view.getSnapshot();
        if (snap.tool === "brush") {
          const step = snap.brushSize <= 2 ? 0.5 : snap.brushSize <= 10 ? 1 : 2;
          view.setBrushSize(Math.round((snap.brushSize - step) * 10) / 10);
        } else if (snap.tool === "eraser") {
          const step = snap.eraserSize <= 4 ? 1 : snap.eraserSize <= 15 ? 2 : 5;
          view.setEraserSize(Math.round((snap.eraserSize - step) * 10) / 10);
        }
      },
    },
    {
      id: "tool.sizeUp",
      label: "Aumentar tamaño de pincel/goma",
      shortcut: "]",
      enabled: (s) => s.view.tool === "brush" || s.view.tool === "eraser",
      run: ({ view }) => {
        const snap = view.getSnapshot();
        if (snap.tool === "brush") {
          const step = snap.brushSize < 2 ? 0.5 : snap.brushSize < 10 ? 1 : 2;
          view.setBrushSize(Math.round((snap.brushSize + step) * 10) / 10);
        } else if (snap.tool === "eraser") {
          const step = snap.eraserSize < 4 ? 1 : snap.eraserSize < 15 ? 2 : 5;
          view.setEraserSize(Math.round((snap.eraserSize + step) * 10) / 10);
        }
      },
    },
    // Illustrator-style paint & drawing mode shortcuts.
    {
      id: "paint.toggleTarget",
      label: "Alternar relleno y trazo",
      shortcut: "X",
      enabled: hasDoc,
      run: ({ view }) => view.togglePaintTarget(),
    },
    {
      id: "paint.swap",
      label: "Intercambiar relleno y trazo",
      shortcut: "Shift+X",
      enabled: hasDoc,
      run: ({ store, view, selection }) => swapFillAndStroke(store, view, selection),
    },
    {
      id: "paint.default",
      label: "Relleno y trazo por defecto",
      shortcut: "D",
      enabled: hasDoc,
      run: ({ store, view, selection }) => resetDefaultPaint(store, view, selection),
    },
    {
      id: "paint.solid",
      label: "Aplicar color sólido",
      shortcut: ",",
      enabled: hasDoc,
      run: ({ store, view, selection }) => applyPaintKind(store, view, selection, view.getSnapshot().paintTarget, "solid"),
    },
    {
      id: "paint.gradient",
      label: "Aplicar degradado",
      shortcut: ".",
      enabled: hasDoc,
      run: ({ store, view, selection }) => applyPaintKind(store, view, selection, "fill", "gradient"),
    },
    {
      id: "paint.none",
      label: "Sin relleno ni trazo",
      shortcut: "/",
      enabled: hasDoc,
      run: ({ store, view, selection }) => applyPaintKind(store, view, selection, view.getSnapshot().paintTarget, "none"),
    },
    {
      id: "paint.cycleDrawMode",
      label: "Cambiar modo de dibujo",
      shortcut: "Shift+D",
      enabled: hasDoc,
      run: ({ store, view, selection }) => view.cycleDrawMode(canDrawInside(store.getSnapshot().document, selection)),
    },
    // Keyboard canvas panning (PageUp/PageDown ±120 px; Alt+Arrows ±40 px; Shift+Alt+Arrows ±160 px).
    { id: "view.pan.pageUp", label: "Desplazar arriba", shortcut: "PageUp", enabled: hasDoc, run: ({ view }) => view.viewport.panBy(0, 120) },
    { id: "view.pan.pageDown", label: "Desplazar abajo", shortcut: "PageDown", enabled: hasDoc, run: ({ view }) => view.viewport.panBy(0, -120) },
    { id: "view.pan.pageLeft", label: "Desplazar izquierda", shortcut: "Shift+PageUp", enabled: hasDoc, run: ({ view }) => view.viewport.panBy(120, 0) },
    { id: "view.pan.pageRight", label: "Desplazar derecha", shortcut: "Shift+PageDown", enabled: hasDoc, run: ({ view }) => view.viewport.panBy(-120, 0) },
    { id: "view.pan.altLeft", label: "Desplazar izquierda", shortcut: "Alt+ArrowLeft", enabled: hasDoc, run: ({ view }) => view.viewport.panBy(40, 0) },
    { id: "view.pan.altRight", label: "Desplazar derecha", shortcut: "Alt+ArrowRight", enabled: hasDoc, run: ({ view }) => view.viewport.panBy(-40, 0) },
    { id: "view.pan.altUp", label: "Desplazar arriba", shortcut: "Alt+ArrowUp", enabled: hasDoc, run: ({ view }) => view.viewport.panBy(0, 40) },
    { id: "view.pan.altDown", label: "Desplazar abajo", shortcut: "Alt+ArrowDown", enabled: hasDoc, run: ({ view }) => view.viewport.panBy(0, -40) },
    { id: "view.pan.altLeft.far", label: "Desplazar izquierda", shortcut: "Shift+Alt+ArrowLeft", enabled: hasDoc, run: ({ view }) => view.viewport.panBy(160, 0) },
    { id: "view.pan.altRight.far", label: "Desplazar derecha", shortcut: "Shift+Alt+ArrowRight", enabled: hasDoc, run: ({ view }) => view.viewport.panBy(-160, 0) },
    { id: "view.pan.altUp.far", label: "Desplazar arriba", shortcut: "Shift+Alt+ArrowUp", enabled: hasDoc, run: ({ view }) => view.viewport.panBy(0, 160) },
    { id: "view.pan.altDown.far", label: "Desplazar abajo", shortcut: "Shift+Alt+ArrowDown", enabled: hasDoc, run: ({ view }) => view.viewport.panBy(0, -160) },
  ];
  for (const a of actions) r.register(a);
  registerWindowActions(r);
}

/** The Ventana menu: one checkable entry per panel section, and the reset. */
function registerWindowActions(r: ActionRegistry): void {
  for (const id of SECTION_IDS) {
    r.register({
      id: `window.${id}`,
      label: SECTION_LABELS[id],
      menu: "ventana",
      enabled: () => true,
      checked: (s) => !s.view.layout.hidden.includes(id),
      run: ({ view }) => {
        // A section brought back into a hidden panel has to be seen.
        if (!view.getSnapshot().panel && view.getSnapshot().layout.hidden.includes(id)) view.togglePanel();
        view.layout.toggleHidden(id);
      },
    });
  }
  r.register({
    id: "window.floatingBar",
    label: "Barra flotante",
    menu: "ventana",
    enabled: () => true,
    checked: (s) => s.view.layout.floatingBar.visible,
    run: ({ view }) => view.layout.toggleFloatingBar(),
  });
  r.register({
    id: "window.reset",
    label: "Restablecer disposición",
    menu: "ventana",
    enabled: () => true,
    run: ({ view }) => {
      view.layout.resetSections();
    },
  });
}
