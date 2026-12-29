import { describe, expect, it, vi } from "vitest";
import { buildMacMenuTemplate, sanitizeNativeMenuSpecs, type NativeMenuSpec } from "../src/menu";

describe("macOS native menu builder", () => {
  it("sanitizes untrusted IPC specs and drops malformed entries", () => {
    expect(sanitizeNativeMenuSpecs(null)).toBeNull();
    const specs = sanitizeNativeMenuSpecs([
      {
        id: "archivo",
        label: "Archivo",
        items: [
          { type: "action", id: "file.new", label: "Nuevo…", enabled: true, accelerator: "Command+N" },
          { type: "separator" },
          { type: "role", role: "copy", label: "Copiar" },
          { type: "role", role: "bogus", label: "Invalid" },
          {
            type: "submenu",
            id: "file.recent",
            label: "Abrir reciente",
            enabled: true,
            items: [{ id: "/a.vct", label: "~/a.vct", enabled: true, checked: false }],
          },
          "not-an-object",
        ],
      },
    ]);
    expect(specs).toEqual([
      {
        id: "archivo",
        label: "Archivo",
        items: [
          { type: "action", id: "file.new", label: "Nuevo…", enabled: true, accelerator: "Command+N" },
          { type: "separator" },
          { type: "role", role: "copy", label: "Copiar" },
          {
            type: "submenu",
            id: "file.recent",
            label: "Abrir reciente",
            enabled: true,
            items: [{ id: "/a.vct", label: "~/a.vct", enabled: true, checked: false }],
          },
        ],
      },
    ]);
  });

  it("prepends Vector app menu, omits duplicate preferences accelerator, and appends macOS Window roles", () => {
    const dispatched: unknown[] = [];
    const specs: NativeMenuSpec[] = [
      {
        id: "ventana",
        label: "Ventana",
        items: [{ type: "action", id: "window.capas", label: "Capas", enabled: true, checked: true }],
      },
      {
        id: "configuracion",
        label: "Configuración",
        items: [
          {
            type: "action",
            id: "settings.preferences",
            label: "Preferencias…",
            enabled: true,
            accelerator: "Command+,",
          },
          {
            type: "submenu",
            id: "settings.colorMode",
            label: "Modo de color",
            enabled: true,
            items: [
              { id: "rgb", label: "RGB", enabled: true, checked: true },
              { id: "cmyk", label: "CMYK", enabled: true, checked: false },
            ],
          },
        ],
      },
    ];

    const template = buildMacMenuTemplate(specs, (p) => dispatched.push(p));
    expect(template.map((m) => m.label)).toEqual(["Vector", "Ventana", "Configuración"]);

    const appSub = template[0]!.submenu as Electron.MenuItemConstructorOptions[];
    expect(appSub.some((i) => i.label === "Preferencias…" && i.accelerator === "Command+,")).toBe(true);

    const winMenu = template[1]!;
    expect(winMenu.role).toBe("windowMenu");
    const winSub = winMenu.submenu as Electron.MenuItemConstructorOptions[];
    expect(winSub.some((i) => i.role === "minimize")).toBe(true);
    expect(winSub.some((i) => i.role === "togglefullscreen")).toBe(true);

    const cfgSub = template[2]!.submenu as Electron.MenuItemConstructorOptions[];
    expect(cfgSub[0]!.accelerator).toBeUndefined();

    // Clicking an action and a submenu item dispatches expected payloads.
    const clickAction = vi.fn();
    const t2 = buildMacMenuTemplate(specs, clickAction);
    const cfgSub2 = t2[2]!.submenu as Electron.MenuItemConstructorOptions[];
    cfgSub2[0]!.click?.({} as never, undefined, { triggeredByAccelerator: false } as never);
    const colorSub = cfgSub2[1]!.submenu as Electron.MenuItemConstructorOptions[];
    colorSub[1]!.click?.({} as never, undefined, {} as never);

    expect(clickAction).toHaveBeenNthCalledWith(1, {
      actionId: "settings.preferences",
      triggeredByAccelerator: false,
    });
    expect(clickAction).toHaveBeenNthCalledWith(2, {
      actionId: "settings.colorMode",
      submenuItemId: "cmyk",
      triggeredByAccelerator: false,
    });
  });
});
