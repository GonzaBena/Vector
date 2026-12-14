import { colorModeCommands, type ColorMode } from "@vector/core";
import type { DocStore } from "../doc/doc-store";
import { execEdit } from "../edit/run-edit";
import type { FileFlows } from "./file";
import type { ActionRegistry } from "./registry";

export const COLOR_MODE_LABEL: Record<ColorMode, string> = { rgb: "RGB", cmyk: "CMYK" };

/** What the color-mode confirmation says (the panel's and the menu's). */
export const colorModeWarning = (mode: ColorMode): string =>
  `Los colores se convierten a ${COLOR_MODE_LABEL[mode]} de forma aproximada. Podés deshacer el cambio con Ctrl+Z.`;

/** Converts the document to `mode` (one undo step; nothing when it already is). */
export function convertColorMode(store: DocStore, mode: ColorMode): Promise<boolean> {
  return execEdit(store, (d) => (d.colorMode === mode ? [] : [colorModeCommands(d, mode)]), "Modo de color");
}

/** Configuración › Modo de color: a submenu; picking the other mode asks as the panel does. */
export function registerSettingsActions(r: ActionRegistry, flows: FileFlows): void {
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
}
