import { useMemo, useState } from "react";
import { placeholderRegistry } from "./actions/placeholders";
import type { ActionContext, ActionRegistry, EditorState } from "./actions/registry";
import type { DocStore } from "./doc/doc-store";
import { connectStore, DocStoreContext, useDocSnapshot } from "./doc/store-context";
import { ContextBar } from "./ui/ContextBar";
import { LayersPanel } from "./ui/LayersPanel";
import { MenuBar } from "./ui/MenuBar";
import { PropertiesPanel } from "./ui/PropertiesPanel";
import { StatusBar } from "./ui/StatusBar";
import { Toasts, useLastAiEdit } from "./ui/Toasts";
import { Toolbar, type ToolId } from "./ui/Toolbar";

/** `store`: the document store; by default one connected to the hub this page came from. */
type Props = { registry?: ActionRegistry; store?: DocStore };

/** Module-wide so that StrictMode's double render does not open a second connection. */
let pageStore: DocStore | undefined;
const defaultStore = () => (pageStore ??= connectStore(location.host));

/** The editor's layout, as in the design: menus, context bar, tools, canvas, side panel, status. */
export function App({ registry, store }: Props) {
  const docStore = store ?? defaultStore();
  return (
    <DocStoreContext.Provider value={docStore}>
      <Layout registry={registry} store={docStore} />
    </DocStoreContext.Provider>
  );
}

function Layout({ registry, store }: { registry: ActionRegistry | undefined; store: DocStore }) {
  const actions = useMemo(() => registry ?? placeholderRegistry(), [registry]);
  const [tool, setTool] = useState<ToolId>("select");
  const doc = useDocSnapshot();
  const aiEdit = useLastAiEdit();
  const state: EditorState = useMemo(() => ({ doc }), [doc]);
  const ctx: ActionContext = useMemo(() => ({ store }), [store]);
  return (
    <div className="app">
      <MenuBar registry={actions} state={state} ctx={ctx} aiEdit={aiEdit} />
      <ContextBar />
      <div className="app-body">
        <Toolbar active={tool} onSelect={setTool} />
        <main className="canvas-area">
          <div className="ruler ruler-corner" aria-hidden="true" />
          <div className="ruler ruler-top" aria-hidden="true" />
          <div className="ruler ruler-left" aria-hidden="true" />
          <Toasts />
        </main>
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
      </div>
      <StatusBar port={location.port} />
    </div>
  );
}
