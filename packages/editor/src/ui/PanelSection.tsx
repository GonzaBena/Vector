import type { CSSProperties, ReactNode } from "react";
import { SECTION_LABELS, type LayoutState, type PanelColumn, type SectionId } from "../view/layout-state";

/** Crisp 14×14 studio icon for each sidebar panel section. */
export function SectionIcon({ id, size = 14 }: { id: SectionId; size?: number }) {
  switch (id) {
    case "capas":
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M8 2.2 14 5.5 8 8.8 2 5.5 8 2.2Z" />
          <path d="M2 8.5 8 11.8 14 8.5" />
          <path d="M2 11.3 8 14.3 14 11.3" />
        </svg>
      );
    case "propiedades":
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden="true">
          <path d="M2.5 4.2h11M2.5 8h11M2.5 11.8h11" />
          <circle cx="5.5" cy="4.2" r="1.5" fill="var(--panel-bg)" />
          <circle cx="10.5" cy="8" r="1.5" fill="var(--panel-bg)" />
          <circle cx="6.5" cy="11.8" r="1.5" fill="var(--panel-bg)" />
        </svg>
      );
    case "transparencia":
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" aria-hidden="true">
          <circle cx="6.3" cy="8" r="4.1" />
          <circle cx="9.7" cy="8" r="4.1" fill="currentColor" fillOpacity="0.24" />
        </svg>
      );
    case "efectos":
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M8 2.2 9.4 6l3.8 1.4-3.8 1.4L8 12.6 6.6 8.8 2.8 7.4 6.6 6 8 2.2Z" />
          <path d="M12.5 11.3v2.4M11.3 12.5h2.4" />
        </svg>
      );
    case "color":
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="8" cy="8" r="5.8" />
          <circle cx="8" cy="5" r="1.1" fill="currentColor" stroke="none" />
          <circle cx="10.6" cy="9.5" r="1.1" fill="currentColor" stroke="none" />
          <circle cx="5.4" cy="9.5" r="1.1" fill="currentColor" stroke="none" />
        </svg>
      );
    case "paletas":
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="2.2" y="2.2" width="4.6" height="4.6" rx="0.9" fill="currentColor" fillOpacity="0.3" />
          <rect x="9.2" y="2.2" width="4.6" height="4.6" rx="0.9" />
          <rect x="2.2" y="9.2" width="4.6" height="4.6" rx="0.9" />
          <rect x="9.2" y="9.2" width="4.6" height="4.6" rx="0.9" fill="currentColor" fillOpacity="0.55" />
        </svg>
      );
    case "alinear":
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M2.5 2v12" />
          <rect x="4.8" y="3.5" width="8.2" height="3.2" rx="0.8" />
          <rect x="4.8" y="9.3" width="5.2" height="3.2" rx="0.8" />
        </svg>
      );
    case "volumen":
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M8 2 13.2 5v6L8 14 2.8 11V5L8 2Z" />
          <path d="M2.8 5 8 8l5.2-3M8 8v6" />
        </svg>
      );
    case "variables":
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M5.5 2.5C4.2 2.5 3.8 3.2 3.8 4.2v2c0 .8-.5 1.4-1.3 1.8.8.4 1.3 1 1.3 1.8v2c0 1 .4 1.7 1.7 1.7" />
          <path d="M10.5 2.5c1.3 0 1.7.7 1.7 1.7v2c0 .8.5 1.4 1.3 1.8-.8.4-1.3 1-1.3 1.8v2c0 1-.4 1.7-1.7 1.7" />
          <circle cx="8" cy="8" r="1.2" fill="currentColor" stroke="none" />
        </svg>
      );
    case "historial":
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M2.5 8a5.5 5.5 0 1 0 1.4-3.7" />
          <path d="M2.5 2.8v2.7h2.7" />
          <path d="M8 5v3.2l2.2 1.3" />
        </svg>
      );
  }
}

/**
 * An Illustrator-style collapsible panel section inside a dock column:
 * header with drag grip, chevron, section icon, title, and a one-click column transfer button.
 */
export function PanelSection({
  id,
  column,
  layout,
  collapsed,
  bounded = false,
  dragging = false,
  dropEdge = null,
  isLastOpen = false,
  hasCustomHeight = false,
  style,
  children,
}: {
  id: SectionId;
  column: PanelColumn;
  layout: LayoutState;
  collapsed: boolean;
  /** True when Capas shares a column with other open sections so its list scrolls cleanly without pushing them off-screen. */
  bounded?: boolean;
  dragging?: boolean;
  dropEdge?: "before" | "after" | null;
  /** True when this is the last open section in its column (absorbs remaining vertical space). */
  isLastOpen?: boolean;
  /** True when the user dragged a custom vertical height for this section. */
  hasCustomHeight?: boolean;
  style?: CSSProperties;
  children: ReactNode;
}) {
  const label = SECTION_LABELS[id];
  const moveLabel = column === "main" ? `Mover ${label} a columna secundaria` : `Mover ${label} al panel principal`;
  const moveTitle = column === "main" ? "Mover a la columna secundaria (Alt+←)" : "Mover al panel principal (Alt+→)";
  const cls = [
    "panel-section",
    bounded && "is-bounded",
    isLastOpen && "is-last-open",
    hasCustomHeight && "has-custom-height",
    dragging && "is-dragging",
    dropEdge !== null && `drop-${dropEdge}`,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <section
      className={cls}
      aria-label={label}
      data-section={id}
      data-column={column}
      data-collapsed={collapsed ? "true" : "false"}
      style={style}
    >
      <div className="section-head-row">
        <button
          type="button"
          className="section-head"
          aria-expanded={!collapsed}
          onClick={() => layout.toggleCollapsed(id)}
        >
          <span className="chev" aria-hidden="true">
            <svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M4.5 2.5L8 6L4.5 9.5" />
            </svg>
          </span>
          <span className="section-icon" aria-hidden="true">
            <SectionIcon id={id} size={13} />
          </span>
          <span className="section-title">{label}</span>
        </button>
        <button
          type="button"
          className="section-dock-btn"
          aria-label={moveLabel}
          title={moveTitle}
          onClick={() => layout.moveToOtherColumn(id)}
        >
          {column === "main" ? (
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="2" y="2.5" width="4.5" height="11" rx="1" />
              <path d="M13.5 8H8.5M10.5 5.8 8.3 8l2.2 2.2" />
            </svg>
          ) : (
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="9.5" y="2.5" width="4.5" height="11" rx="1" />
              <path d="M2.5 8h5M5.5 5.8 7.7 8 5.5 10.2" />
            </svg>
          )}
        </button>
      </div>
      <div
        className="section-collapse"
        data-open={!collapsed ? "true" : "false"}
        aria-hidden={collapsed || undefined}
        inert={collapsed || undefined}
      >
        <div className="section-body">{children}</div>
      </div>
    </section>
  );
}
