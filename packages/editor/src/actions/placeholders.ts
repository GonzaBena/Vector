import { ActionRegistry, type Action, type ActionMenu } from "./registry";

/**
 * The menu entries of the design, disabled until later tasks register the real actions under the
 * same ids (`register` replaces in place, so the menu order stays this one).
 */
type Entry = [id: string, label: string, shortcut?: string, opts?: { later?: boolean; checked?: boolean }];

const MENU_ENTRIES: Record<ActionMenu, Entry[]> = {
  archivo: [
    ["file.new", "Nuevo…", "Ctrl+N"],
    ["file.open", "Abrir…", "Ctrl+O"],
    ["file.recent", "Abrir reciente"],
    ["file.save", "Guardar", "Ctrl+S"],
    ["file.saveAs", "Guardar como…", "Ctrl+Shift+S"],
    ["file.saveTemplate", "Guardar como plantilla…"],
    ["file.import", "Importar…", "Ctrl+I"],
    ["file.export", "Exportar…", "Ctrl+E"],
    ["file.close", "Cerrar documento", "Ctrl+W"],
  ],
  editar: [
    ["edit.undo", "Deshacer", "Ctrl+Z"],
    ["edit.redo", "Rehacer", "Ctrl+Shift+Z"],
    ["edit.cut", "Cortar", "Ctrl+X"],
    ["edit.copy", "Copiar", "Ctrl+C"],
    ["edit.paste", "Pegar", "Ctrl+V"],
    ["edit.pasteInFront", "Pegar delante", "Ctrl+F"],
    ["edit.pasteInPlace", "Pegar en el mismo lugar", "Ctrl+Shift+V"],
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
    ["view.snapGrid", "Ajustar a cuadrícula"],
    ["view.panel", "Panel lateral", "F7", { checked: true }],
    ["view.agent", "Agente / Terminal", "Ctrl+J"],
  ],
  objeto: [
    ["object.group", "Agrupar", "Ctrl+G"],
    ["object.ungroup", "Desagrupar", "Ctrl+Shift+G"],
    ["object.clip", "Crear máscara de recorte", "Ctrl+7"],
    ["object.releaseClip", "Soltar máscara", "Ctrl+Alt+7"],
    ["object.toPath", "Convertir a trayecto", "Ctrl+Shift+O"],
    ["object.pathfinder", "Buscatrazos"],
    ["object.forward", "Traer adelante", "Ctrl+]"],
    ["object.backward", "Enviar atrás", "Ctrl+["],
    ["object.front", "Al frente", "Ctrl+Shift+]"],
    ["object.back", "Al fondo", "Ctrl+Shift+["],
    ["object.lock", "Bloquear"],
    ["object.hide", "Ocultar"],
    ["object.show", "Mostrar"],
  ],
  imagen: [],
  efectos: [],
  ventana: [],
  configuracion: [
    ["settings.preferences", "Preferencias…", "Ctrl+,"],
    ["settings.agent", "Agente / Terminal…"],
    ["settings.shortcuts", "Atajos de teclado…"],
    ["settings.colorMode", "Modo de color"],
    ["settings.server", "Servidor…"],
    ["settings.cloud", "Nube…"],
    ["settings.claude", "IA (MCP)…"],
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
  "image.removeBackground",
  "effects.expandOutline",
  "window.reset",
  "settings.server",
]);

export function placeholderRegistry(): ActionRegistry {
  const r = new ActionRegistry();
  for (const [menu, entries] of Object.entries(MENU_ENTRIES) as [ActionMenu, Entry[]][]) {
    for (const [id, label, shortcut, opts] of entries) {
      const a: Action = { id, label, menu, enabled: () => false, run: () => {} };
      if (shortcut !== undefined) a.shortcut = shortcut;
      if (opts?.later) a.later = true;
      if (opts?.checked) a.checked = () => true;
      r.register(a);
    }
  }
  return r;
}
