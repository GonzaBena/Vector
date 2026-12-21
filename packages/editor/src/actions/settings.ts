import { colorModeCommands, type ColorMode } from "@vector/core";
import type { DocStore } from "../doc/doc-store";
import { execEdit } from "../edit/run-edit";
import type { FileFlows } from "./file";
import { formatShortcut, type ActionRegistry } from "./registry";

export const COLOR_MODE_LABEL: Record<ColorMode, string> = { rgb: "RGB", cmyk: "CMYK" };

/** What the color-mode confirmation says (the panel's and the menu's). */
export const colorModeWarning = (mode: ColorMode): string =>
  `Los colores se convierten a ${COLOR_MODE_LABEL[mode]} de forma aproximada. Podés deshacer el cambio con ${formatShortcut("Ctrl+Z")}.`;

/** Converts the document to `mode` (one undo step; nothing when it already is). */
export function convertColorMode(store: DocStore, mode: ColorMode): Promise<boolean> {
  return execEdit(store, (d) => (d.colorMode === mode ? [] : [colorModeCommands(d, mode)]), "Modo de color");
}

/** Configuración menu: Preferencias, Atajos, Modo de color, Servidor y Claude. */
export function registerSettingsActions(r: ActionRegistry, flows: FileFlows): void {
  r.register({
    id: "settings.preferences",
    label: "Preferencias…",
    menu: "configuracion",
    shortcut: "Ctrl+,",
    enabled: () => true,
    run: () => flows.show({ kind: "preferences", tab: "editor" }),
  });
  r.register({
    id: "settings.agent",
    label: "Agente / Terminal…",
    menu: "configuracion",
    enabled: () => true,
    run: () => flows.show({ kind: "preferences", tab: "agent" }),
  });
  r.register({
    id: "settings.shortcuts",
    label: "Atajos de teclado…",
    menu: "configuracion",
    enabled: () => true,
    run: () => flows.show({ kind: "shortcuts" }),
  });
  r.register({
    id: "settings.colorMode",
    label: "Modo de color",
    menu: "configuracion",
    enabled: (s) => s.doc.document !== null,
    hint: (s) => (s.doc.document === null ? "" : COLOR_MODE_LABEL[s.doc.document.colorMode]),
    submenu: (s) =>
      (["rgb", "cmyk"] as const).map((mode) => ({
        id: mode,
        label: COLOR_MODE_LABEL[mode],
        checked: s.doc.document?.colorMode === mode,
        run: () => {
          if (s.doc.document?.colorMode !== mode) flows.show({ kind: "colorMode", mode });
        },
      })),
    run: () => {},
  });
  r.register({
    id: "settings.server",
    label: "Servidor…",
    menu: "configuracion",
    enabled: () => true,
    run: () => flows.show({ kind: "server" }),
  });
  r.register({
    id: "settings.cloud",
    label: "Nube…",
    menu: "configuracion",
    enabled: () => true,
    run: () => flows.show({ kind: "cloud" }),
  });
  r.register({
    id: "settings.claude",
    label: "IA (MCP)…",
    menu: "configuracion",
    enabled: () => true,
    run: () => flows.show({ kind: "claude" }),
  });
}
