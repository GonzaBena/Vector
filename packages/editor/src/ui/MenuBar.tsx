import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import type { OpenDocumentInfo } from "../net/api";
import { baseName, docDisplayName, isTemplatePath, tildePath } from "../actions/file";
import { MENU_SEPARATORS } from "../actions/placeholders";
import {
  formatShortcut,
  inTerminal,
  MENUS,
  shortcutLabel,
  type Action,
  type ActionContext,
  type ActionMenu,
  type ActionRegistry,
  type EditorState,
} from "../actions/registry";
import logoUrl from "../logo.png";
import { modalOpen } from "./dialogs/Dialog";
import { useAnimatedPresence } from "./motion";
import type { LastAiEdit } from "./Toasts";

/**
 * `aiEdit`: the label (and optional client name) of the last edit an AI made over MCP.
 * `home`: the server's home folder, for the `~` in the document's folder.
 */
type Props = {
  registry: ActionRegistry;
  state: EditorState;
  ctx: ActionContext;
  aiEdit?: LastAiEdit | null;
  aiTurnCount?: number;
  onUndoAiTurn?: () => void;
  home?: string | null;
  mcpDocs?: readonly OpenDocumentInfo[];
  onOpenMcpDoc?: (path: string) => void;
  onMcpClick?: () => void;
  agentOpen?: boolean;
  onToggleAgent?: () => void;
  /** When true (macOS desktop), menus live in the OS menu bar and this bar serves as the integrated titlebar. */
  nativeMenu?: boolean;
};

const LOGO = <img className="brand-logo" src={logoUrl} width={22} height={22} alt="" />;

/** The enabled items of `menu` itself (not of its submenu). */
const itemsOf = (menu: HTMLElement): HTMLElement[] =>
  Array.from(menu.querySelectorAll<HTMLElement>("[role=menuitem]:not(:disabled)")).filter(
    (el) => el.closest("[role=menu]") === menu,
  );

/** The menu's label with its Alt letter underlined. */
function MenuLabel({ label, letter }: { label: string; letter: string }) {
  const i = label.toUpperCase().indexOf(letter);
  if (i < 0) return <>{label}</>;
  return (
    <>
      {label.slice(0, i)}
      <u>{label[i]}</u>
      {label.slice(i + 1)}
    </>
  );
}

