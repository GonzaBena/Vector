import type { ReactNode } from "react";
import { SECTION_LABELS, type LayoutState, type SectionId } from "../view/layout-state";

/** A side-panel section: a header that folds it and its content below. */
export function PanelSection({
  id,
  layout,
  collapsed,
  children,
}: {
  id: SectionId;
  layout: LayoutState;
  collapsed: boolean;
  children: ReactNode;
}) {
  const label = SECTION_LABELS[id];
  return (
    <section className="panel-section" aria-label={label} data-section={id}>
      <button type="button" className="section-head" aria-expanded={!collapsed} onClick={() => layout.toggleCollapsed(id)}>
        <span className="chev" aria-hidden="true">
          {collapsed ? "▸" : "▾"}
        </span>
        {label}
      </button>
      {!collapsed && <div className="section-body">{children}</div>}
    </section>
  );
}
