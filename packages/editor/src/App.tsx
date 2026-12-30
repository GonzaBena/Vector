import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { installClipboardEvents, registerClipboardActions } from "./actions/clipboard";
import { registerEditActions } from "./actions/edit";
import { registerEffectActions } from "./actions/effects";
import { baseName, docDisplayName, FileFlows, registerFileActions } from "./actions/file";
import { registerImageActions } from "./actions/image";
import { registerImportExportActions } from "./actions/import-export";
import { registerHelpActions } from "./actions/help";
import { registerObjectActions } from "./actions/object";
import { placeholderRegistry } from "./actions/placeholders";
import { pendingGuards, inTextField, type ActionContext, type ActionRegistry, type EditorState } from "./actions/registry";
import { registerSettingsActions } from "./actions/settings";
import { registerViewActions } from "./actions/view";
import type { DocStore } from "./doc/doc-store";
import { DocStoreContext, useDocSnapshot } from "./doc/store-context";
import { Clipboard } from "./edit/clipboard";
import { applyPaintKind, canDrawInside, resetDefaultPaint, swapFillAndStroke } from "./edit/paint-actions";
import { Selection, type SelectionSnapshot } from "./edit/selection";
import { hasPendingTextEdit } from "./edit/text-edit";
import { serverApi, type FileApi } from "./net/api";
import { measureFrame, type FontSupport, type MeasureText } from "./tools/types";
import { CanvasView } from "./ui/CanvasView";
import { ContextBar } from "./ui/ContextBar";
import { DocumentTabs } from "./ui/DocumentTabs";
import { modalOpen } from "./ui/dialogs/Dialog";
import { FileDialogs } from "./ui/dialogs/FileDialogs";
import { EmptyState } from "./ui/EmptyState";
import { AlignSection } from "./ui/AlignSection";
import { AgentSidebar } from "./ui/AgentSidebar";
import { ColorPanel } from "./ui/ColorPanel";
import { EffectsPanel } from "./ui/EffectsPanel";
import { HistoryPanel } from "./ui/HistoryPanel";
import { LayersPanel } from "./ui/LayersPanel";
import { MenuBar } from "./ui/MenuBar";
import { PalettesPanel } from "./ui/PalettesPanel";
import {
  runNativeMenuAction,
  serializeNativeMenus,
  type NativeMenuActionPayload,
  type NativeMenuSpec,
} from "./ui/native-menu";
import { PropertiesPanel } from "./ui/PropertiesPanel";
import { SideDock } from "./ui/SideDock";
import { TransparencyPanel } from "./ui/TransparencyPanel";
import { View3dControl } from "./ui/View3dControl";
import { VolumePanel } from "./ui/VolumePanel";
import { VariablesPanel } from "./ui/VariablesPanel";
import { StatusBar } from "./ui/StatusBar";
import { FloatingToolbar } from "./ui/floating/FloatingToolbar";
import { installKeepInView } from "./ui/keep-in-view";
import { Toasts, useLastAiEdit } from "./ui/Toasts";
import { selectionSwatches, Toolbar } from "./ui/Toolbar";
import { ViewContext, ViewState } from "./view/view-state";
import type { SectionId } from "./view/layout-state";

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
  registerEffectActions(r, flows);
  registerSettingsActions(r, flows);
  registerHelpActions(r, flows);
  return r;
}

type DesktopBridge = {
  readonly isDesktop?: boolean;
  readonly platform?: string;
  readonly hasNativeMenu?: boolean;
  onOpenFile?: (cb: (filePath: string) => void) => () => void;
  onOpenDialog?: (cb: (dialog: "cloud") => void) => () => void;
  setNativeMenu?: (menus: readonly NativeMenuSpec[]) => void;
  onMenuAction?: (cb: (payload: NativeMenuActionPayload) => void) => () => void;
  onFullscreenChange?: (cb: (fullscreen: boolean) => void) => () => void;
};

function getDesktopBridge(): DesktopBridge | undefined {
  return (window as { vectorDesktop?: DesktopBridge }).vectorDesktop;
}