/** Top bar: logo, menus (listing the registry's actions), undo/redo, document title, AI/MCP notice, agent toggle, zoom. */
export function MenuBar({
  registry,
  state,
  ctx,
  aiEdit,
  aiTurnCount = 0,
  onUndoAiTurn,
  home = null,
  mcpDocs = [],
  onOpenMcpDoc,
  onMcpClick,
  agentOpen = false,
  onToggleAgent,
  nativeMenu = false,
}: Props) {
  const [open, setOpen] = useState<ActionMenu | null>(null);
  const menuPresence = useAnimatedPresence<ActionMenu, HTMLDivElement>(open);
  /** The action whose submenu is open. */
  const [sub, setSub] = useState<string | null>(null);
  const subPresence = useAnimatedPresence<string, HTMLDivElement>(open !== null ? sub : null);
  /** What to focus once the open menu is drawn: its first item, or a submenu's. */
  const focusNext = useRef<"menu" | "sub" | null>(null);
  const navRef = useRef<HTMLElement>(null);

  const openMenu = (id: ActionMenu | null, focus: boolean) => {
    setOpen(id);
    setSub(null);
    focusNext.current = focus && id !== null ? "menu" : null;
  };

  const close = (refocus: boolean) => {
    const was = open;
    openMenu(null, false);
    if (refocus && was !== null) navRef.current?.querySelector<HTMLElement>(`[data-menu="${was}"]`)?.focus();
  };

  useLayoutEffect(() => {
    const what = focusNext.current;
    focusNext.current = null;
    if (what === null) return;
    const scope = navRef.current?.querySelector<HTMLElement>(what === "sub" ? ".submenu" : ".menu");
    if (scope) (itemsOf(scope)[0] ?? scope).focus();
  }, [open, sub]);

  // Click outside closes.
  useEffect(() => {
    if (open === null) return;
    const onDown = (e: PointerEvent) => {
      if (!navRef.current?.contains(e.target as Node)) openMenu(null, false);
    };
    // Esc with the focus outside the menu (it was opened with the mouse).
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      openMenu(null, false);
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  // Alt + the underlined letter opens a menu (not while a dialog is up, typing in the embedded terminal, or using macOS native menus).
  useEffect(() => {
    if (nativeMenu) return;
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || modalOpen()) return;
      if (inTerminal(e.target) || inTerminal(document.activeElement)) return;
      const letter = /^Key[A-Z]$/.test(e.code) ? e.code.slice(3) : e.key.toUpperCase();
      const m = MENUS.find((x) => x.key === letter);
      if (m === undefined) return;
      e.preventDefault();
      openMenu(m.id, true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [nativeMenu]);

  const runAction = (a: Action) => {
    close(false);
    void a.run(ctx);
  };

  const step = (delta: number) => {
    const i = MENUS.findIndex((m) => m.id === open);
    openMenu(MENUS[(i + delta + MENUS.length) % MENUS.length]!.id, true);
  };

  const onMenuKey = (e: ReactKeyboardEvent<HTMLElement>) => {
    const inSub = (e.target as HTMLElement).closest(".submenu") !== null;
    const scope = (e.target as HTMLElement).closest<HTMLElement>(inSub ? ".submenu" : ".menu");
    if (scope === null) return;
    const items = itemsOf(scope);
    const i = items.indexOf(document.activeElement as HTMLElement);
    const focus = (k: number) => items[(k + items.length) % items.length]?.focus();
    const hasSub = (e.target as HTMLElement).dataset.submenu;
    switch (e.key) {
      case "ArrowDown":
        focus(i + 1);
        break;
      case "ArrowUp":
        focus(i < 0 ? -1 : i - 1);
        break;
      case "Home":
        focus(0);
        break;
      case "End":
        focus(-1);
        break;
      case "ArrowRight":
        if (hasSub !== undefined && !inSub) {
          setSub(hasSub);
          focusNext.current = "sub";
        } else step(1);
        break;
      case "ArrowLeft":
        if (inSub) {
          setSub(null);
          navRef.current?.querySelector<HTMLElement>(`[data-submenu="${sub}"]`)?.focus();
        } else step(-1);
        break;
      case "Enter":
      case " ":
        if (i >= 0) items[i]!.click();
        break;
      case "Escape":
        if (inSub) {
          setSub(null);
          navRef.current?.querySelector<HTMLElement>(`[data-submenu="${sub}"]`)?.focus();
        } else close(true);
        break;
      case "Tab":
        close(false);
        return;
      default:
        return;
    }
    e.preventDefault();
    e.stopPropagation();
  };

  const doc = state.doc;
  const hasDoc = doc.document !== null;
  const name = doc.path === null ? null : doc.persisted ? baseName(doc.path) : docDisplayName(doc.path, doc.document?.name);
  const unsaved = doc.dirty || !doc.persisted;
  const docTooltip =
    doc.path === null
      ? undefined
      : doc.persisted
        ? tildePath(doc.path, home)
        : `${name ?? "Sin título"} (en memoria · sin guardar en disco)`;
  const agentShortcut = formatShortcut("Ctrl+J");

  return (
    <header className="menubar">
      <div className="brand">
        {LOGO}
        {(!nativeMenu || !hasDoc) && <span className="brand-name">Vector</span>}
      </div>
      {!nativeMenu && (
        <>
          <div className="vsep" />
          <nav aria-label="Menú principal" className="menus" ref={navRef}>
        {MENUS.map((m) => (
          <div className="menu-anchor" key={m.id}>
            <button
              type="button"
              className="mb"
              data-menu={m.id}
              aria-haspopup="menu"
              aria-expanded={open === m.id}
              aria-keyshortcuts={`Alt+${m.key}`}
              onClick={() => (open === m.id ? openMenu(null, false) : openMenu(m.id, false))}
              onPointerEnter={() => open !== null && open !== m.id && openMenu(m.id, false)}
              onKeyDown={(e) => {
                if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && open === m.id) {
                  e.preventDefault();
                  step(e.key === "ArrowRight" ? 1 : -1);
                } else if (e.key === "ArrowDown" && open === m.id) {
                  e.preventDefault();
                  const menu = e.currentTarget.parentElement?.querySelector<HTMLElement>(".menu");
                  if (menu) (itemsOf(menu)[0] ?? menu).focus();
                } else if (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  openMenu(m.id, true);
                }
              }}
            >
              <MenuLabel label={m.label} letter={m.key} />
            </button>
            {menuPresence.present === m.id && (
              <div
                ref={menuPresence.ref}
                className="menu"
                role={menuPresence.closing ? undefined : "menu"}
                aria-label={m.label}
                tabIndex={-1}
                data-closing={menuPresence.closing ? "" : undefined}
                aria-hidden={menuPresence.closing || undefined}
                inert={menuPresence.closing || undefined}
                onKeyDown={onMenuKey}
              >
                {registry.list(m.id).flatMap((a, idx) => {
                  const enabled = !a.later && a.enabled(state);
                  const items = a.submenu && enabled ? a.submenu(state) : null;
                  const hint = a.hint?.(state) ?? "";
                  const out = [];
                  if (idx > 0 && MENU_SEPARATORS.has(a.id)) out.push(<div key={`${a.id}-sep`} className="sep" role="separator" />);
                  const item = (
                    <button
                      type="button"
                      key={a.id}
                      role="menuitem"
                      className="mi"
                      disabled={!enabled}
                      title={a.title?.(state)}
                      aria-haspopup={a.submenu ? "menu" : undefined}
                      aria-expanded={a.submenu ? sub === a.id : undefined}
                      data-submenu={a.submenu ? a.id : undefined}
                      onPointerEnter={() => setSub(a.submenu ? a.id : null)}
                      onClick={() => (a.submenu ? setSub(sub === a.id ? null : a.id) : runAction(a))}
                    >
                      <span>{a.checked?.(state) ? "✓" : ""}</span>
                      <span>
                        {a.label}
                        {a.later && <span className="tag">3c</span>}
                      </span>
                      <kbd>{a.submenu ? `${hint}${hint ? " " : ""}▸` : shortcutLabel(a.shortcut)}</kbd>
                    </button>
                  );
                  if (!a.submenu) {
                    out.push(item);
                    return out;
                  }
                  out.push(
                    <div key={a.id} className="mi-wrap">
                      {item}
                      {items !== null && subPresence.present === a.id && (
                        <div
                          ref={subPresence.ref}
                          className="menu submenu"
                          role={subPresence.closing ? undefined : "menu"}
                          aria-label={a.label}
                          tabIndex={-1}
                          data-closing={subPresence.closing ? "" : undefined}
                          aria-hidden={subPresence.closing || undefined}
                          inert={subPresence.closing || undefined}
                        >
                        {items.map((it) => (
                          <button
                            type="button"
                            key={it.id}
                            role="menuitem"
                            className="mi"
                            disabled={it.disabled}
                            onClick={() => {
                              close(false);
                              it.run(ctx);
                            }}
                          >
                            <span>{it.checked ? "✓" : ""}</span>
                            <span>{it.label}</span>
                            <kbd />
                          </button>
                        ))}
                      </div>
                      )}
                    </div>,
                  );
                  return out;
                })}
              </div>
            )}
          </div>
        ))}
      </nav>
        </>
      )}
      {hasDoc && (
        <>
          <div className="vsep" />
          <div className="menubar-history">
            <button
              type="button"
              className="btn menubar-icon-btn"
              aria-label="Deshacer"
              title={`Deshacer (${formatShortcut("Ctrl+Z")})`}
              {...actionButton(registry, "edit.undo", state, ctx)}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <path d="M9 14L4 9l5-5" />
                <path d="M4 9h11a5 5 0 010 10h-3" />
              </svg>
            </button>
            <button
              type="button"
              className="btn menubar-icon-btn"
              aria-label="Rehacer"
              title={`Rehacer (${formatShortcut("Ctrl+Shift+Z")})`}
              {...actionButton(registry, "edit.redo", state, ctx)}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <path d="M15 14l5-5-5-5" />
                <path d="M20 9H9a5 5 0 000 10h3" />
              </svg>
            </button>
          </div>
        </>
      )}
      <div className="doc-title" title={docTooltip}>
        {name !== null && (
          <>
            <span className="doc-name">{name}</span>
            {doc.persisted && isTemplatePath(doc.path!) && <span className="tag">plantilla</span>}
            {unsaved && (
              <span className="doc-unsaved">
                <span className="dot" style={{ background: "var(--unsaved)" }} />
                sin guardar
              </span>
            )}
          </>
        )}
      </div>
      <div className="menubar-right">
        {aiEdit != null && (
          <div className="ai-pill" title={`${aiEdit.clientName ?? "IA (MCP)"} editó «${aiEdit.label}» · ${formatShortcut("Ctrl+Z")} deshace`}>
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <path d="M12 3l2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5z" />
            </svg>
            <span>
              {aiEdit.clientName ?? "IA (MCP)"} editó «{aiEdit.label}» · {formatShortcut("Ctrl+Z")} deshace
            </span>
          </div>
        )}
        {aiTurnCount > 1 && onUndoAiTurn && (
          <button
            type="button"
            className="btn ai-turn-undo-pill"
            title={`Deshacer los ${aiTurnCount} cambios del último turno de IA en 1 clic`}
            onClick={onUndoAiTurn}
          >
            {`Deshacer turno (${aiTurnCount})`}
          </button>
        )}
        {mcpDocs.length > 0 && (() => {
          const single = mcpDocs.length === 1 ? mcpDocs[0]! : null;
          const watching = single !== null && single.path === doc.path;
          const actor = single?.mcpClient ?? "MCP";
          const label = single !== null ? `${actor} · ${baseName(single.path)}` : `MCP · ${mcpDocs.length} en uso`;
          const title =
            single !== null
              ? watching
                ? `En uso por ${single.mcpClient ?? "IA"} (MCP) — viendo en vivo`
                : `En uso por ${single.mcpClient ?? "IA"} (MCP): ${single.path} (clic para abrir)`
              : mcpDocs.map((d) => `${baseName(d.path)} (${d.mcpClient ?? "IA"})`).join(" · ");
          return (
            <button
              type="button"
              className={`mcp-pill${watching ? " watching" : ""}`}
              title={title}
              onClick={() => {
                if (single !== null && !watching && onOpenMcpDoc) onOpenMcpDoc(single.path);
                else onMcpClick?.();
              }}
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <path d="M12 3l2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5z" />
              </svg>
              <span>{label}</span>
            </button>
          );
        })()}
        {onToggleAgent && (
          <button
            type="button"
            className={`agent-toggle-pill${agentOpen ? " active" : ""}`}
            aria-pressed={agentOpen}
            aria-keyshortcuts="Control+J Meta+J"
            title={`${agentOpen ? "Ocultar" : "Mostrar"} Agente / Terminal (${agentShortcut})`}
            onClick={onToggleAgent}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <polyline points="4 17 10 11 4 5" />
              <line x1="12" y1="19" x2="20" y2="19" />
            </svg>
            <span>Agente</span>
            <kbd className="pill-kbd" aria-hidden="true">{agentShortcut}</kbd>
          </button>
        )}
        {hasDoc && <ZoomControl registry={registry} state={state} ctx={ctx} />}
      </div>
    </header>
  );
}

/** A toolbar button's `disabled` and `onClick` from the registry's action `id`. */
function actionButton(registry: ActionRegistry, id: string, state: EditorState, ctx: ActionContext) {
  const a = registry.get(id);
  const enabled = a !== undefined && !a.later && a.enabled(state);
  return { disabled: !enabled, onClick: () => enabled && void a.run(ctx) };
}

/** The design's "− 100% +": Alejar, the zoom, Acercar. */
function ZoomControl({ registry, state, ctx }: Pick<Props, "registry" | "state" | "ctx">) {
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
