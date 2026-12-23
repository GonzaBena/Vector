import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import {
  shortcutLabel,
  type ActionContext,
  type ActionRegistry,
  type EditorState,
} from "../actions/registry";
import { useAnimatedPresence } from "./motion";

export type ContextMenuItem = {
  kind?: "item";
  id: string;
  label: string;
  shortcut?: string;
  checked?: boolean;
  disabled?: boolean;
  danger?: boolean;
  run?(): void;
  submenu?: ContextMenuEntry[];
};

export type ContextMenuEntry = { kind: "separator" } | ContextMenuItem;

export type ContextMenuState = { x: number; y: number; items: ContextMenuEntry[] };

type Props = {
  x: number;
  y: number;
  items: ContextMenuEntry[];
  /** Names the menu (default: "Menú contextual"). */
  label?: string;
  /** Focuses the first item: opened with the keyboard. */
  takeFocus?: boolean;
  onClose(): void;
};

const itemsOf = (menu: HTMLElement): HTMLElement[] =>
  Array.from(menu.querySelectorAll<HTMLElement>("[role=menuitem]:not(:disabled)")).filter(
    (el) => el.closest("[role=menu]") === menu,
  );

/**
 * Floating context menu positioned at `(x, y)` (viewport px), clamped so it never overflows the
 * window edges. Supports submenus, keyboard navigation (arrows/Enter/Esc), and closes on outside
 * pointerdown, wheel, blur, or Escape.
 */
