import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { installClipboardEvents, registerClipboardActions } from "./actions/clipboard";
import { registerEditActions } from "./actions/edit";
import { baseName, FileFlows, registerFileActions } from "./actions/file";
import { registerImageActions } from "./actions/image";
import { registerImportExportActions } from "./actions/import-export";
import { registerHelpActions } from "./actions/help";
import { registerObjectActions } from "./actions/object";
import { placeholderRegistry } from "./actions/placeholders";
import { pendingGuards, type ActionContext, type ActionRegistry, type EditorState } from "./actions/registry";
import { registerSettingsActions } from "./actions/settings";
import { registerViewActions } from "./actions/view";
import type { DocStore } from "./doc/doc-store";
import { DocStoreContext, useDocSnapshot } from "./doc/store-context";
import { Clipboard } from "./edit/clipboard";
import { Selection } from "./edit/selection";
import { hasPendingTextEdit } from "./edit/text-edit";
import { serverApi, type FileApi } from "./net/api";
import { measureFrame, type FontSupport, type MeasureText } from "./tools/types";
import { CanvasView } from "./ui/CanvasView";
import { ContextBar } from "./ui/ContextBar";
import { modalOpen } from "./ui/dialogs/Dialog";
import { FileDialogs } from "./ui/dialogs/FileDialogs";
import { EmptyState } from "./ui/EmptyState";
import { AlignSection } from "./ui/AlignSection";
import { LayersPanel } from "./ui/LayersPanel";
import { MenuBar } from "./ui/MenuBar";
import { PanelResizer } from "./ui/PanelResizer";
import { PanelSection } from "./ui/PanelSection";
import { useSectionDrag } from "./ui/use-section-drag";
import { PropertiesPanel } from "./ui/PropertiesPanel";
import { VariablesPanel } from "./ui/VariablesPanel";
import { StatusBar } from "./ui/StatusBar";
import { Toasts, useLastAiEdit } from "./ui/Toasts";
import { selectionSwatches, Toolbar } from "./ui/Toolbar";
import { clampWidth } from "./view/layout-state";
import { ViewContext, ViewState } from "./view/view-state";

/**
 * `store`: the document store. App never opens a connection itself: main.tsx builds the store
 * (`connectStore(location.host)`) and tests pass a fake one. `api`: the server's `/api` (folder
 * listings, version); tests pass a fake.
 */
type Props = { registry?: ActionRegistry; store: DocStore; api?: FileApi };

/** The design's menu entries with the actions implemented so far. */
export function defaultRegistry(flows: FileFlows, clipboard: Clipboard = new Clipboard()): ActionRegistry {
  const r = placeholderRegistry();
  registerFileActions(r, flows);
  registerImportExportActions(r, flows);
  registerViewActions(r);
  registerEditActions(r);
  registerClipboardActions(r, clipboard);
  registerObjectActions(r);
  registerImageActions(r, flows);
  registerSettingsActions(r, flows);
  registerHelpActions(r, flows);
  return r;
}

/** The editor's layout, as in the design: menus, context bar, tools, canvas, side panel, status. */
export function App({ registry, store, api = serverApi }: Props) {
  const [view] = useState(() => new ViewState());
  const [flows] = useState(() => new FileFlows(store, api));
  useEffect(() => flows.start(), [flows]);
  return (
    <DocStoreContext.Provider value={store}>
      <ViewContext.Provider value={view}>
        <Layout registry={registry} store={store} view={view} flows={flows} />
      </ViewContext.Provider>
    </DocStoreContext.Provider>
  );
}

type LayoutProps = { registry: ActionRegistry | undefined; store: DocStore; view: ViewState; flows: FileFlows };

