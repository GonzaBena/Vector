import { afterEach, describe, expect, it } from "vitest";
import {
  actionGuards,
  ActionRegistry,
  formatShortcut,
  isMacPlatform,
  shortcutLabel,
  type Action,
  type ActionContext,
  type ActionMenu,
} from "../src/actions/registry";

const action = (id: string, shortcut: string | undefined, menu: ActionMenu = "editar", extra: Partial<Action> = {}): Action => ({
  id,
  label: id,
  menu,
  ...(shortcut === undefined ? {} : { shortcut }),
  enabled: () => true,
  run: () => {},
  ...extra,
});

/** Dispatches a keydown from `target` and returns the event as a listener saw it (target set). */
function keydown(init: KeyboardEventInit, target: EventTarget = document.body): KeyboardEvent {
  let seen: KeyboardEvent | undefined;
  const grab = (e: Event) => (seen = e as KeyboardEvent);
  document.addEventListener("keydown", grab);
  target.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, ...init }));
  document.removeEventListener("keydown", grab);
  return seen!;
}

afterEach(() => {
  actionGuards.clear();
  document.body.innerHTML = "";
});

describe("ActionRegistry", () => {
  it("lists the actions of a menu in registration order; registering an id again replaces it", () => {
    const r = new ActionRegistry();
    r.register(action("deshacer", "Ctrl+Z"));
    r.register(action("nuevo", "Ctrl+N", "archivo"));
    r.register(action("rehacer", "Ctrl+Shift+Z"));
    r.register(action("deshacer", "Ctrl+Z", "editar", { label: "Deshacer" }));
    expect(r.list("editar").map((a) => a.label)).toEqual(["Deshacer", "rehacer"]);
    expect(r.list("archivo").map((a) => a.id)).toEqual(["nuevo"]);
    expect(r.list("ayuda")).toEqual([]);
  });

  it("Ctrl+Shift+' matches on Spanish layouts (key ?, code Minus) without confusing Ctrl+' or US layouts", () => {
    const r = new ActionRegistry();
    r.register(action("grid", "Ctrl+'"));
    r.register(action("snap", "Ctrl+Shift+'"));
    // Spanish / Latin-American: ' is on the Minus key; Shift makes it ?.
    expect(r.byShortcut(keydown({ key: "?", code: "Minus", ctrlKey: true, shiftKey: true }))?.id).toBe("snap");
    expect(r.byShortcut(keydown({ key: "'", code: "Minus", ctrlKey: true }))?.id).toBe("grid");
    // US: ' is on the Quote key; Shift makes ".
    expect(r.byShortcut(keydown({ key: '"', code: "Quote", ctrlKey: true, shiftKey: true }))?.id).toBe("snap");
    expect(r.byShortcut(keydown({ key: "'", code: "Quote", ctrlKey: true }))?.id).toBe("grid");
    // Ctrl+Shift+? on US (Slash) is not it.
    expect(r.byShortcut(keydown({ key: "?", code: "Slash", ctrlKey: true, shiftKey: true }))).toBeUndefined();
  });

  it("byShortcut tells Ctrl+Shift+Z from Ctrl+Z for the same key", () => {
    const r = new ActionRegistry();
    r.register(action("deshacer", "Ctrl+Z"));
    r.register(action("rehacer", "Ctrl+Shift+Z"));
    expect(r.byShortcut(keydown({ key: "Z", code: "KeyZ", ctrlKey: true, shiftKey: true }))?.id).toBe("rehacer");
    expect(r.byShortcut(keydown({ key: "z", code: "KeyZ", ctrlKey: true }))?.id).toBe("deshacer");
    expect(r.byShortcut(keydown({ key: "z", code: "KeyZ" }))).toBeUndefined();
    expect(r.byShortcut(keydown({ key: "z", code: "KeyZ", ctrlKey: true, altKey: true }))).toBeUndefined();
  });

  it("a single letter does not fire while the focus is in a text field", () => {
    const r = new ActionRegistry();
    r.register(action("seleccionar", "V", "ver"));
    expect(r.byShortcut(keydown({ key: "v", code: "KeyV" }))?.id).toBe("seleccionar");
    const input = document.body.appendChild(document.createElement("input"));
    expect(r.byShortcut(keydown({ key: "v", code: "KeyV" }, input))).toBeUndefined();
    const area = document.body.appendChild(document.createElement("textarea"));
    expect(r.byShortcut(keydown({ key: "v", code: "KeyV" }, area))).toBeUndefined();
  });

  it("text editing shortcuts (select all, undo/redo, clipboard) stay with the text field", () => {
    const r = new ActionRegistry();
    const keys = [
      ["Ctrl+A", "a", false],
      ["Ctrl+Z", "z", false],
      ["Ctrl+Shift+Z", "Z", true],
      ["Ctrl+Y", "y", false],
      ["Ctrl+C", "c", false],
      ["Ctrl+X", "x", false],
      ["Ctrl+V", "v", false],
      ["Ctrl+F", "f", false],
    ] as const;
    for (const [shortcut] of keys) r.register(action(shortcut, shortcut));
    const input = document.body.appendChild(document.createElement("input"));
    for (const [shortcut, key, shiftKey] of keys) {
      const init = { key, code: `Key${key.toUpperCase()}`, ctrlKey: true, shiftKey };
      expect(r.byShortcut(keydown(init, input)), shortcut).toBeUndefined();
      expect(r.byShortcut(keydown(init))?.id, shortcut).toBe(shortcut);
    }
  });

  it("arrows, Home, End and PageUp/PageDown stay with a focused slider (range input or role=slider)", () => {
    const r = new ActionRegistry();
    r.register(action("izq", "ArrowLeft"));
    r.register(action("izq-lejos", "Shift+ArrowLeft"));
    r.register(action("inicio", "Home"));
    r.register(action("pagina", "PageDown"));
    r.register(action("deshacer", "Ctrl+Z"));
    const range = document.body.appendChild(document.createElement("input"));
    range.type = "range";
    const knob = document.body.appendChild(document.createElement("div"));
    knob.setAttribute("role", "slider");
    knob.tabIndex = 0;
    for (const target of [range, knob]) {
      expect(r.byShortcut(keydown({ key: "ArrowLeft" }, target))).toBeUndefined();
      expect(r.byShortcut(keydown({ key: "ArrowLeft", shiftKey: true }, target))).toBeUndefined();
      expect(r.byShortcut(keydown({ key: "Home" }, target))).toBeUndefined();
      expect(r.byShortcut(keydown({ key: "PageDown" }, target))).toBeUndefined();
      // Ctrl combinations still reach the editor.
      expect(r.byShortcut(keydown({ key: "z", code: "KeyZ", ctrlKey: true }, target))?.id).toBe("deshacer");
    }
    expect(r.byShortcut(keydown({ key: "ArrowLeft" }))?.id).toBe("izq");
    expect(r.byShortcut(keydown({ key: "Home" }))?.id).toBe("inicio");
  });

  it("Supr/Retroceso are alternatives; neither fires inside a text field", () => {
    const r = new ActionRegistry();
    r.register(action("eliminar", "Supr, Retroceso"));
    expect(r.byShortcut(keydown({ key: "Delete" }))?.id).toBe("eliminar");
    expect(r.byShortcut(keydown({ key: "Backspace" }))?.id).toBe("eliminar");
    const input = document.body.appendChild(document.createElement("input"));
    expect(r.byShortcut(keydown({ key: "Backspace" }, input))).toBeUndefined();
  });

  it("recognizes F-keys, Esc, symbols and brackets with Shift", () => {
    const r = new ActionRegistry();
    r.register(action("panel", "F7", "ver"));
    r.register(action("deseleccionar", "Esc"));
    r.register(action("acercar", "Ctrl++", "ver"));
    r.register(action("alejar", "Ctrl+−", "ver"));
    r.register(action("adelante", "Ctrl+]", "objeto"));
    r.register(action("frente", "Ctrl+Shift+]", "objeto"));
    r.register(action("linea", "\\", "ver"));
    expect(r.byShortcut(keydown({ key: "F7" }))?.id).toBe("panel");
    expect(r.byShortcut(keydown({ key: "Escape" }))?.id).toBe("deseleccionar");
    expect(r.byShortcut(keydown({ key: "+", code: "Equal", ctrlKey: true, shiftKey: true }))?.id).toBe("acercar");
    expect(r.byShortcut(keydown({ key: "=", code: "Equal", ctrlKey: true }))?.id).toBe("acercar");
    expect(r.byShortcut(keydown({ key: "-", code: "Minus", ctrlKey: true }))?.id).toBe("alejar");
    expect(r.byShortcut(keydown({ key: "]", code: "BracketRight", ctrlKey: true }))?.id).toBe("adelante");
    expect(r.byShortcut(keydown({ key: "}", code: "BracketRight", ctrlKey: true, shiftKey: true }))?.id).toBe("frente");
    expect(r.byShortcut(keydown({ key: "\\", code: "Backslash" }))?.id).toBe("linea");
  });

  it("falls back to the physical key when the layout changes the character (Ctrl+Z on a Cyrillic layout)", () => {
    const r = new ActionRegistry();
    r.register(action("deshacer", "Ctrl+Z"));
    expect(r.byShortcut(keydown({ key: "я", code: "KeyZ", ctrlKey: true }))?.id).toBe("deshacer");
  });

  it("matches later actions too (the caller checks enabled before running)", () => {
    const r = new ActionRegistry();
    r.register(action("copiar", "Ctrl+C", "editar", { later: true }));
    expect(r.byShortcut(keydown({ key: "c", code: "KeyC", ctrlKey: true }))?.id).toBe("copiar");
  });

  it("after the guards, enabled is checked again: a guard that makes the action enabled lets it run; one that does not, stops it", async () => {
    let enabled = false;
    const ran: string[] = [];
    const r = new ActionRegistry();
    r.register(action("dup", "Ctrl+D", "editar", { enabled: () => enabled, run: () => void ran.push("dup") }));
    const ctx = { store: { getSnapshot: () => ({}) }, view: { getSnapshot: () => ({}) }, selection: { ids: [] } } as unknown as ActionContext;
    let release!: () => void;
    actionGuards.add(() => new Promise<void>((res) => (release = () => ((enabled = true), res()))));
    const p = r.get("dup")!.run(ctx);
    expect(ran).toEqual([]);
    release();
    await p;
    expect(ran).toEqual(["dup"]);
    enabled = false;
    actionGuards.clear();
    actionGuards.add(() => Promise.resolve());
    await r.get("dup")!.run(ctx);
    expect(ran).toEqual(["dup"]);
    // Without a pending guard the caller's check stands: run is not second-guessed.
    actionGuards.clear();
    await r.get("dup")!.run(ctx);
    expect(ran).toEqual(["dup", "dup"]);
  });

  it("formats macOS shortcut labels with ⌘, ⇧ and ⌥ while keeping Linux/Windows unchanged", () => {
    expect(isMacPlatform({ platform: "MacIntel" })).toBe(true);
    expect(isMacPlatform({ platform: "", userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)" })).toBe(true);
    expect(isMacPlatform({ platform: "Linux x86_64", userAgent: "Mozilla/5.0 (X11; Linux x86_64)" })).toBe(false);

    expect(formatShortcut("Ctrl+Z", false)).toBe("Ctrl+Z");
    expect(formatShortcut("Ctrl+Z", true)).toBe("⌘Z");
    expect(formatShortcut("Ctrl+Shift+Z", true)).toBe("⌘⇧Z");
    expect(formatShortcut("Ctrl++", true)).toBe("⌘+");
    expect(formatShortcut("Ctrl+Alt+7", true)).toBe("⌘⌥7");
    expect(shortcutLabel("Ctrl+Shift+S, Ctrl+Alt+S", true)).toBe("⌘⇧S");
    expect(shortcutLabel("Supr, Retroceso", true)).toBe("Supr");
  });
});
