import { useEffect, useRef, useState } from "react";
import {
  MENUS,
  shortcutLabel,
  type ActionContext,
  type ActionMenu,
  type ActionRegistry,
  type EditorState,
} from "../actions/registry";

/** `aiEdit`: the label of the last edit Claude made, shown in the pill (none: no pill). */
type Props = { registry: ActionRegistry; state: EditorState; ctx: ActionContext; aiEdit?: string | null };

const LOGO = (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#4c8dff" strokeWidth="2.2" aria-hidden="true">
    <path d="M4 5l8 14 8-14" />
  </svg>
);

/** Top bar: logo, menus (listing the registry's actions), undo/redo, document title, AI notice, zoom. */
export function MenuBar({ registry, state, ctx, aiEdit }: Props) {
  const [open, setOpen] = useState<ActionMenu | null>(null);
  const navRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (open === null) return;
    const onDown = (e: PointerEvent) => {
      if (!navRef.current?.contains(e.target as Node)) setOpen(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(null);
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <header className="menubar">
      <div className="brand">
        {LOGO}
        Vector
      </div>
      <div className="vsep" />
      <nav aria-label="Menú principal" className="menus" ref={navRef}>
        {MENUS.map((m) => (
          <div className="menu-anchor" key={m.id}>
            <button
              type="button"
              className="mb"
              aria-haspopup="menu"
              aria-expanded={open === m.id}
              onClick={() => setOpen(open === m.id ? null : m.id)}
            >
              {m.label}
            </button>
            {open === m.id && (
              <div className="menu" role="menu" aria-label={m.label}>
                {registry.list(m.id).map((a) => {
                  const enabled = !a.plan3b && a.enabled(state);
                  return (
                    <button
                      type="button"
                      key={a.id}
                      role="menuitem"
                      className="mi"
                      disabled={!enabled}
                      onClick={() => {
                        setOpen(null);
                        void a.run(ctx);
                      }}
                    >
                      <span>{a.checked?.(state) ? "✓" : ""}</span>
                      <span>
                        {a.label}
                        {a.plan3b && <span className="tag">3b</span>}
                      </span>
                      <kbd>{shortcutLabel(a.shortcut)}</kbd>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        ))}
      </nav>
      <div className="vsep" />
      <button type="button" className="btn" aria-label="Deshacer">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <path d="M9 14L4 9l5-5" />
          <path d="M4 9h11a5 5 0 010 10h-3" />
        </svg>
      </button>
      <button type="button" className="btn" aria-label="Rehacer">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <path d="M15 14l5-5-5-5" />
          <path d="M20 9H9a5 5 0 000 10h3" />
        </svg>
      </button>
      <div className="doc-title">
        <span className="doc-name">caja-tete-07.vct</span>
        <span className="doc-unsaved">
          <span className="dot" style={{ background: "var(--unsaved)" }} />
          sin guardar
        </span>
        <span className="doc-dir">~/Funko/cajas/</span>
      </div>
      {aiEdit != null && (
        <div className="ai-pill">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <path d="M12 3l2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5z" />
          </svg>
          Claude editó «{aiEdit}» · Ctrl+Z deshace
        </div>
      )}
      <ZoomControl registry={registry} state={state} ctx={ctx} />
    </header>
  );
}

/** The design's "− 100% +": Alejar, the zoom, Acercar. */
function ZoomControl({ registry, state, ctx }: Omit<Props, "aiEdit">) {
  const button = (id: string, text: string) => {
    const a = registry.get(id);
    return (
      <button
        type="button"
        className="zoom-step"
        aria-label={a?.label}
        disabled={a === undefined || !a.enabled(state)}
        onClick={() => void a?.run(ctx)}
      >
        {text}
      </button>
    );
  };
  return (
    <div className="btn zoom-ctl">
      {button("view.zoomOut", "−")}
      <span>{state.doc.document === null ? "—" : `${Math.round(state.view.zoom * 100)}%`}</span>
      {button("view.zoomIn", "+")}
    </div>
  );
}