export function ContextMenu({ x, y, items, label = "Menú contextual", takeFocus = false, onClose }: Props) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });
  const [sub, setSub] = useState<string | null>(null);
  const subPresence = useAnimatedPresence<string, HTMLDivElement>(sub);
  const focusSub = useRef(false);

  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    // offsetWidth/Height: layout size, unaffected by the open animation's scale().
    const r = { width: el.offsetWidth, height: el.offsetHeight };
    const pad = 6;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const left = r.width > 0 && x + r.width > vw - pad ? Math.max(pad, vw - r.width - pad) : Math.max(pad, x);
    const top = r.height > 0 && y + r.height > vh - pad ? Math.max(pad, vh - r.height - pad) : Math.max(pad, y);
    setPos({ left, top });
  }, [x, y, items]);

  useLayoutEffect(() => {
    if (takeFocus && rootRef.current) (itemsOf(rootRef.current)[0] ?? rootRef.current).focus();
  }, [takeFocus]);

  useLayoutEffect(() => {
    if (!focusSub.current) return;
    focusSub.current = false;
    const subEl = rootRef.current?.querySelector<HTMLElement>(".submenu");
    if (subEl) (itemsOf(subEl)[0] ?? subEl).focus();
  }, [sub]);

  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      onClose();
    };
    const onWheel = () => onClose();
    const onBlur = () => onClose();
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey);
    window.addEventListener("wheel", onWheel, true);
    window.addEventListener("blur", onBlur);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("wheel", onWheel, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [onClose]);

  const runItem = (it: ContextMenuItem) => {
    if (it.disabled || !it.run) return;
    onClose();
    it.run();
  };

  const onMenuKey = (e: ReactKeyboardEvent<HTMLElement>) => {
    const target = e.target as HTMLElement;
    const inSub = target.closest(".submenu") !== null;
    const scope = target.closest<HTMLElement>(inSub ? ".submenu" : ".context-menu");
    if (!scope) return;
    const list = itemsOf(scope);
    const i = list.indexOf(document.activeElement as HTMLElement);
    const focus = (k: number) => list[(k + list.length) % list.length]?.focus();
    const hasSub = target.dataset.submenu;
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
          focusSub.current = true;
        }
        break;
      case "ArrowLeft":
        if (inSub) {
          setSub(null);
          rootRef.current?.querySelector<HTMLElement>(`[data-submenu="${sub}"]`)?.focus();
        }
        break;
      case "Enter":
      case " ":
        if (i >= 0) list[i]!.click();
        break;
      case "Escape":
        if (inSub) {
          setSub(null);
          rootRef.current?.querySelector<HTMLElement>(`[data-submenu="${sub}"]`)?.focus();
        } else {
          onClose();
        }
        break;
      default:
        return;
    }
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div
      ref={rootRef}
      className="menu context-menu"
      role="menu"
      aria-label={label}
      tabIndex={-1}
      style={{ left: pos.left, top: pos.top }}
      onKeyDown={onMenuKey}
      onContextMenu={(e) => e.preventDefault()}
    >
      {items.map((entry, idx) => {
        if (entry.kind === "separator") {
          return <div key={`sep-${idx}`} className="sep" role="separator" />;
        }
        const hasSub = entry.submenu !== undefined && entry.submenu.length > 0;
        const btn = (
          <button
            type="button"
            key={entry.id}
            role="menuitem"
            className={entry.danger ? "mi dan" : "mi"}
            disabled={entry.disabled}
            aria-haspopup={hasSub ? "menu" : undefined}
            aria-expanded={hasSub ? sub === entry.id : undefined}
            data-submenu={hasSub ? entry.id : undefined}
            onPointerEnter={() => setSub(hasSub ? entry.id : null)}
            onClick={() => (hasSub ? setSub(sub === entry.id ? null : entry.id) : runItem(entry))}
          >
            <span>{entry.checked ? "✓" : ""}</span>
            <span>{entry.label}</span>
            <kbd>{hasSub ? "▸" : shortcutLabel(entry.shortcut)}</kbd>
          </button>
        );
        if (!hasSub) return btn;
        return (
          <div key={entry.id} className="mi-wrap">
            {btn}
            {subPresence.present === entry.id && (
              <div
                ref={subPresence.ref}
                className="menu submenu"
                role={subPresence.closing ? undefined : "menu"}
                aria-label={entry.label}
                tabIndex={-1}
                data-closing={subPresence.closing ? "" : undefined}
                aria-hidden={subPresence.closing || undefined}
                inert={subPresence.closing || undefined}
              >
                {entry.submenu!.map((s, sIdx) =>
                  s.kind === "separator" ? (
                    <div key={`ssep-${sIdx}`} className="sep" role="separator" />
                  ) : (
                    <button
                      type="button"
                      key={s.id}
                      role="menuitem"
                      className={s.danger ? "mi dan" : "mi"}
                      disabled={s.disabled}
                      onClick={() => runItem(s)}
                    >
                      <span>{s.checked ? "✓" : ""}</span>
                      <span>{s.label}</span>
                      <kbd>{shortcutLabel(s.shortcut)}</kbd>
                    </button>
                  ),
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** Builds a context menu item from a registered Action. */
export function actionEntry(
  registry: ActionRegistry,
  id: string,
  state: EditorState,
  ctx: ActionContext,
  overrides: Partial<Pick<ContextMenuItem, "label" | "danger">> = {},
): ContextMenuItem | null {
  const a = registry.get(id);
  if (a === undefined || a.later) return null;
  const enabled = a.enabled(state);
  return {
    id: a.id,
    label: overrides.label ?? a.label,
    ...(a.shortcut !== undefined ? { shortcut: a.shortcut } : {}),
    ...(a.checked !== undefined ? { checked: a.checked(state) } : {}),
    ...(overrides.danger ? { danger: true } : {}),
    disabled: !enabled,
    run: () => void a.run(ctx),
  };
}

/** "Ordenar" submenu shared by canvas object and layers-panel object context menus. */
export function orderSubmenu(registry: ActionRegistry, state: EditorState, ctx: ActionContext): ContextMenuItem {
  const entries = ["object.front", "object.forward", "object.backward", "object.back"]
    .map((id) => actionEntry(registry, id, state, ctx))
    .filter((x): x is ContextMenuItem => x !== null);
  return {
    id: "ctx.order",
    label: "Ordenar",
    disabled: entries.every((e) => e.disabled),
    submenu: entries,
  };
}

/** "Efectos" submenu for selected object(s). */
export function effectsSubmenu(registry: ActionRegistry, state: EditorState, ctx: ActionContext): ContextMenuItem {
  const main = ["effects.outline", "effects.blur", "effects.dropShadow", "effects.outerGlow", "effects.colorAdjust"]
    .map((id) => actionEntry(registry, id, state, ctx))
    .filter((x): x is ContextMenuItem => x !== null);
  const tail = ["effects.expandOutline", "effects.clearAll"]
    .map((id) => actionEntry(registry, id, state, ctx))
    .filter((x): x is ContextMenuItem => x !== null);
  const submenu: ContextMenuEntry[] = tail.length > 0 ? [...main, { kind: "separator" }, ...tail] : main;
  return {
    id: "ctx.effects",
    label: "Efectos",
    disabled: main.every((e) => e.disabled),
    submenu,
  };
}

/** Standard context menu items for selected object(s) on the canvas. */
export function objectContextItems(
  registry: ActionRegistry,
  state: EditorState,
  ctx: ActionContext,
): ContextMenuEntry[] {
  const pick = (ids: string[]) =>
    ids.map((id) => actionEntry(registry, id, state, ctx)).filter((x): x is ContextMenuItem => x !== null);
  const removeBgItem = actionEntry(registry, "image.removeBackground", state, ctx);
  const traceItem = actionEntry(registry, "image.trace", state, ctx);
  return [
    ...pick(["edit.cut", "edit.copy", "edit.paste", "edit.pasteInFront", "edit.pasteInPlace", "edit.duplicate", "edit.delete"]),
    { kind: "separator" },
    ...pick(["object.group", "object.ungroup", "object.clip", "object.releaseClip", "object.toPath"]),
    ...(removeBgItem && !removeBgItem.disabled ? [removeBgItem] : []),
    ...(traceItem && !traceItem.disabled ? [traceItem] : []),
    effectsSubmenu(registry, state, ctx),
    orderSubmenu(registry, state, ctx),
    { kind: "separator" },
    ...pick(["object.lock", "object.hide"]),
  ];
}

/** Standard context menu items for empty canvas space. */
export function emptyCanvasContextItems(
  registry: ActionRegistry,
  state: EditorState,
  ctx: ActionContext,
): ContextMenuEntry[] {
  const pick = (ids: string[]) =>
    ids.map((id) => actionEntry(registry, id, state, ctx)).filter((x): x is ContextMenuItem => x !== null);
  return [
    ...pick(["edit.paste", "edit.pasteInFront", "edit.pasteInPlace", "edit.selectAll"]),
    { kind: "separator" },
    ...pick(["view.fit", "view.actual", "view.grid", "view.rulers", "view.snap"]),
  ];
}
