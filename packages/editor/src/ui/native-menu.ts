import { MENU_SEPARATORS } from "../actions/placeholders";
import {
  inTerminal,
  inTextField,
  MENUS,
  pendingGuards,
  type ActionContext,
  type ActionRegistry,
  type EditorState,
} from "../actions/registry";
import { modalOpen } from "./dialogs/Dialog";

export type NativeMenuRole = "cut" | "copy" | "paste" | "undo" | "redo" | "selectAll";

export type NativeMenuSubItemSpec = {
  id: string;
  label: string;
  enabled: boolean;
  checked?: boolean;
};

export type NativeMenuItemSpec =
  | { type: "separator" }
  | { type: "role"; role: NativeMenuRole; label: string }
  | {
      type: "action";
      id: string;
      label: string;
      enabled: boolean;
      checked?: boolean;
      accelerator?: string;
    }
  | {
      type: "submenu";
      id: string;
      label: string;
      enabled: boolean;
      items: readonly NativeMenuSubItemSpec[];
    };

export type NativeMenuSpec = {
  id: string;
  label: string;
  items: readonly NativeMenuItemSpec[];
};

export type NativeMenuActionPayload = {
  actionId: string;
  submenuItemId?: string;
  triggeredByAccelerator?: boolean;
};

const ALWAYS_ROLE: Readonly<Record<string, NativeMenuRole>> = {
  "edit.cut": "cut",
  "edit.copy": "copy",
  "edit.paste": "paste",
};

const TEXT_INPUT_ROLE: Readonly<Record<string, NativeMenuRole>> = {
  "edit.undo": "undo",
  "edit.redo": "redo",
  "edit.selectAll": "selectAll",
};

/** Shortcuts handled by DOM keydown because of keyboard layout variations (`'` / `+` / `−`). */
const SKIP_NATIVE_ACCELERATOR = new Set(["Ctrl+'", "Ctrl+Shift+'", "Ctrl++", "Ctrl+−"]);

/** Shortcuts that must not be intercepted by macOS while typing in an input/textarea. */
const SKIP_WHEN_TEXT_FOCUSED = new Set(["edit.pasteInFront", "edit.pasteInPlace"]);

/** Converts an editor shortcut string to an Electron macOS accelerator when safe to register natively. */
export function mapShortcutToMacAccelerator(
  shortcut: string | undefined,
  opts: { textInputFocused: boolean; actionId: string },
): string | undefined {
  if (!shortcut) return undefined;
  if (opts.textInputFocused && SKIP_WHEN_TEXT_FOCUSED.has(opts.actionId)) return undefined;
  const primary = shortcut.split(", ")[0]?.trim();
  if (!primary || !primary.startsWith("Ctrl+")) return undefined;
  if (SKIP_NATIVE_ACCELERATOR.has(primary)) return undefined;
  return primary.replace(/^Ctrl\+/, "Command+");
}

/** Serializes the editor's `ActionRegistry` + live `EditorState` for macOS `Menu.setApplicationMenu`. */
export function serializeNativeMenus(
  registry: ActionRegistry,
  state: EditorState,
  opts: { textInputFocused: boolean },
): NativeMenuSpec[] {
  return MENUS.map((m) => {
    const items: NativeMenuItemSpec[] = [];
    const actions = registry.list(m.id);
    actions.forEach((a, idx) => {
      if (idx > 0 && MENU_SEPARATORS.has(a.id)) {
        items.push({ type: "separator" });
      }
      const fixedRole = ALWAYS_ROLE[a.id];
      if (fixedRole) {
        items.push({ type: "role", role: fixedRole, label: a.label });
        return;
      }
      const textRole = opts.textInputFocused ? TEXT_INPUT_ROLE[a.id] : undefined;
      if (textRole) {
        items.push({ type: "role", role: textRole, label: a.label });
        return;
      }
      const enabled = !a.later && a.enabled(state);
      if (a.submenu) {
        const subItems = enabled ? a.submenu(state) : [];
        items.push({
          type: "submenu",
          id: a.id,
          label: a.label,
          enabled,
          items: subItems.map((it) => ({
            id: it.id,
            label: it.label,
            enabled: !it.disabled,
            ...(it.checked !== undefined ? { checked: it.checked } : {}),
          })),
        });
        return;
      }
      const checked = a.checked ? a.checked(state) : undefined;
      const accelerator = mapShortcutToMacAccelerator(a.shortcut, {
        textInputFocused: opts.textInputFocused,
        actionId: a.id,
      });
      items.push({
        type: "action",
        id: a.id,
        label: a.label,
        enabled,
        ...(checked !== undefined ? { checked } : {}),
        ...(accelerator ? { accelerator } : {}),
      });
    });
    return { id: m.id, label: m.label, items };
  });
}

/** Dispatches an action triggered from the native macOS menu bar, honoring modal/terminal/text guards. */
export function runNativeMenuAction(
  payload: NativeMenuActionPayload,
  registry: ActionRegistry,
  state: EditorState,
  ctx: ActionContext,
): void {
  if (payload.triggeredByAccelerator) {
    if (modalOpen()) return;
    if (inTerminal(document.activeElement) && payload.actionId !== "view.agent") return;
    if (
      inTextField(document.activeElement) &&
      (payload.actionId in TEXT_INPUT_ROLE || SKIP_WHEN_TEXT_FOCUSED.has(payload.actionId))
    ) {
      return;
    }
  }

  const action = registry.get(payload.actionId);
  if (!action || action.later) return;

  if (payload.submenuItemId !== undefined) {
    if (!action.submenu || !action.enabled(state)) return;
    const item = action.submenu(state).find((it) => it.id === payload.submenuItemId);
    if (item && !item.disabled) void item.run(ctx);
    return;
  }

  if (pendingGuards() !== null || action.enabled(state)) {
    void action.run(ctx);
  }
}
