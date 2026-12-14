import type { FileFlows } from "./file";
import type { ActionRegistry } from "./registry";

/** The Ayuda menu: the shortcuts table and the about box (both dialogs). */
export function registerHelpActions(r: ActionRegistry, flows: FileFlows): void {
  r.register({
    id: "help.shortcuts",
    label: "Atajos de teclado",
    menu: "ayuda",
    enabled: () => true,
    run: () => flows.show({ kind: "shortcuts" }),
  });
  r.register({
    id: "help.about",
    label: "Acerca de Vector",
    menu: "ayuda",
    enabled: () => true,
    run: () => flows.show({ kind: "about" }),
  });
}