/** The editor's layout, as in the design: menus, context bar, tools, canvas, side panel, status. */
export function App({ registry, store, api = serverApi }: Props) {
  const [view] = useState(() => new ViewState());
  const [flows] = useState(() => new FileFlows(store, api));
  useEffect(() => flows.start(), [flows]);
  useEffect(() => installKeepInView(), []);
  useEffect(() => {
    const desktop = getDesktopBridge();
    if (!desktop) return;
    const offFile = desktop.onOpenFile?.((filePath) => {
      void flows.openPath(filePath);
    });
    const offDialog = desktop.onOpenDialog?.((dialog) => {
      flows.show({ kind: dialog });
    });
    return () => {
      offFile?.();
      offDialog?.();
    };
  }, [flows]);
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
  const { home, cloud, server, recent } = useSyncExternalStore(flows.subscribe, flows.getSnapshot);
  const desktop = getDesktopBridge();
  const hasNativeMenu = desktop?.hasNativeMenu === true;
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [textInputFocused, setTextInputFocused] = useState(false);
  const [openSectionReq, setOpenSectionReq] = useState<{ id: SectionId; seq: number } | null>(null);
  const [selection] = useState(() => new Selection());
  // The canvas publishes its text measurer here (it has the fonts); the context bar reads it.
  const [measure] = useState<{ current: MeasureText }>(() => ({ current: measureFrame }));
  // Likewise its font loader, for the properties panel.
  const [fonts] = useState<{ current: FontSupport | undefined }>(() => ({ current: undefined }));
  const doc = useDocSnapshot();
  const viewSnap = useSyncExternalStore(view.subscribe, view.getSnapshot);
  const layoutSnap = viewSnap.layout;
  const selected = useSyncExternalStore(selection.onChange, () => selection.ids);
  const aiEdit = useLastAiEdit();
  const state: EditorState = useMemo(() => ({ doc, view: viewSnap, selection: selected }), [doc, viewSnap, selected]);
  const swatches = useMemo(
    () => selectionSwatches(doc.document, selected, viewSnap.activePaint),
    [doc.document, selected, viewSnap.activePaint],
  );
  const insideAllowed = useMemo(() => canDrawInside(doc.document, selection), [doc.document, selection, selected]);
  const ctx: ActionContext = useMemo(() => ({ store, view, selection }), [store, view, selection]);

  // Preserve selection per tab and prune stale node ids after edits.
  const tabSelectionsRef = useRef(new Map<string, SelectionSnapshot>());
  useEffect(() => {
    const tabSelections = tabSelectionsRef.current;
    let seenTabId = store.getSnapshot().activeTabId;
    let seenDoc = store.getSnapshot().document;
    if (seenDoc !== null) selection.prune(seenDoc);
    return store.subscribe(() => {
      const s = store.getSnapshot();
      const openIds = new Set(s.tabs.map((t) => t.id));
      for (const id of [...tabSelections.keys()]) {
        if (!openIds.has(id)) {
          tabSelections.delete(id);
          view.deleteTabCamera(id);
        }
      }
      if (s.activeTabId !== seenTabId) {
        if (seenTabId !== null && openIds.has(seenTabId)) {
          tabSelections.set(seenTabId, selection.snapshot());
        }
        seenTabId = s.activeTabId;
        seenDoc = s.document;
        selection.restore(seenTabId !== null ? tabSelections.get(seenTabId) : undefined, seenDoc);
        return;
      }
      if (s.document === seenDoc) return;
      seenDoc = s.document;
      if (seenDoc === null) selection.clear();
      else selection.prune(seenDoc);
    });
  }, [store, selection, view]);

  // Sync active document & live selection to the hub so MCP tools (`get_active_document`, `get_selection`) stay in lockstep.
  useEffect(() => {
    const push = () => {
      const snap = store.getSnapshot();
      store.sendEditorState({
        activePath: snap.path,
        selection: {
          ids: selection.ids,
          scope: selection.scope,
          layers: selection.pickedLayers,
        },
      });
    };
    push();
    const offStore = store.subscribe(push);
    const offSel = selection.onChange(push);
    return () => {
      offStore();
      offSel();
    };
  }, [store, selection]);

  // Apply remote selection updates sent via MCP (`set_selection`).
  useEffect(() => {
    return store.onSelectionEvent((ev) => {
      const snap = store.getSnapshot();
      if (snap.path === ev.path) {
        selection.restore({ ids: ev.ids, scope: ev.scope, layers: ev.layers }, snap.document);
        return;
      }
      const tab = snap.tabs.find((t) => t.path === ev.path);
      if (tab !== undefined) {
        tabSelectionsRef.current.set(tab.id, { ids: ev.ids, scope: ev.scope, layers: ev.layers });
      }
    });
  }, [store, selection]);

  // Native macOS menu bar & integrated titlebar fullscreen tracking.
  useEffect(() => {
    if (!hasNativeMenu || !desktop) return;
    const offFull = desktop.onFullscreenChange?.((full) => setIsFullscreen(full));
    const offAction = desktop.onMenuAction?.((payload) => {
      runNativeMenuAction(payload, actions, stateRef.current, ctx);
    });
    const onFocusIn = (e: FocusEvent) => setTextInputFocused(inTextField(e.target));
    const onFocusOut = (e: FocusEvent) => setTextInputFocused(inTextField(e.relatedTarget));
    document.addEventListener("focusin", onFocusIn, true);
    document.addEventListener("focusout", onFocusOut, true);
    setTextInputFocused(inTextField(document.activeElement));
    return () => {
      offFull?.();
      offAction?.();
      document.removeEventListener("focusin", onFocusIn, true);
      document.removeEventListener("focusout", onFocusOut, true);
    };
  }, [hasNativeMenu, desktop, actions, ctx]);

  const lastMenuSpecRef = useRef<string>("");
  useEffect(() => {
    if (!hasNativeMenu || !desktop?.setNativeMenu) return;
    const spec = serializeNativeMenus(actions, state, { textInputFocused });
    const serialized = JSON.stringify(spec);
    if (serialized === lastMenuSpecRef.current) return;
    lastMenuSpecRef.current = serialized;
    desktop.setNativeMenu(spec);
  }, [hasNativeMenu, desktop, actions, state, textInputFocused, recent, home]);

  // Shortcuts. The canvas' tools see keys first (capture phase) and prevent the ones they use.
  const stateRef = useRef(state);
  stateRef.current = state;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || modalOpen()) return;
      const a = actions.byShortcut(e);
      if (a === undefined || a.later || a.viaEvent) return;
      e.preventDefault();
      // Holding a panel toggle shortcut should not rapidly flicker the panel open/closed.
      if (e.repeat && (a.id === "view.agent" || a.id === "view.panel")) return;
      // With a guard pending (a text still being typed) what is enabled is not known yet: `run` checks again once the guards are done.
      if (pendingGuards() !== null || a.enabled(stateRef.current)) void a.run(ctx);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [actions, ctx]);

  // Cut, copy and paste run from the document's events (a text field keeps its own).
  useEffect(() => installClipboardEvents({ ctx, clipboard }), [ctx, clipboard]);

  // The window's title: `• caja.vct — Vector` or `• Sin título 1 (sin guardar) — Vector`.
  useEffect(() => {
    if (doc.path === null) {
      document.title = "Vector";
      return;
    }
    const label = doc.persisted ? baseName(doc.path) : docDisplayName(doc.path, doc.document?.name);
    const unsaved = doc.dirty || !doc.persisted;
    document.title = `${unsaved ? "• " : ""}${label}${!doc.persisted ? " (sin guardar)" : ""} — Vector`;
  }, [doc.path, doc.persisted, doc.dirty, doc.document?.name]);

  // With any unsaved tab (dirty or in-RAM) or an active uncommitted text edit, ask before leaving the page.
  useEffect(() => {
    if (doc.tabs.length === 0) return;
    const onUnload = (e: BeforeUnloadEvent) => {
      if (!store.hasUnsavedChanges() && !hasPendingTextEdit()) return;
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onUnload);
    return () => window.removeEventListener("beforeunload", onUnload);
  }, [doc.tabs.length, store]);

  const hasDoc = doc.document !== null;
  const mcpDocs = useMemo(
    () => (server?.openDocuments ?? []).filter((d) => d.mcpActive === true || d.openedBy === "mcp"),
    [server],
  );

  const appClass = [
    "app",
    hasDoc ? null : "is-empty",
    hasNativeMenu ? "is-mac-desktop" : null,
    isFullscreen ? "is-fullscreen" : null,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={appClass}>
      <MenuBar
        registry={actions}
        state={state}
        ctx={ctx}
        nativeMenu={hasNativeMenu}
        aiEdit={aiEdit}
        aiTurnCount={doc.history.lastAiTurnCount}
        onUndoAiTurn={() => void store.undoAiTurn().catch((e) => store.reportError(e))}
        home={home}
        mcpDocs={mcpDocs}
        onOpenMcpDoc={(path) => void flows.openPath(path)}
        onMcpClick={() => flows.show({ kind: "claude" })}
        agentOpen={viewSnap.agentPanel}
        onToggleAgent={() => view.toggleAgentPanel()}
      />
      {hasDoc && <ContextBar selection={selection} measure={measure} flows={flows} />}
      <div className="app-body">
        <AgentSidebar
          open={viewSnap.agentPanel}
          fullscreen={viewSnap.agentFullscreen}
          prefs={viewSnap.prefs.agent}
          {...(flows.api.terminal ? { api: flows.api.terminal } : {})}
          activeDocPath={doc.path}
          activeDocPersisted={doc.persisted}
          fallbackDir={flows.lastDir ?? null}
          activeDoc={doc.document}
          selection={selection}
          measure={measure}
          home={home}
          onWidthChange={(w) => view.prefs.setAgent({ sidebarWidth: w })}
          onResetWidth={() => view.prefs.setAgent({ sidebarWidth: 420 })}
          onToggleFullscreen={() => view.toggleAgentFullscreen()}
          onClosePanel={() => view.setAgentPanel(false)}
          onOpenSettings={() => flows.show({ kind: "preferences", tab: "agent" })}
        />
        {hasDoc && (
          <Toolbar
            active={viewSnap.tool}
            onSelect={(t) => view.setTool(t)}
            fill={swatches.fill}
            stroke={swatches.stroke}
            paintTarget={viewSnap.paintTarget}
            onSelectPaintTarget={(target, alreadyActive) => {
              view.setPaintTarget(target);
              if (alreadyActive) {
                if (!viewSnap.panel) view.togglePanel();
                setOpenSectionReq((prev) => ({ id: "color", seq: (prev?.seq ?? 0) + 1 }));
              }
            }}
            onSwapPaint={() => swapFillAndStroke(store, view, selection)}
            onResetPaint={() => resetDefaultPaint(store, view, selection)}
            onPaintKind={(kind) => applyPaintKind(store, view, selection, viewSnap.paintTarget, kind)}
            drawMode={viewSnap.drawMode}
            canDrawInside={insideAllowed}
            onDrawMode={(mode) => view.setDrawMode(mode)}
            expanded={layoutSnap.toolbarExpanded}
            onToggleExpanded={() => view.layout.toggleToolbarExpanded()}
          />
        )}
        <main className="canvas-area">
          {doc.tabs.length > 0 && (
            <DocumentTabs
              tabs={doc.tabs}
              activeTabId={doc.activeTabId}
              home={home}
              onSelect={(id) => void flows.selectTab(id)}
              onClose={(id) => void flows.closeTab(id)}
              onNew={() => flows.show({ kind: "new" })}
            />
          )}
          <div className="canvas-stage">
            <CanvasView selection={selection} registry={actions} flows={flows} measure={measure} fonts={fonts} empty={<EmptyState flows={flows} />} />
            {hasDoc && <FloatingToolbar registry={actions} state={state} ctx={ctx} measure={measure} fonts={fonts} />}
            {hasDoc && <View3dControl registry={actions} state={state} ctx={ctx} />}
            <Toasts />
          </div>
        </main>
        {hasDoc && (
          <SideDock
            visible={viewSnap.panel}
            layout={view.layout}
            layoutSnap={layoutSnap}
            onTogglePanel={() => view.togglePanel()}
            openSectionReq={openSectionReq}
            renderSection={(id) => {
              if (id === "capas") return <LayersPanel selection={selection} registry={actions} />;
              if (id === "propiedades") return <PropertiesPanel selection={selection} measure={measure} fonts={fonts} flows={flows} />;
              if (id === "transparencia") return <TransparencyPanel selection={selection} />;
              if (id === "efectos") return <EffectsPanel selection={selection} flows={flows} />;
              if (id === "color") return <ColorPanel selection={selection} />;
              if (id === "paletas") return <PalettesPanel selection={selection} />;
              if (id === "alinear") return <AlignSection selection={selection} measure={measure} />;
              if (id === "volumen") return <VolumePanel selection={selection} />;
              if (id === "historial") return <HistoryPanel />;
              return <VariablesPanel flows={flows} selection={selection} fonts={fonts} />;
            }}
          />
        )}
      </div>
      <StatusBar
        port={location.port}
        server={server}
        cloud={cloud}
        onOpenServer={() => flows.show({ kind: "server" })}
        onOpenCloud={() => flows.show({ kind: "cloud" })}
        onSyncCloud={() => flows.syncCloud()}
        onResolveCloudConflict={(item) => flows.show({ kind: "cloudConflict", item })}
      />
      <FileDialogs flows={flows} registry={actions} view={view} selection={selection} measure={measure} />
    </div>
  );
}
