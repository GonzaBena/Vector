import { useEffect, useRef, type KeyboardEvent } from "react";
import { isTemplatePath, tildePath } from "../actions/file";
import { formatShortcut } from "../actions/registry";
import type { TabSnapshot } from "../doc/doc-store";

type Props = {
  tabs: readonly TabSnapshot[];
  activeTabId: string | null;
  home: string | null;
  onSelect: (tabId: string) => void;
  onClose: (tabId: string) => void;
  onNew: () => void;
};

/**
 * Document tab strip rendered directly above the top ruler inside `.canvas-area`.
 * Supports switching tabs, unsaved indicators, middle-click close, keyboard navigation and `+` new doc.
 */
export function DocumentTabs({ tabs, activeTabId, home, onSelect, onClose, onNew }: Props) {
  const tabRefs = useRef(new Map<string, HTMLDivElement>());

  // Keep the active tab scrolled into view when switching or opening tabs.
  useEffect(() => {
    if (activeTabId === null) return;
    const el = tabRefs.current.get(activeTabId);
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }, [activeTabId, tabs.length]);

  const onTabKeyDown = (e: KeyboardEvent<HTMLDivElement>, idx: number) => {
    if (tabs.length === 0) return;
    let next = -1;
    if (e.key === "ArrowRight") next = (idx + 1) % tabs.length;
    else if (e.key === "ArrowLeft") next = (idx - 1 + tabs.length) % tabs.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = tabs.length - 1;
    if (next < 0) return;
    e.preventDefault();
    const target = tabs[next]!;
    onSelect(target.id);
    tabRefs.current.get(target.id)?.focus();
  };

  return (
    <div className="doc-tabs" role="tablist" aria-label="Documentos abiertos">
      <div className="doc-tabs-scroll">
        {tabs.map((tab, idx) => {
          const active = tab.id === activeTabId;
          const unsaved = tab.dirty || !tab.persisted;
          const tpl = tab.persisted && isTemplatePath(tab.path);
          const tooltip = tab.persisted
            ? `${tildePath(tab.path, home)}${tab.dirty ? " · Sin guardar" : ""}`
            : `${tab.name} · Sin guardar en disco`;
          return (
            <div
              key={tab.id}
              ref={(el) => {
                if (el) tabRefs.current.set(tab.id, el);
                else tabRefs.current.delete(tab.id);
              }}
              role="tab"
              aria-selected={active}
              tabIndex={active ? 0 : -1}
              className={`doc-tab${active ? " active" : ""}${unsaved ? " is-unsaved" : ""}`}
              title={tooltip}
              onClick={() => onSelect(tab.id)}
              onMouseDown={(e) => {
                if (e.button === 1) e.preventDefault();
              }}
              onAuxClick={(e) => {
                if (e.button === 1) {
                  e.preventDefault();
                  onClose(tab.id);
                }
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onSelect(tab.id);
                  return;
                }
                onTabKeyDown(e, idx);
              }}
            >
              {unsaved && <span className="dot doc-tab-dot" aria-label="Sin guardar" title="Sin guardar" />}
              <span className="doc-tab-name">{tab.name}</span>
              {tpl && <span className="doc-tab-badge">plantilla</span>}
              <button
                type="button"
                className="doc-tab-close"
                tabIndex={-1}
                aria-label={`Cerrar ${tab.name}`}
                title={`Cerrar documento (${formatShortcut("Ctrl+W")})`}
                onClick={(e) => {
                  e.stopPropagation();
                  onClose(tab.id);
                }}
              >
                ×
              </button>
            </div>
          );
        })}
      </div>
      <button
        type="button"
        className="doc-tab-new"
        aria-label="Nuevo documento"
        title={`Nuevo documento (${formatShortcut("Ctrl+N")})`}
        onClick={onNew}
      >
        +
      </button>
    </div>
  );
}
