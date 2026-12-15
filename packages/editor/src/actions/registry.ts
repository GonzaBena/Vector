/**
 * Editor actions: what the menus list and the keyboard shortcuts run. Later tasks register the
 * real actions; an action registered again with the same id replaces the earlier one (in place).
 *
 * Shortcut format: modifiers then the key, joined by `+` (`"Ctrl+Shift+Z"`, `"Ctrl++"`, `"Ctrl+−"`,
 * `"F7"`, `"Esc"`, `"Supr"`, `"Retroceso"`, `"V"`, `"\\"`). Several alternatives are separated by
 * `", "` (`"Supr, Retroceso"`); menus show the first one.
 */

import type { DocSnapshot, DocStore } from "../doc/doc-store";
import type { Selection } from "../edit/selection";
import type { ViewSnapshot, ViewState } from "../view/view-state";

export type ActionMenu = "archivo" | "editar" | "ver" | "objeto" | "configuracion" | "ayuda";

/** What `enabled`/`checked` look at. Later tasks add fields. */
export interface EditorState {
  doc: DocSnapshot;
  view: ViewSnapshot;
  /** The selected ids. */
  selection: readonly string[];
}

/** What `run` gets. Later tasks add fields. */
export interface ActionContext {
  store: DocStore;
  view: ViewState;
  selection: Selection;
}

/** An entry of an action's submenu ("Abrir reciente", "Modo de color"). */
export type SubmenuItem = { id: string; label: string; checked?: boolean; disabled?: boolean; run(ctx: ActionContext): void };

export type Action = {
  id: string;
  label: string;
  /** Without a menu the action is only a shortcut (the tools' letters). */
  menu?: ActionMenu;
  shortcut?: string;
  /** Planned for 3b: listed disabled with the "3b" tag. */
  plan3b?: boolean;
  enabled(s: EditorState): boolean;
  checked?(s: EditorState): boolean;
  /** The menu item's tooltip (why it is disabled, when that is not obvious). */
  title?(s: EditorState): string | undefined;
  /** Shown before the submenu arrow (the current value: "CMYK"). */
  hint?(s: EditorState): string;
  /** A submenu instead of running: the menu opens it (`run` is not called from the menu). */
  submenu?(s: EditorState): SubmenuItem[];
  run(ctx: ActionContext): void | Promise<void>;
};

/** `key`: the underlined letter that opens the menu with Alt. */
export const MENUS: { id: ActionMenu; label: string; key: string }[] = [
  { id: "archivo", label: "Archivo", key: "A" },
  { id: "editar", label: "Editar", key: "E" },
  { id: "ver", label: "Ver", key: "V" },
  { id: "objeto", label: "Objeto", key: "O" },
  { id: "configuracion", label: "Configuración", key: "C" },
  { id: "ayuda", label: "Ayuda", key: "U" },
];

type Combo = { ctrl: boolean; shift: boolean; alt: boolean; key: string };

/** Keys whose character already needs Shift on some layouts: Shift is not part of the match. */
const SHIFT_AGNOSTIC = new Set(["+"]);

/** `KeyboardEvent.key` → the name used in shortcuts. */
const KEY_NAMES: Record<string, string> = {
  Delete: "Supr",
  Backspace: "Retroceso",
  Escape: "Esc",
  "-": "−",
  "=": "+",
  "}": "]",
  "{": "[",
};

/** `KeyboardEvent.code` → the name used in shortcuts (the US position of the key). */
function nameFromCode(code: string): string | undefined {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  const map: Record<string, string> = {
    BracketLeft: "[",
    BracketRight: "]",
    Minus: "−",
    Equal: "+",
    NumpadAdd: "+",
    NumpadSubtract: "−",
    Backslash: "\\",
    Quote: "'",
  };
  return map[code];
}

function nameFromKey(key: string): string {
  return KEY_NAMES[key] ?? (key.length === 1 ? key.toUpperCase() : key);
}

