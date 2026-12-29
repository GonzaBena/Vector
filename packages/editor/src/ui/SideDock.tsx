import { Fragment, useEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import {
  clampColumnWidth,
  MAX_MAIN_PANEL_WIDTH,
  MAX_SECONDARY_PANEL_WIDTH,
  MAX_SECTION_HEIGHT,
  MIN_MAIN_PANEL_WIDTH,
  MIN_SECONDARY_PANEL_WIDTH,
  MIN_SECTION_HEIGHT,
  SECONDARY_COMPACT_WIDTH,
  SECTION_LABELS,
  type LayoutData,
  type LayoutState,
  type PanelColumn,
  type SectionId,
} from "../view/layout-state";
import { PanelSection, SectionIcon } from "./PanelSection";
import { useAnimatedPresence } from "./motion";
import { useSectionDrag } from "./use-section-drag";

type Props = {
  visible: boolean;
  layout: LayoutState;
  layoutSnap: LayoutData;
  onTogglePanel(): void;
  renderSection(id: SectionId): ReactNode;
  /** Programmatic request to reveal/open a section (e.g. clicking the active swatch opens Color). */
  openSectionReq?: { id: SectionId; seq: number } | null;
};

/**
 * Illustrator-inspired two-column right dock:
 * - Main column (default 320px, resizable): Capas on top, Propiedades below by default.
 * - Secondary column (42px compacted icon rail or default 264px expanded, resizable): Alinear & Variables by default.
 *   In compact mode, clicking a rail icon opens a clean tethered flyout panel; clicking « expands the
 *   entire column inline, and » compacts it back. Any section can be dragged or transferred between columns.
 */
export function SideDock({ visible, layout, layoutSnap, onTogglePanel, renderSection, openSectionReq = null }: Props) {
  const [flyout, setFlyout] = useState<SectionId | null>(null);
  const [windowWidth, setWindowWidth] = useState(() => window.innerWidth);
  const secondaryRef = useRef<HTMLDivElement>(null);
  const { handlers, dragVisual } = useSectionDrag(layout, () => setFlyout(null));

  useEffect(() => {
    if (!openSectionReq) return;
    const { id } = openSectionReq;
    if (layout.getSnapshot().hidden.includes(id)) layout.toggleHidden(id);
    if (layout.columnOf(id) === "secondary" && !layout.getSnapshot().secondaryExpanded) {
      setFlyout(id);
    } else {
      layout.setCollapsed(id, false);
    }
  }, [openSectionReq, layout]);

  useEffect(() => {
    const onResize = () => setWindowWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const mainVisible = layoutSnap.main.filter((id) => !layoutSnap.hidden.includes(id));
  const secondaryVisible = layoutSnap.secondary.filter((id) => !layoutSnap.hidden.includes(id));

  // Clear flyout when the secondary column expands or the active section leaves the secondary rail.
  const activeFlyout =
    !layoutSnap.secondaryExpanded && flyout !== null && secondaryVisible.includes(flyout) ? flyout : null;
  const flyoutPresence = useAnimatedPresence<SectionId, HTMLElement>(activeFlyout);

  useEffect(() => {
    if (activeFlyout === null) return;
    const onPointerDown = (e: PointerEvent) => {
      if (secondaryRef.current?.contains(e.target as Node)) return;
      // Don't dismiss flyout if user clicks inside a top-layer modal dialog, portaled effect menu, or toolbar paint controls.
      if ((e.target as HTMLElement | null)?.closest?.("dialog, .context-menu, .toolbar-paint, .fx-add-menu")) return;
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
  const mainWidth = clampColumnWidth(
    "main",
    layoutSnap.mainWidth,
    windowWidth,
    showSecondary ? (layoutSnap.secondaryExpanded ? MIN_SECONDARY_PANEL_WIDTH : SECONDARY_COMPACT_WIDTH) : 0,
  );
  const secondaryWidth = layoutSnap.secondaryExpanded
    ? clampColumnWidth("secondary", layoutSnap.secondaryWidth, windowWidth, mainWidth)
    : SECONDARY_COMPACT_WIDTH;
  const flyoutWidth = clampColumnWidth(
    "secondary",
    layoutSnap.secondaryWidth,
    windowWidth,
    mainWidth + SECONDARY_COMPACT_WIDTH,
  );
  const mainOtherWidth = showSecondary ? secondaryWidth : 0;

  const renderColumnSections = (ids: readonly SectionId[], column: PanelColumn) => {
    const openIds = ids.filter((id) => !layoutSnap.collapsed.includes(id));
    const lastOpenId = openIds.at(-1) ?? null;

    return ids.map((id) => {
      const collapsed = layoutSnap.collapsed.includes(id);
      const dropEdge = dragVisual?.indicator?.sectionId === id ? dragVisual.indicator.edge : null;
      const openIdx = collapsed ? -1 : openIds.indexOf(id);
      const isLastOpen = !collapsed && id === lastOpenId;
      const nextOpenId = openIdx >= 0 && openIdx < openIds.length - 1 ? openIds[openIdx + 1]! : null;
      const customHeight = !collapsed && !isLastOpen ? layoutSnap.sectionHeights[id] : undefined;
      const style: CSSProperties | undefined =
        customHeight !== undefined ? { flex: `0 1 ${customHeight}px` } : undefined;

      return (
        <Fragment key={id}>
          <PanelSection
            id={id}
            column={column}
            layout={layout}
            collapsed={collapsed}
            bounded={id === "capas" && openIds.length > 1}
            isLastOpen={isLastOpen}
            hasCustomHeight={customHeight !== undefined}
            dragging={dragVisual?.draggingId === id}
            dropEdge={dropEdge}
            style={style}
          >
            {renderSection(id)}
          </PanelSection>
          {nextOpenId !== null && (
            <SectionResizer
              topId={id}
              bottomId={nextOpenId}
              bottomIsLast={nextOpenId === lastOpenId}
              layout={layout}
              currentHeight={customHeight}
            />
          )}
        </Fragment>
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
          {layoutSnap.secondaryExpanded ? (
            <ColumnResizer
              column="secondary"
              layout={layout}
              width={secondaryWidth}
              windowWidth={windowWidth}
              otherWidth={mainWidth}
            />
          ) : (
            activeFlyout === null && (
              <ColumnResizer
                column="main"
                layout={layout}
                width={mainWidth}
                windowWidth={windowWidth}
                otherWidth={SECONDARY_COMPACT_WIDTH}
                decorative
              />
            )
          )}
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

          {flyoutPresence.present !== null && (
            <section
              ref={flyoutPresence.ref}
              className="dock-flyout"
              data-section={flyoutPresence.present}
              aria-label={SECTION_LABELS[flyoutPresence.present]}
              data-closing={flyoutPresence.closing ? "" : undefined}
              aria-hidden={flyoutPresence.closing || undefined}
              inert={flyoutPresence.closing || undefined}
              style={{ width: flyoutPresence.present === "efectos" ? Math.max(flyoutWidth, 292) : flyoutWidth }}
            >
              <div className="dock-flyout-head">
                <span className="section-icon" aria-hidden="true">
                  <SectionIcon id={flyoutPresence.present} size={13} />
                </span>
                <span className="dock-flyout-title">{SECTION_LABELS[flyoutPresence.present]}</span>
                <button
                  type="button"
                  className="dock-flyout-action"
                  aria-label={`Mover ${SECTION_LABELS[flyoutPresence.present]} al panel principal`}
                  title="Mover al panel principal"
                  onClick={() => {
                    const id = flyoutPresence.present;
                    if (!id) return;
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
              <div className="dock-flyout-body">{renderSection(flyoutPresence.present)}</div>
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
        style={{ width: mainWidth }}
      >
        <ColumnResizer
          column="main"
          layout={layout}
          width={mainWidth}
          windowWidth={windowWidth}
          otherWidth={mainOtherWidth}
        />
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

const KEY_RESIZE_STEP = 20;
const KEY_RESIZE_BIG_STEP = 60;
const COL_KEY_RESIZE_STEP = 16;
const COL_KEY_RESIZE_BIG_STEP = 48;

/**
 * Interactive vertical splitter on a dock column's left edge:
 * drag left/right to widen or narrow the column (persisted in `LayoutState`),
 * arrow keys step the width, double-click (or Home) restores the default width, Escape cancels.
 */
function ColumnResizer({
  column,
  layout,
  width,
  windowWidth,
  otherWidth,
  decorative = false,
}: {
  column: PanelColumn;
  layout: LayoutState;
  width: number;
  windowWidth: number;
  otherWidth: number;
  decorative?: boolean;
}) {
  const [dragging, setDragging] = useState(false);
  const cleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => () => cleanupRef.current?.(), []);

  const min = column === "main" ? MIN_MAIN_PANEL_WIDTH : MIN_SECONDARY_PANEL_WIDTH;
  const max = column === "main" ? MAX_MAIN_PANEL_WIDTH : MAX_SECONDARY_PANEL_WIDTH;
  const label = column === "main" ? "Ancho del panel principal" : "Ancho de la columna secundaria";

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();

    const snap = layout.getSnapshot();
    const initialSaved = column === "main" ? snap.mainWidth : snap.secondaryWidth;
    const startWidth = width;
    const startX = e.clientX;
    const pointerId = e.pointerId ?? 0;

    setDragging(true);
    document.documentElement.classList.add("resizing-panel");

    const finish = (cancel: boolean) => {
      cleanupRef.current = null;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onKeyDown, true);
      setDragging(false);
      document.documentElement.classList.remove("resizing-panel");
      if (cancel) {
        layout.setColumnWidth(column, initialSaved);
      }
    };

    const onMove = (ev: PointerEvent) => {
      if ((ev.pointerId ?? 0) !== pointerId) return;
      const next = startWidth + (startX - ev.clientX);
      layout.setColumnWidth(column, next, window.innerWidth, otherWidth);
    };

    const onUp = (ev: PointerEvent) => {
      if ((ev.pointerId ?? 0) !== pointerId) return;
      finish(false);
    };

    const onCancel = (ev: PointerEvent) => {
      if ((ev.pointerId ?? 0) !== pointerId) return;
      finish(true);
    };

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        finish(true);
      }
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("keydown", onKeyDown, true);
    cleanupRef.current = () => finish(false);
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Home") {
      e.preventDefault();
      layout.resetColumnWidth(column);
      return;
    }
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const step = (e.shiftKey ? COL_KEY_RESIZE_BIG_STEP : COL_KEY_RESIZE_STEP) * (e.key === "ArrowLeft" ? 1 : -1);
    layout.setColumnWidth(column, width + step, windowWidth, otherWidth);
  };

  const className = dragging ? "column-resizer is-dragging" : "column-resizer";

  if (decorative) {
    return (
      <div
        aria-hidden="true"
        data-outer-resizer={column}
        title="Arrastrá para cambiar el ancho (doble clic para restablecer)"
        className={className}
        onPointerDown={onPointerDown}
        onDoubleClick={() => layout.resetColumnWidth(column)}
      />
    );
  }

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={width}
      tabIndex={0}
      title="Arrastrá para cambiar el ancho (doble clic para restablecer)"
      className={className}
      onPointerDown={onPointerDown}
      onDoubleClick={() => layout.resetColumnWidth(column)}
      onKeyDown={onKeyDown}
    />
  );
}

/**
 * Interactive horizontal splitter between two open sidebar sections:
 * drag up/down to give more height to Capas or Propiedades (persisted in `LayoutState`),
 * double-click (or press Home) to restore automatic sizing, Escape cancels an active drag.
 */
function SectionResizer({
  topId,
  bottomId,
  bottomIsLast,
  layout,
  currentHeight,
}: {
  topId: SectionId;
  bottomId: SectionId;
  bottomIsLast: boolean;
  layout: LayoutState;
  currentHeight: number | undefined;
}) {
  const [dragging, setDragging] = useState(false);
  const cleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => () => cleanupRef.current?.(), []);

  const label = `Redimensionar ${SECTION_LABELS[topId]} y ${SECTION_LABELS[bottomId]}`;

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();

    const col = e.currentTarget.closest<HTMLElement>("[data-dock-column]");
    const topEl = col?.querySelector<HTMLElement>(`[data-section="${topId}"]`);
    const bottomEl = col?.querySelector<HTMLElement>(`[data-section="${bottomId}"]`);
    const measuredTop = topEl?.getBoundingClientRect().height ?? 0;
    const measuredBottom = bottomEl?.getBoundingClientRect().height ?? 0;

    const snap = layout.getSnapshot();
    const initialTopSaved = snap.sectionHeights[topId] ?? null;
    const initialBottomSaved = snap.sectionHeights[bottomId] ?? null;
    const startTop = measuredTop > 0 ? measuredTop : (initialTopSaved ?? 240);
    const hasPairBudget = measuredTop > 0 && measuredBottom > 0;
    const totalPair = hasPairBudget ? measuredTop + measuredBottom : MAX_SECTION_HEIGHT;
    const maxTop = hasPairBudget ? Math.max(MIN_SECTION_HEIGHT, totalPair - MIN_SECTION_HEIGHT) : MAX_SECTION_HEIGHT;
    const adjustBottom = !bottomIsLast && initialBottomSaved !== null && hasPairBudget;

    const pointerId = e.pointerId ?? 0;
    const startY = e.clientY;
    setDragging(true);
    document.documentElement.classList.add("resizing-sections");

    const finish = (cancel: boolean) => {
      cleanupRef.current = null;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onKeyDown, true);
      setDragging(false);
      document.documentElement.classList.remove("resizing-sections");
      if (cancel) {
        layout.setSectionHeights({
          [topId]: initialTopSaved,
          ...(adjustBottom ? { [bottomId]: initialBottomSaved } : {}),
        });
      }
    };

    const onMove = (ev: PointerEvent) => {
      if ((ev.pointerId ?? 0) !== pointerId) return;
      const dy = ev.clientY - startY;
      const nextTop = Math.min(maxTop, Math.max(MIN_SECTION_HEIGHT, Math.round(startTop + dy)));
      if (adjustBottom) {
        const nextBottom = Math.max(MIN_SECTION_HEIGHT, Math.round(totalPair - nextTop));
        layout.setSectionHeights({ [topId]: nextTop, [bottomId]: nextBottom });
      } else {
        layout.setSectionHeight(topId, nextTop);
      }
    };

    const onUp = (ev: PointerEvent) => {
      if ((ev.pointerId ?? 0) !== pointerId) return;
      finish(false);
    };

    const onCancel = (ev: PointerEvent) => {
      if ((ev.pointerId ?? 0) !== pointerId) return;
      finish(true);
    };

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        finish(true);
      }
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("keydown", onKeyDown, true);
    cleanupRef.current = () => finish(false);
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Home") {
      e.preventDefault();
      layout.setSectionHeight(topId, null);
      return;
    }
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    e.preventDefault();
    const col = e.currentTarget.closest<HTMLElement>("[data-dock-column]");
    const topEl = col?.querySelector<HTMLElement>(`[data-section="${topId}"]`);
    const bottomEl = col?.querySelector<HTMLElement>(`[data-section="${bottomId}"]`);
    const measuredTop = topEl?.getBoundingClientRect().height ?? 0;
    const measuredBottom = bottomEl?.getBoundingClientRect().height ?? 0;
    const base = measuredTop > 0 ? measuredTop : (currentHeight ?? 240);
    const maxTop =
      measuredTop > 0 && measuredBottom > 0
        ? Math.max(MIN_SECTION_HEIGHT, measuredTop + measuredBottom - MIN_SECTION_HEIGHT)
        : MAX_SECTION_HEIGHT;
    const step = (e.shiftKey ? KEY_RESIZE_BIG_STEP : KEY_RESIZE_STEP) * (e.key === "ArrowDown" ? 1 : -1);
    const next = Math.min(maxTop, Math.max(MIN_SECTION_HEIGHT, Math.round(base + step)));
    layout.setSectionHeight(topId, next);
  };

  return (
    <div
      role="separator"
      aria-orientation="horizontal"
      aria-label={label}
      aria-valuemin={MIN_SECTION_HEIGHT}
      aria-valuemax={MAX_SECTION_HEIGHT}
      aria-valuenow={currentHeight}
      tabIndex={0}
      title="Arrastrá para cambiar el alto (doble clic para restablecer)"
      className={dragging ? "section-resizer is-dragging" : "section-resizer"}
      onPointerDown={onPointerDown}
      onDoubleClick={() => layout.setSectionHeight(topId, null)}
      onKeyDown={onKeyDown}
    />
  );
}
