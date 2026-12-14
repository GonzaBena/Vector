import { useMemo, useState } from "react";
import { placeholderRegistry } from "./actions/placeholders";
import type { ActionRegistry } from "./actions/registry";
import { ContextBar } from "./ui/ContextBar";
import { LayersPanel } from "./ui/LayersPanel";
import { MenuBar } from "./ui/MenuBar";
import { PropertiesPanel } from "./ui/PropertiesPanel";
import { StatusBar } from "./ui/StatusBar";
import { Toolbar, type ToolId } from "./ui/Toolbar";

type Props = { registry?: ActionRegistry };

/** The editor's layout, as in the design: menus, context bar, tools, canvas, side panel, status. */
export function App({ registry }: Props) {
  const actions = useMemo(() => registry ?? placeholderRegistry(), [registry]);
  const [tool, setTool] = useState<ToolId>("select");
  return (
    <div className="app">
      <MenuBar registry={actions} state={{}} />
      <ContextBar />
      <div className="app-body">
        <Toolbar active={tool} onSelect={setTool} />
        <main className="canvas-area">
          <div className="ruler ruler-corner" aria-hidden="true" />
          <div className="ruler ruler-top" aria-hidden="true" />
          <div className="ruler ruler-left" aria-hidden="true" />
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
      <StatusBar />
    </div>
  );
}
