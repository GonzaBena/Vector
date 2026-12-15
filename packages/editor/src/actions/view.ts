import { zoomStep } from "../view/viewport";
import type { ViewState } from "../view/view-state";
import type { Action, ActionRegistry, EditorState } from "./registry";

const hasDoc = (s: EditorState) => s.doc.document !== null;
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
        if (doc) view.viewport.fit(doc.page);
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
      id: "view.rulers",
      label: "Reglas",
      menu: "ver",
      shortcut: "Ctrl+R",
      enabled: () => true,
      checked: (s) => s.view.rulers,
      run: ({ view }) => view.toggleRulers(),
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
      id: "view.panel",
      label: "Panel lateral",
      menu: "ver",
      shortcut: "F7",
      enabled: () => true,
      checked: (s) => s.view.panel,
      run: ({ view }) => view.togglePanel(),
    },
    { id: "tool.select", label: "Seleccionar", shortcut: "V", enabled: () => true, run: ({ view }) => view.setTool("select") },
    { id: "tool.nodes", label: "Nodos", shortcut: "A", enabled: () => true, run: ({ view }) => view.setTool("nodes") },
    { id: "tool.rect", label: "Rectángulo", shortcut: "M", enabled: () => true, run: ({ view }) => view.setTool("rect") },
    { id: "tool.ellipse", label: "Elipse", shortcut: "L", enabled: () => true, run: ({ view }) => view.setTool("ellipse") },
    { id: "tool.line", label: "Línea", shortcut: "\\", enabled: () => true, run: ({ view }) => view.setTool("line") },
    { id: "tool.pen", label: "Pluma", shortcut: "P", enabled: () => true, run: ({ view }) => view.setTool("pen") },
    { id: "tool.text", label: "Texto", shortcut: "T", enabled: () => true, run: ({ view }) => view.setTool("text") },
    { id: "tool.hand", label: "Mano", shortcut: "H", enabled: () => true, run: ({ view }) => view.setTool("hand") },
    { id: "tool.zoom", label: "Zoom", shortcut: "Z", enabled: () => true, run: ({ view }) => view.setTool("zoom") },
  ];
  for (const a of actions) r.register(a);
}