function Layout({ registry, store, view, flows }: LayoutProps) {
  const [clipboard] = useState(() => new Clipboard());
  const actions = useMemo(() => registry ?? defaultRegistry(flows, clipboard), [registry, flows, clipboard]);
  const { home, cloud } = useSyncExternalStore(flows.subscribe, flows.getSnapshot);
  const [selection] = useState(() => new Selection());
  // The canvas publishes its text measurer here (it has the fonts); the context bar reads it.
  const [measure] = useState<{ current: MeasureText }>(() => ({ current: measureFrame }));
  // Likewise its font loader, for the properties panel.
  const [fonts] = useState<{ current: FontSupport | undefined }>(() => ({ current: undefined }));
  const doc = useDocSnapshot();
  const viewSnap = useSyncExternalStore(view.subscribe, view.getSnapshot);
  const layoutSnap = viewSnap.layout;
  // A smaller window than the one the width was saved in: the panel shrinks with it.
  const [windowWidth, setWindowWidth] = useState(() => window.innerWidth);
  useEffect(() => {
    const onResize = () => setWindowWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const panelWidth = clampWidth(layoutSnap.width, windowWidth);
  const sectionDrag = useSectionDrag(view.layout);
  const selected = useSyncExternalStore(selection.onChange, () => selection.ids);
  const aiEdit = useLastAiEdit();
  const state: EditorState = useMemo(() => ({ doc, view: viewSnap, selection: selected }), [doc, viewSnap, selected]);
  const swatches = useMemo(() => selectionSwatches(doc.document, selected), [doc.document, selected]);
  const ctx: ActionContext = useMemo(() => ({ store, view, selection }), [store, view, selection]);

  // Every new document (an edit, an undo, an MCP edit, another file) drops from the selection
  // what no longer exists or can no longer be selected.
  useEffect(() => {
    let seen = store.getSnapshot().document;
    if (seen !== null) selection.prune(seen);
    return store.subscribe(() => {
      const d = store.getSnapshot().document;
      if (d === seen) return;
      seen = d;
      if (d === null) selection.clear();
      else selection.prune(d);
    });
  }, [store, selection]);

  // Shortcuts. The canvas' tools see keys first (capture phase) and prevent the ones they use.
  const stateRef = useRef(state);
  stateRef.current = state;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || modalOpen()) return;
      const a = actions.byShortcut(e);
      if (a === undefined || a.later || a.viaEvent) return;
      e.preventDefault();
      // With a guard pending (a text still being typed) what is enabled is not known yet: `run` checks again once the guards are done.
      if (pendingGuards() !== null || a.enabled(stateRef.current)) void a.run(ctx);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [actions, ctx]);

  // Cut, copy and paste run from the document's events (a text field keeps its own).
  useEffect(() => installClipboardEvents({ ctx, clipboard }), [ctx, clipboard]);

  // The tab's title: `• caja.vct — Vector` (the dot while there are unsaved changes).
  useEffect(() => {
    document.title = doc.path === null ? "Vector" : `${doc.dirty ? "• " : ""}${baseName(doc.path)} — Vector`;
  }, [doc.path, doc.dirty]);

  // With unsaved changes (or an active uncommitted text edit) the browser asks before leaving the page.
  useEffect(() => {
    if (doc.path === null) return;
    const onUnload = (e: BeforeUnloadEvent) => {
      if (!store.getSnapshot().dirty && !hasPendingTextEdit()) return;
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onUnload);
    return () => window.removeEventListener("beforeunload", onUnload);
  }, [doc.path, store]);

  return (
    <div className="app">
      <MenuBar
        registry={actions}
        state={state}
        ctx={ctx}
        aiEdit={aiEdit}
        home={home}
        cloud={cloud}
        onCloudClick={() => {
          const firstConflict = cloud?.conflicts[0];
          if (firstConflict !== undefined) flows.show({ kind: "cloudConflict", item: firstConflict });
          else flows.show({ kind: "cloud" });
        }}
      />
      <ContextBar selection={selection} measure={measure} />
      <div className="app-body">
        <Toolbar active={viewSnap.tool} onSelect={(t) => view.setTool(t)} fill={swatches.fill} stroke={swatches.stroke} />
        <main className="canvas-area">
          <CanvasView selection={selection} registry={actions} flows={flows} measure={measure} fonts={fonts} empty={<EmptyState flows={flows} />} />
          <Toasts />
        </main>
        {!viewSnap.panel && (
          <button type="button" className="panel-tab" aria-label="Mostrar panel" title="Mostrar panel (F7)" onClick={() => view.togglePanel()}>
            ‹
          </button>
        )}
        {viewSnap.panel && (
          <aside className="side-panel" style={{ width: panelWidth }}>
            <PanelResizer layout={view.layout} width={panelWidth} />
            <div className="panel-bar">
              <button type="button" className="panel-hide" aria-label="Ocultar panel" title="Ocultar panel (F7)" onClick={() => view.togglePanel()}>
                ›
              </button>
            </div>
            <div className="panel-sections" {...sectionDrag}>
              {layoutSnap.order
                .filter((id) => !layoutSnap.hidden.includes(id))
                .map((id) => (
                  <PanelSection key={id} id={id} layout={view.layout} collapsed={layoutSnap.collapsed.includes(id)}>
                    {id === "propiedades" && <PropertiesPanel selection={selection} measure={measure} fonts={fonts} />}
                    {id === "variables" && <VariablesPanel flows={flows} selection={selection} />}
                    {id === "capas" && <LayersPanel selection={selection} registry={actions} />}
                    {id === "alinear" && <AlignSection selection={selection} measure={measure} />}
                  </PanelSection>
                ))}
            </div>
          </aside>
        )}
      </div>
      <StatusBar port={location.port} />
      <FileDialogs flows={flows} registry={actions} view={view} selection={selection} />
    </div>
  );
}
