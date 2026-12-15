import { ActionRegistry, type Action, type ActionMenu } from "./registry";

/**
 * The menu entries of the design, disabled until later tasks register the real actions under the
 * same ids (`register` replaces in place, so the menu order stays this one).
 */
type Entry = [id: string, label: string, shortcut?: string, opts?: { plan3b?: boolean; checked?: boolean }];

const MENU_ENTRIES: Record<ActionMenu, Entry[]> = {
  archivo: [
    ["file.new", "Nuevo…", "Ctrl+N"],
    ["file.open", "Abrir…", "Ctrl+O"],
    ["file.recent", "Abrir reciente"],
    ["file.save", "Guardar", "Ctrl+S"],
    ["file.saveAs", "Guardar como…", "Ctrl+Shift+S"],
    ["file.import", "Importar…", "Ctrl+I", { plan3b: true }],
    ["file.export", "Exportar…", "Ctrl+E", { plan3b: true }],
    ["file.close", "Cerrar documento", "Ctrl+W"],
  ],
  editar: [
    ["edit.undo", "Deshacer", "Ctrl+Z"],
    ["edit.redo", "Rehacer", "Ctrl+Shift+Z"],
    ["edit.cut", "Cortar", "Ctrl+X", { plan3b: true }],
    ["edit.copy", "Copiar", "Ctrl+C", { plan3b: true }],
    ["edit.paste", "Pegar", "Ctrl+V", { plan3b: true }],
    ["edit.duplicate", "Duplicar", "Ctrl+D"],
    ["edit.delete", "Eliminar", "Supr, Retroceso"],
    ["edit.selectAll", "Seleccionar todo", "Ctrl+A"],
    ["edit.deselect", "Deseleccionar", "Esc"],
  ],
  ver: [
    ["view.zoomIn", "Acercar", "Ctrl++"],
    ["view.zoomOut", "Alejar", "Ctrl+−"],
    ["view.fit", "Ajustar página", "Ctrl+0"],
    ["view.actual", "Tamaño real", "Ctrl+1"],
    ["view.rulers", "Reglas", "Ctrl+R", { checked: true }],
    ["view.grid", "Cuadrícula", "Ctrl+'"],
    ["view.snap", "Ajustar a objetos", "Ctrl+Shift+'"],
    ["view.panel", "Panel lateral", "F7", { checked: true }],
  ],
  objeto: [
    ["object.group", "Agrupar", "Ctrl+G"],
    ["object.ungroup", "Desagrupar", "Ctrl+Shift+G"],
    ["object.clip", "Crear máscara de recorte", "Ctrl+7"],
    ["object.releaseClip", "Soltar máscara", "Ctrl+Alt+7"],
    ["object.toPath", "Convertir a trayecto", "Ctrl+Shift+O"],
    ["object.forward", "Traer adelante", "Ctrl+]"],
    ["object.backward", "Enviar atrás", "Ctrl+["],
    ["object.front", "Al frente", "Ctrl+Shift+]"],
    ["object.back", "Al fondo", "Ctrl+Shift+["],
    ["object.lock", "Bloquear"],
    ["object.hide", "Ocultar"],
    ["object.show", "Mostrar"],
  ],
  configuracion: [
    ["settings.preferences", "Preferencias…", "Ctrl+,", { plan3b: true }],
    ["settings.shortcuts", "Atajos de teclado…", undefined, { plan3b: true }],
    ["settings.units", "Unidades", undefined, { plan3b: true }],
    ["settings.colorMode", "Modo de color"],
    ["settings.theme", "Tema", undefined, { plan3b: true }],
    ["settings.autosave", "Autoguardado…", undefined, { plan3b: true }],
    ["settings.server", "Servidor…", undefined, { plan3b: true }],
    ["settings.claude", "Claude…", undefined, { plan3b: true }],
  ],
  ayuda: [
    ["help.shortcuts", "Atajos de teclado"],
    ["help.about", "Acerca de Vector"],
  ],
};

/** The actions that start a new group in their menu: a separator goes before them (as in the design). */
export const MENU_SEPARATORS: ReadonlySet<string> = new Set([
  "file.save",
  "file.import",
  "file.close",
  "edit.cut",
  "edit.selectAll",
  "view.rulers",
  "view.panel",
  "settings.units",
  "settings.autosave",
]);

export function placeholderRegistry(): ActionRegistry {
  const r = new ActionRegistry();
  for (const [menu, entries] of Object.entries(MENU_ENTRIES) as [ActionMenu, Entry[]][]) {
    for (const [id, label, shortcut, opts] of entries) {
      const a: Action = { id, label, menu, enabled: () => false, run: () => {} };
      if (shortcut !== undefined) a.shortcut = shortcut;
      if (opts?.plan3b) a.plan3b = true;
      if (opts?.checked) a.checked = () => true;
      r.register(a);
    }
  }
  return r;
}
