import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { placeholderRegistry } from "./actions/placeholders";
import type { ActionContext, ActionRegistry, EditorState } from "./actions/registry";
import { registerViewActions } from "./actions/view";
import type { DocStore } from "./doc/doc-store";
import { DocStoreContext, useDocSnapshot } from "./doc/store-context";
import { Selection } from "./edit/selection";
import { CanvasView } from "./ui/CanvasView";
import { ContextBar } from "./ui/ContextBar";
import { LayersPanel } from "./ui/LayersPanel";
import { MenuBar } from "./ui/MenuBar";
import { PropertiesPanel } from "./ui/PropertiesPanel";
import { StatusBar } from "./ui/StatusBar";
import { Toasts, useLastAiEdit } from "./ui/Toasts";
import { Toolbar } from "./ui/Toolbar";
import { ViewContext, ViewState } from "./view/view-state";

/**
 * `store`: the document store. App never opens a connection itself: main.tsx builds the store
 * (`connectStore(location.host)`) and tests pass a fake one.
 */
type Props = { registry?: ActionRegistry; store: DocStore };

/** The design's menu entries with the actions implemented so far. */
export function defaultRegistry(): ActionRegistry {
  const r = placeholderRegistry();
  registerViewActions(r);
  return r;
}

/** The editor's layout, as in the design: menus, context bar, tools, canvas, side panel, status. */
export function App({ registry, store }: Props) {
  const [view] = useState(() => new ViewState());
  return (
    <DocStoreContext.Provider value={store}>
      <ViewContext.Provider value={view}>
        <Layout registry={registry} store={store} view={view} />
      </ViewContext.Provider>
    </DocStoreContext.Provider>
  );
}

function Layout({ registry, store, view }: { registry: ActionRegistry | undefined; store: DocStore; view: ViewState }) {
  const actions = useMemo(() => registry ?? defaultRegistry(), [registry]);
  const [selection] = useState(() => new Selection());
  const doc = useDocSnapshot();
  const viewSnap = useSyncExternalStore(view.subscribe, view.getSnapshot);
  const aiEdit = useLastAiEdit();
  const state: EditorState = useMemo(() => ({ doc, view: viewSnap }), [doc, viewSnap]);
  const ctx: ActionContext = useMemo(() => ({ store, view }), [store, view]);

  // Shortcuts. The canvas' tools see keys first (capture phase) and prevent the ones they use.
  const stateRef = useRef(state);
  stateRef.current = state;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const a = actions.byShortcut(e);
      if (a === undefined || a.plan3b) return;
      e.preventDefault();
      if (a.enabled(stateRef.current)) void a.run(ctx);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [actions, ctx]);

  return (
    <div className="app">
      <MenuBar registry={actions} state={state} ctx={ctx} aiEdit={aiEdit} />
      <ContextBar />
      <div className="app-body">
        <Toolbar active={viewSnap.tool} onSelect={(t) => view.setTool(t)} />
        <main className="canvas-area">
          <CanvasView selection={selection} />
          <Toasts />
        </main>
        {viewSnap.panel && (
          <aside className="side-panel">
            <div role="tablist" className="tabs">
              <button type="button" role="tab" className="tab" aria-selected="true">
                Propiedades
              </button>
              <button type="button" role="tab" className="tab" aria-selected="false" disabled title="Variables · 3b">
                Variables<span className="tag">3b</span>
              </button>
            </div>
            <PropertiesPanel />
            <LayersPanel />
          </aside>
        )}
      </div>
      <StatusBar port={location.port} />
    </div>
  );
}
