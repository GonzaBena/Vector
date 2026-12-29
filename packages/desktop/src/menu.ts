import type { MenuItemConstructorOptions } from "electron";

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

const VALID_ROLES = new Set<string>(["cut", "copy", "paste", "undo", "redo", "selectAll"]);

function sanitizeItem(raw: unknown): NativeMenuItemSpec | null {
  if (typeof raw !== "object" || raw === null) return null;
  const o = raw as Record<string, unknown>;
  if (o.type === "separator") return { type: "separator" };
  if (o.type === "role" && typeof o.role === "string" && VALID_ROLES.has(o.role) && typeof o.label === "string") {
    return { type: "role", role: o.role as NativeMenuRole, label: o.label };
  }
  if (o.type === "action" && typeof o.id === "string" && typeof o.label === "string") {
    return {
      type: "action",
      id: o.id,
      label: o.label,
      enabled: o.enabled !== false,
      ...(typeof o.checked === "boolean" ? { checked: o.checked } : {}),
      ...(typeof o.accelerator === "string" && o.accelerator.length > 0 ? { accelerator: o.accelerator } : {}),
    };
  }
  if (o.type === "submenu" && typeof o.id === "string" && typeof o.label === "string" && Array.isArray(o.items)) {
    const items: NativeMenuSubItemSpec[] = [];
    for (const sub of o.items) {
      if (typeof sub !== "object" || sub === null) continue;
      const s = sub as Record<string, unknown>;
      if (typeof s.id !== "string" || typeof s.label !== "string") continue;
      items.push({
        id: s.id,
        label: s.label,
        enabled: s.enabled !== false,
        ...(typeof s.checked === "boolean" ? { checked: s.checked } : {}),
      });
    }
    return {
      type: "submenu",
      id: o.id,
      label: o.label,
      enabled: o.enabled !== false,
      items,
    };
  }
  return null;
}

/** Validates an untrusted IPC payload describing the renderer's menu bar. */
export function sanitizeNativeMenuSpecs(raw: unknown): NativeMenuSpec[] | null {
  if (!Array.isArray(raw)) return null;
  const out: NativeMenuSpec[] = [];
  for (const menu of raw) {
    if (typeof menu !== "object" || menu === null) continue;
    const m = menu as Record<string, unknown>;
    if (typeof m.id !== "string" || typeof m.label !== "string" || !Array.isArray(m.items)) continue;
    const items: NativeMenuItemSpec[] = [];
    for (const item of m.items) {
      const clean = sanitizeItem(item);
      if (clean !== null) items.push(clean);
    }
    out.push({ id: m.id, label: m.label, items });
  }
  return out;
}

/** Builds a native macOS application menu template from the renderer's menu specification. */
export function buildMacMenuTemplate(
  menus: readonly NativeMenuSpec[],
  dispatch: (payload: NativeMenuActionPayload) => void,
): MenuItemConstructorOptions[] {
  const appMenu: MenuItemConstructorOptions = {
    label: "Vector",
    submenu: [
      {
        label: "Acerca de Vector",
        click: () => dispatch({ actionId: "help.about", triggeredByAccelerator: false }),
      },
      { type: "separator" },
      {
        label: "Preferencias…",
        accelerator: "Command+,",
        click: (_mi, _win, event) =>
          dispatch({
            actionId: "settings.preferences",
            triggeredByAccelerator: Boolean(event?.triggeredByAccelerator),
          }),
      },
      { type: "separator" },
      { role: "services", label: "Servicios" },
      { type: "separator" },
      { role: "hide", label: "Ocultar Vector" },
      { role: "hideOthers", label: "Ocultar otros" },
      { role: "unhide", label: "Mostrar todo" },
      { type: "separator" },
      { role: "quit", label: "Salir de Vector" },
    ],
  };

  const editorMenus: MenuItemConstructorOptions[] = menus.map((menu) => {
    const submenu: MenuItemConstructorOptions[] = menu.items.map((item): MenuItemConstructorOptions => {
      if (item.type === "separator") return { type: "separator" };
      if (item.type === "role") return { role: item.role, label: item.label };
      if (item.type === "submenu") {
        return {
          label: item.label,
          enabled: item.enabled,
          submenu: item.items.map((sub): MenuItemConstructorOptions => ({
            label: sub.label,
            enabled: sub.enabled,
            ...(sub.checked !== undefined ? { type: "checkbox", checked: sub.checked } : {}),
            click: () =>
              dispatch({
                actionId: item.id,
                submenuItemId: sub.id,
                triggeredByAccelerator: false,
              }),
          })),
        };
      }
      // `Command+,` is already registered in the Vector app menu above.
      const accelerator = item.id === "settings.preferences" ? undefined : item.accelerator;
      return {
        label: item.label,
        enabled: item.enabled,
        ...(item.checked !== undefined ? { type: "checkbox", checked: item.checked } : {}),
        ...(accelerator ? { accelerator } : {}),
        click: (_mi, _win, event) =>
          dispatch({
            actionId: item.id,
            triggeredByAccelerator: Boolean(event?.triggeredByAccelerator),
          }),
      };
    });

    if (menu.id === "ventana") {
      if (submenu.length > 0) submenu.push({ type: "separator" });
      submenu.push(
        { role: "minimize", label: "Minimizar" },
        { role: "zoom", label: "Zoom" },
        { role: "togglefullscreen", label: "Pantalla completa" },
        { type: "separator" },
        { role: "front", label: "Traer todo al frente" },
      );
    }

    return {
      label: menu.label,
      ...(menu.id === "ventana" ? { role: "windowMenu" as const } : {}),
      submenu,
    };
  });

  return [appMenu, ...editorMenus];
}
