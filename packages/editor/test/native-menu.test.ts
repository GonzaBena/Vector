import { describe, expect, it, vi } from "vitest";
import { ActionRegistry, type ActionContext, type EditorState } from "../src/actions/registry";
import { mapShortcutToMacAccelerator, runNativeMenuAction, serializeNativeMenus } from "../src/ui/native-menu";

function makeState(overrides?: Partial<EditorState>): EditorState {
  return {
    doc: {
      document: null,
      path: null,
      persisted: false,
      dirty: false,
      canUndo: false,
      canRedo: false,
      tabs: [],
      activeTabId: null,
      history: { entries: [], index: -1, lastAiTurnCount: 0 },
    } as unknown as EditorState["doc"],
    view: {} as EditorState["view"],
    selection: [],
    ...overrides,
  };
}

describe("native macOS menu serialization & dispatch", () => {
  it("maps safe Ctrl+ shortcuts to Command+ and skips bare/layout-sensitive keys", () => {
    expect(mapShortcutToMacAccelerator("Ctrl+S", { textInputFocused: false, actionId: "file.save" })).toBe("Command+S");
    expect(mapShortcutToMacAccelerator("Ctrl+Shift+Z", { textInputFocused: false, actionId: "edit.redo" })).toBe("Command+Shift+Z");
    expect(mapShortcutToMacAccelerator("Esc", { textInputFocused: false, actionId: "edit.deselect" })).toBeUndefined();
    expect(mapShortcutToMacAccelerator("Supr, Retroceso", { textInputFocused: false, actionId: "edit.delete" })).toBeUndefined();
    expect(mapShortcutToMacAccelerator("F7", { textInputFocused: false, actionId: "view.panel" })).toBeUndefined();
    expect(mapShortcutToMacAccelerator("Ctrl+'", { textInputFocused: false, actionId: "view.grid" })).toBeUndefined();
    expect(mapShortcutToMacAccelerator("Ctrl++", { textInputFocused: false, actionId: "view.zoomIn" })).toBeUndefined();
    expect(mapShortcutToMacAccelerator("Ctrl+F", { textInputFocused: false, actionId: "edit.pasteInFront" })).toBe("Command+F");
    expect(mapShortcutToMacAccelerator("Ctrl+F", { textInputFocused: true, actionId: "edit.pasteInFront" })).toBeUndefined();
  });

  it("switches undo/redo/selectAll to native roles while a text input is focused", () => {
    const r = new ActionRegistry();
    r.register({ id: "edit.undo", label: "Deshacer", menu: "editar", shortcut: "Ctrl+Z", enabled: () => false, run: () => {} });
    r.register({ id: "edit.copy", label: "Copiar", menu: "editar", shortcut: "Ctrl+C", enabled: () => false, run: () => {} });
    r.register({ id: "edit.selectAll", label: "Seleccionar todo", menu: "editar", shortcut: "Ctrl+A", enabled: () => true, run: () => {} });

    const canvasMenus = serializeNativeMenus(r, makeState(), { textInputFocused: false });
    const editarCanvas = canvasMenus.find((m) => m.id === "editar")!.items;
    expect(editarCanvas).toEqual([
      { type: "action", id: "edit.undo", label: "Deshacer", enabled: false, accelerator: "Command+Z" },
      { type: "role", role: "copy", label: "Copiar" },
      { type: "separator" },
      { type: "action", id: "edit.selectAll", label: "Seleccionar todo", enabled: true, accelerator: "Command+A" },
    ]);

    const inputMenus = serializeNativeMenus(r, makeState(), { textInputFocused: true });
    const editarInput = inputMenus.find((m) => m.id === "editar")!.items;
    expect(editarInput).toEqual([
      { type: "role", role: "undo", label: "Deshacer" },
      { type: "role", role: "copy", label: "Copiar" },
      { type: "separator" },
      { type: "role", role: "selectAll", label: "Seleccionar todo" },
    ]);
  });

  it("dispatches direct actions and submenu items through ActionRegistry", () => {
    const runMain = vi.fn();
    const runSub = vi.fn();
    const r = new ActionRegistry();
    r.register({ id: "file.new", label: "Nuevo…", menu: "archivo", enabled: () => true, run: runMain });
    r.register({
      id: "settings.colorMode",
      label: "Modo de color",
      menu: "configuracion",
      enabled: () => true,
      submenu: () => [
        { id: "rgb", label: "RGB", checked: true, run: () => {} },
        { id: "cmyk", label: "CMYK", checked: false, run: runSub },
      ],
      run: () => {},
    });

    const ctx = {} as ActionContext;
    const state = makeState();
    runNativeMenuAction({ actionId: "file.new", triggeredByAccelerator: false }, r, state, ctx);
    runNativeMenuAction({ actionId: "settings.colorMode", submenuItemId: "cmyk", triggeredByAccelerator: false }, r, state, ctx);

    expect(runMain).toHaveBeenCalledTimes(1);
    expect(runSub).toHaveBeenCalledTimes(1);
  });
});
