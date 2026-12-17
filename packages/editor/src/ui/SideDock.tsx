import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  MAIN_PANEL_WIDTH,
  SECONDARY_COMPACT_WIDTH,
  SECONDARY_EXPANDED_WIDTH,
  SECTION_LABELS,
  type LayoutData,
  type LayoutState,
  type PanelColumn,
  type SectionId,
} from "../view/layout-state";
import { PanelSection, SectionIcon } from "./PanelSection";
import { useSectionDrag } from "./use-section-drag";

type Props = {
  visible: boolean;
  layout: LayoutState;
  layoutSnap: LayoutData;
  onTogglePanel(): void;
  renderSection(id: SectionId): ReactNode;
};

/**
 * Illustrator-inspired two-column right dock:
 * - Main column (fixed 320px): Capas on top, Propiedades below by default.
 * - Secondary column (fixed 42px compacted icon rail or 264px expanded): Alinear & Variables by default.
 *   In compact mode, clicking a rail icon opens a clean tethered flyout panel; clicking « expands the
 *   entire column inline, and » compacts it back. Any section can be dragged or transferred between columns.
 */
export function SideDock({ visible, layout, layoutSnap, onTogglePanel, renderSection }: Props) {
  const [flyout, setFlyout] = useState<SectionId | null>(null);
  const secondaryRef = useRef<HTMLDivElement>(null);
  const { handlers, dragVisual } = useSectionDrag(layout, () => setFlyout(null));

  const mainVisible = layoutSnap.main.filter((id) => !layoutSnap.hidden.includes(id));
  const secondaryVisible = layoutSnap.secondary.filter((id) => !layoutSnap.hidden.includes(id));

  // Clear flyout when the secondary column expands or the active section leaves the secondary rail.
  const activeFlyout =
    !layoutSnap.secondaryExpanded && flyout !== null && secondaryVisible.includes(flyout) ? flyout : null;

  useEffect(() => {
    if (activeFlyout === null) return;
    const onPointerDown = (e: PointerEvent) => {
      if (secondaryRef.current?.contains(e.target as Node)) return;
      // Don't dismiss flyout if user clicks inside a top-layer modal dialog (e.g. Variable editor / Color picker).
      if ((e.target as HTMLElement | null)?.closest?.("dialog, .context-menu")) return;
      setFlyout(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setFlyout(null);
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [activeFlyout]);

  if (!visible) {
    return (
      <button
        type="button"
        className="panel-tab"
        aria-label="Mostrar panel"
        title="Mostrar panel (F7)"
        onClick={onTogglePanel}
      >
        ‹
      </button>
    );
  }

  const showSecondary = secondaryVisible.length > 0 || dragVisual !== null;
  const secondaryWidth = layoutSnap.secondaryExpanded ? SECONDARY_EXPANDED_WIDTH : SECONDARY_COMPACT_WIDTH;

  const renderColumnSections = (ids: readonly SectionId[], column: PanelColumn) => {
    const openCount = ids.filter((id) => !layoutSnap.collapsed.includes(id)).length;
    return ids.map((id) => {
      const collapsed = layoutSnap.collapsed.includes(id);
      const dropEdge = dragVisual?.indicator?.sectionId === id ? dragVisual.indicator.edge : null;
      return (
        <PanelSection
          key={id}
          id={id}
          column={column}
          layout={layout}
          collapsed={collapsed}
          bounded={id === "capas" && openCount > 1}
          dragging={dragVisual?.draggingId === id}
          dropEdge={dropEdge}
        >
          {renderSection(id)}
        </PanelSection>
      );
    });
  };

  return (
    <aside className="side-dock" aria-label="Panel lateral" {...handlers}>
      {showSecondary && (
        <div
          ref={secondaryRef}
          className={[
            "dock-col",
            "dock-secondary",
            layoutSnap.secondaryExpanded ? "is-expanded" : "is-compact",
            dragVisual !== null && dragVisual.targetColumn === "secondary" && "is-drop-target",
          ]
            .filter(Boolean)
            .join(" ")}
          data-dock-column="secondary"
          style={{ width: secondaryWidth }}
        >
          <div className="dock-bar">
            <button
              type="button"
              className="dock-toggle"
              aria-label={layoutSnap.secondaryExpanded ? "Compactar columna secundaria" : "Expandir columna secundaria"}
              title={layoutSnap.secondaryExpanded ? "Compactar a íconos" : "Expandir columna secundaria"}
              onClick={() => {
                setFlyout(null);
                layout.toggleSecondaryExpanded();
              }}
            >
              {layoutSnap.secondaryExpanded ? "»" : "«"}
            </button>
          </div>

          {layoutSnap.secondaryExpanded ? (
            <div className="panel-sections">
              {secondaryVisible.length > 0 ? (
                renderColumnSections(secondaryVisible, "secondary")
              ) : (
                <div className="dock-empty-drop">Soltá acá</div>
              )}
            </div>
          ) : (
            <div className="dock-rail" role="toolbar" aria-label="Paneles compactos" aria-orientation="vertical">
              {secondaryVisible.length > 0 ? (
                secondaryVisible.map((id) => {
                  const label = SECTION_LABELS[id];
                  const isOpen = activeFlyout === id;
                  const dropEdge = dragVisual?.indicator?.sectionId === id ? dragVisual.indicator.edge : null;
                  return (
                    <button
                      key={id}
                      type="button"
                      className={[
                        "rail-btn",
                        isOpen && "active",
                        dragVisual?.draggingId === id && "is-dragging",
                        dropEdge !== null && `drop-${dropEdge}`,
                      ]
                        .filter(Boolean)
                        .join(" ")}
                      data-section={id}
                      data-column="secondary"
                      aria-label={label}
                      aria-expanded={isOpen}
                      title={label}
                      onClick={() => setFlyout((cur) => (cur === id ? null : id))}
                    >
                      <SectionIcon id={id} size={16} />
                    </button>
                  );
                })
              ) : (
                <div className="dock-empty-drop rail-drop" title="Soltá una sección aquí">
                  +
                </div>
              )}
            </div>
          )}

          {activeFlyout !== null && (
            <section
              className="dock-flyout"
              aria-label={SECTION_LABELS[activeFlyout]}
              style={{ width: SECONDARY_EXPANDED_WIDTH }}
            >
              <div className="dock-flyout-head">
                <span className="section-icon" aria-hidden="true">
                  <SectionIcon id={activeFlyout} size={13} />
                </span>
                <span className="dock-flyout-title">{SECTION_LABELS[activeFlyout]}</span>
                <button
                  type="button"
                  className="dock-flyout-action"
                  aria-label={`Mover ${SECTION_LABELS[activeFlyout]} al panel principal`}
                  title="Mover al panel principal"
                  onClick={() => {
                    const id = activeFlyout;
                    setFlyout(null);
                    layout.moveToOtherColumn(id);
                  }}
                >
                  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <rect x="9.5" y="2.5" width="4.5" height="11" rx="1" />
                    <path d="M2.5 8h5M5.5 5.8 7.7 8 5.5 10.2" />
                  </svg>
                </button>
                <button
                  type="button"
                  className="dock-flyout-action"
                  aria-label="Cerrar panel emergente"
                  title="Cerrar (Esc)"
                  onClick={() => setFlyout(null)}
                >
                  ×
                </button>
              </div>
              <div className="dock-flyout-body">{renderSection(activeFlyout)}</div>
            </section>
          )}
        </div>
      )}

      <div
        className={[
          "dock-col",
          "dock-main",
          dragVisual !== null && dragVisual.targetColumn === "main" && "is-drop-target",
        ]
          .filter(Boolean)
          .join(" ")}
        data-dock-column="main"
        style={{ width: MAIN_PANEL_WIDTH }}
      >
        <div className="dock-bar">
          <button
            type="button"
            className="panel-hide"
            aria-label="Ocultar panel"
            title="Ocultar panel (F7)"
            onClick={onTogglePanel}
          >
            »
          </button>
        </div>
        <div className="panel-sections">
          {mainVisible.length > 0 ? (
            renderColumnSections(mainVisible, "main")
          ) : (
            <div className="dock-empty-drop">Soltá una sección aquí</div>
          )}
        </div>
      </div>
    </aside>
  );
}