function parseShortcut(text: string): Combo[] {
  return text.split(", ").map((alt) => {
    // The key may itself be "+": "Ctrl++" → modifiers ["Ctrl"], key "+".
    const parts = alt.endsWith("++") ? [...alt.slice(0, -2).split("+"), "+"] : alt.split("+");
    const key = parts.pop()!;
    return { ctrl: parts.includes("Ctrl"), shift: parts.includes("Shift"), alt: parts.includes("Alt"), key };
  });
}

/** Whether `target` takes typed text (single-letter shortcuts and Space stay with it). */
export function inTextField(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  if (!(target instanceof HTMLInputElement)) return false;
  return !["button", "checkbox", "radio", "range", "color", "file", "submit", "reset"].includes(target.type);
}

/** Whether `target` is a slider (a range input or role="slider"): it steps with the keys of SLIDER_KEYS. */
function onSlider(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (target instanceof HTMLInputElement && target.type === "range") || target.getAttribute("role") === "slider";
}

/** The keys a focused slider steps with: without Ctrl or Alt they go to it, not to the editor. */
const SLIDER_KEYS = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"]);

/** Shortcuts the text field keeps for itself (select all, text undo/redo, clipboard). */
const TEXT_EDITING = new Set(["Ctrl+A", "Ctrl+Z", "Ctrl+Shift+Z", "Ctrl+Y", "Ctrl+C", "Ctrl+X", "Ctrl+V"]);

function comboText(c: Combo): string {
  return [c.ctrl && "Ctrl", c.shift && "Shift", c.alt && "Alt", c.key].filter(Boolean).join("+");
}

/**
 * Whether `c` may fire while typing in a text field: only F-keys, Esc and Ctrl/Alt combinations
 * that are not text editing. Single letters, Supr and Retroceso never do.
 */
function allowedInTextField(c: Combo): boolean {
  if (/^F\d+$/.test(c.key) || c.key === "Esc") return true;
  return (c.ctrl || c.alt) && !TEXT_EDITING.has(comboText(c));
}

export class ActionRegistry {
  private readonly actions: Action[] = [];

  register(a: Action): void {
    const i = this.actions.findIndex((x) => x.id === a.id);
    if (i >= 0) this.actions[i] = a;
    else this.actions.push(a);
  }

  get(id: string): Action | undefined {
    return this.actions.find((a) => a.id === id);
  }

  /** Every action, in registration order. */
  all(): Action[] {
    return [...this.actions];
  }

  list(menu: ActionMenu): Action[] {
    return this.actions.filter((a) => a.menu === menu);
  }

  /**
   * The action whose shortcut `e` is. The character the layout produced (`e.key`) wins; the
   * physical key (`e.code`) is the fallback, so Ctrl+Z still works on a non-Latin layout.
   */
  byShortcut(e: KeyboardEvent): Action | undefined {
    const ctrl = e.ctrlKey || e.metaKey;
    const typing = inTextField(e.target);
    if (!ctrl && !e.altKey && SLIDER_KEYS.has(e.key) && onSlider(e.target)) return undefined;
    const find = (key: string | undefined) => {
      if (key === undefined) return undefined;
      for (const a of this.actions) {
        if (a.shortcut === undefined) continue;
        for (const c of parseShortcut(a.shortcut)) {
          if (c.key !== key || c.ctrl !== ctrl || c.alt !== e.altKey) continue;
          if (c.shift !== e.shiftKey && !SHIFT_AGNOSTIC.has(c.key)) continue;
          if (typing && !allowedInTextField(c)) continue;
          return a;
        }
      }
      return undefined;
    };
    return find(nameFromKey(e.key)) ?? find(nameFromCode(e.code));
  }
}

/** How a shortcut is shown in a menu: the first alternative. */
export function shortcutLabel(shortcut: string | undefined): string {
  return shortcut === undefined ? "" : (shortcut.split(", ")[0] ?? "");
}
