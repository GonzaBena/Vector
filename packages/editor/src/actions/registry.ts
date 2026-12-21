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

export type ActionMenu =
  | "archivo"
  | "editar"
  | "ver"
  | "objeto"
  | "imagen"
  | "efectos"
  | "ventana"
  | "configuracion"
  | "ayuda";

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
  /** Planned for 3c: listed disabled with the "3c" tag. */
  later?: boolean;
  /** Runs from a DOM event (copy, cut, paste), not from its keydown: the shortcut is only listed. */
  viaEvent?: boolean;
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
  { id: "imagen", label: "Imagen", key: "I" },
  { id: "efectos", label: "Efectos", key: "F" },
  { id: "ventana", label: "Ventana", key: "N" },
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

/** Whether `target` is inside the embedded Agent / Terminal xterm instance. */
export function inTerminal(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && target.closest(".agent-terminal, .xterm") !== null;
}

/** Whether `target` is a slider (a range input or role="slider"): it steps with the keys of SLIDER_KEYS. */
function onSlider(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (target instanceof HTMLInputElement && target.type === "range") || target.getAttribute("role") === "slider";
}

/** The keys a focused slider steps with: without Ctrl or Alt they go to it, not to the editor. */
const SLIDER_KEYS = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"]);

/** Shortcuts the text field keeps for itself (select all, text undo/redo, clipboard, find). */
const TEXT_EDITING = new Set(["Ctrl+A", "Ctrl+Z", "Ctrl+Shift+Z", "Ctrl+Y", "Ctrl+C", "Ctrl+X", "Ctrl+V", "Ctrl+F"]);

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

/**
 * Work that must finish before any action runs (from a shortcut or a menu): each guard returns
 * the promise of what it is finishing, or null when it has nothing pending. The text being edited
 * on the canvas registers one that commits it, so no action sees the document without what was typed.
 */
export const actionGuards = new Set<() => Promise<void> | null>();

/** The promise of every pending guard together, or null when none has anything pending. */
export function pendingGuards(): Promise<void> | null {
  const pending = [...actionGuards].map((g) => g()).filter((p): p is Promise<void> => p !== null);
  return pending.length === 0 ? null : Promise.all(pending).then(() => undefined);
}

/**
 * Runs `run` now, or once every pending guard is done. With `enabled`, that is checked again after
 * the guards (what they finished, a text committed, changes what is enabled): a disabled action
 * then does not run. Without pending guards the caller's own check stands.
 */
function guarded<R>(run: (ctx: ActionContext) => R, enabled?: (s: EditorState) => boolean): (ctx: ActionContext) => R | Promise<Awaited<R> | undefined> {
  return (ctx) => {
    const pending = pendingGuards();
    if (pending === null) return run(ctx);
    return pending.then(() => {
      if (enabled !== undefined && !enabled({ doc: ctx.store.getSnapshot(), view: ctx.view.getSnapshot(), selection: ctx.selection.ids })) return undefined;
      return run(ctx) as Awaited<R>;
    });
  };
}

export class ActionRegistry {
  private readonly actions: Action[] = [];

  register(action: Action): void {
    const a: Action = { ...action, run: guarded(action.run, action.enabled) };
    if (action.submenu) {
      const submenu = action.submenu;
      a.submenu = (s) => submenu(s).map((it) => ({ ...it, run: guarded(it.run) }));
    }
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
    const terminal = inTerminal(e.target);
    const typing = inTextField(e.target);
    if (!ctrl && !e.altKey && SLIDER_KEYS.has(e.key) && onSlider(e.target)) return undefined;
    const find = (key: string | undefined) => {
      if (key === undefined) return undefined;
      for (const a of this.actions) {
        if (a.shortcut === undefined) continue;
        // Inside the embedded terminal, only the sidebar toggle shortcut escapes to the editor.
        if (terminal && a.id !== "view.agent") continue;
        for (const c of parseShortcut(a.shortcut)) {
          if (c.key !== key || c.ctrl !== ctrl || c.alt !== e.altKey) continue;
          if (c.shift !== e.shiftKey && !SHIFT_AGNOSTIC.has(c.key)) continue;
          if (typing && !terminal && !allowedInTextField(c)) continue;
          return a;
        }
      }
      return undefined;
    };
    // Spanish and Latin-American layouts have `'` on the Minus key, and Shift on it makes `?`: Ctrl+Shift+' arrives as key "?", code Minus.
    const apostrophe = e.code === "Minus" && e.key === "?" ? "'" : undefined;
    return find(nameFromKey(e.key)) ?? find(apostrophe) ?? find(nameFromCode(e.code));
  }
}

/** Whether the browser runs on macOS (for displaying `⌘`/`⌥`/`⇧` in shortcut labels). */
export function isMacPlatform(nav: { platform?: string; userAgent?: string } | undefined = globalThis.navigator): boolean {
  if (!nav) return false;
  return /mac/i.test(nav.platform ?? "") || /macintosh|mac os x/i.test(nav.userAgent ?? "");
}

/** Formats a shortcut string for display (`⌘`/`⇧`/`⌥` on macOS, unchanged elsewhere). */
export function formatShortcut(shortcut: string, mac: boolean = isMacPlatform()): string {
  if (!mac) return shortcut;
  return shortcut.replaceAll("Ctrl+", "⌘").replaceAll("Shift+", "⇧").replaceAll("Alt+", "⌥");
}

/** How a shortcut is shown in a menu: the first alternative, formatted for the platform. */
export function shortcutLabel(shortcut: string | undefined, mac: boolean = isMacPlatform()): string {
  if (shortcut === undefined) return "";
  return formatShortcut(shortcut.split(", ")[0] ?? "", mac);
}
