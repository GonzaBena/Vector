import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { App } from "../src/App";
import { encodeDocHash, parseDocHash } from "../src/actions/file";
import type { DirEntry, DirListing } from "../src/net/api";
import { ApiError } from "../src/net/api";
import { HubError } from "../src/net/hub-client";
import { fakeStore } from "./fake-hub";

const HOME = "/home/u";

const vct = (name: string, openedBy?: "mcp" | "editor"): DirEntry => ({
  name,
  kind: "vct",
  mtimeMs: Date.now(),
  size: 1200,
  ...(openedBy ? { openedBy } : {}),
});
const dir = (name: string): DirEntry => ({ name, kind: "dir", mtimeMs: 0, size: 0 });

/** A fake `/api`: folders by absolute path. */
function fakeApi(tree: Record<string, DirEntry[]>) {
  return {
    listDir: vi.fn(async (d?: string): Promise<DirListing> => {
      const at = d ?? HOME;
      const entries = tree[at];
      if (at === "/net") throw new ApiError("NETWORK", "fetch failed");
      if (entries === undefined) throw new ApiError("FILE_NOT_FOUND", at);
      const parent = at === "/" ? null : at.slice(0, at.lastIndexOf("/")) || "/";
      return { dir: at, parent, entries };
    }),
    health: vi.fn(async () => ({ version: "0.4.2" })),
    pdfInfo: vi.fn(async () => ({ pageCount: 0, pages: [] })),
  };
}

const TREE = { [HOME]: [dir("cajas"), vct("caja.vct"), vct("a.vct", "mcp"), vct("b.vct", "editor")], [`${HOME}/cajas`]: [] };

async function setup(opts: { open?: boolean; tree?: Record<string, DirEntry[]> } = {}) {
  const { store, hub } = fakeStore();
  const api = fakeApi(opts.tree ?? TREE);
  render(<App store={store} api={api} />);
  // The home folder (for the `~` in the title) arrives first.
  await waitFor(() => expect(api.listDir).toHaveBeenCalled());
  if (opts.open) {
    await act(async () => {
      await store.open(hub.path);
    });
  }
  return { store, hub, api };
}

const key = (init: KeyboardEventInit) => fireEvent.keyDown(document.activeElement ?? document.body, init);
const dialog = (name: string) => screen.findByRole("dialog", { name });

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("save", () => {
  it("Ctrl+S that fails with FILE_CHANGED asks; Sobrescribir saves with force", async () => {
    const { store } = await setup({ open: true });
    const save = vi.spyOn(store, "save").mockRejectedValueOnce(new HubError("FILE_CHANGED")).mockResolvedValue();
    key({ key: "s", code: "KeyS", ctrlKey: true });
    const d = await dialog("El archivo cambió en disco");
    expect(within(d).getByText("caja.vct")).toBeTruthy();
    fireEvent.click(within(d).getByRole("button", { name: "Sobrescribir" }));
    await waitFor(() => expect(save).toHaveBeenLastCalledWith({ force: true }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("Guardar como to a name that exists asks; Reemplazar saves with overwrite", async () => {
    const { store } = await setup({ open: true });
    const save = vi.spyOn(store, "save").mockRejectedValueOnce(new HubError("FILE_EXISTS")).mockResolvedValue();
    key({ key: "S", code: "KeyS", ctrlKey: true, shiftKey: true });
    const d = await dialog("Guardar como");
    await within(d).findByText("cajas");
    fireEvent.change(within(d).getByLabelText("Nombre"), { target: { value: "a" } });
    fireEvent.click(within(d).getByRole("button", { name: "Guardar" }));
    const exists = await dialog("Ya existe un archivo con ese nombre");
    expect(save).toHaveBeenLastCalledWith({ saveAs: `${HOME}/a.vct` });
    fireEvent.click(within(exists).getByRole("button", { name: "Reemplazar" }));
    await waitFor(() => expect(save).toHaveBeenLastCalledWith({ saveAs: `${HOME}/a.vct`, overwrite: true }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("Elegir otro nombre goes back to Guardar como with the name", async () => {
    const { store } = await setup({ open: true });
    vi.spyOn(store, "save").mockRejectedValueOnce(new HubError("FILE_EXISTS"));
    key({ key: "S", code: "KeyS", ctrlKey: true, shiftKey: true });
    const d = await dialog("Guardar como");
    await within(d).findByText("cajas");
    fireEvent.change(within(d).getByLabelText("Nombre"), { target: { value: "a" } });
    fireEvent.click(within(d).getByRole("button", { name: "Guardar" }));
    fireEvent.click(within(await dialog("Ya existe un archivo con ese nombre")).getByRole("button", { name: "Elegir otro nombre" }));
    const again = await dialog("Guardar como");
    await within(again).findByText("cajas");
    expect((within(again).getByLabelText("Nombre") as HTMLInputElement).value).toBe("a");
  });

  it("a failed save shows the error in Spanish", async () => {
    const { store } = await setup({ open: true });
    vi.spyOn(store, "save").mockRejectedValueOnce(new HubError("WRITE_FAILED", "EACCES"));
    key({ key: "s", code: "KeyS", ctrlKey: true });
    expect(await screen.findByText(/No se pudo escribir el archivo/)).toBeTruthy();
  });
});

describe("recovery", () => {
  it("pendingRecovery shows the dialog; Descartar opens with recover false", async () => {
    const { store, hub } = await setup();
    const request = hub.request.bind(hub);
    vi.spyOn(hub, "request").mockImplementation((op: Record<string, unknown>) =>
      op.op === "open" && op.recover === undefined ? Promise.reject(new HubError("RECOVERY_AVAILABLE")) : request(op),
    );
    await act(async () => {
      await store.open(hub.path);
    });
    const d = await dialog("Hay cambios sin guardar");
    expect(within(d).getByText("caja.vct.autosave.discarded")).toBeTruthy();
    const open = vi.spyOn(store, "open");
    fireEvent.click(within(d).getByRole("button", { name: "Descartar" }));
    await waitFor(() => expect(open).toHaveBeenCalledWith(hub.path, false));
    await waitFor(() => expect(store.getSnapshot().document).not.toBeNull());
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("close", () => {
  it("Ctrl+W with unsaved changes asks; No guardar closes discarding", async () => {
    const { store, hub } = await setup({ open: true });
    act(() => hub.emit({ type: "changed", path: hub.path, version: 1, dirty: true, op: "commands", source: "editor" }));
    await waitFor(() => expect(store.getSnapshot().dirty).toBe(true));
    const close = vi.spyOn(store, "close");
    key({ key: "w", code: "KeyW", ctrlKey: true });
    const d = await dialog("¿Guardar los cambios?");
    fireEvent.click(within(d).getByRole("button", { name: "No guardar" }));
    await waitFor(() => expect(close).toHaveBeenCalledWith(true));
    await waitFor(() => expect(store.getSnapshot().path).toBeNull());
  });

  it("Ctrl+W without changes closes at once", async () => {
    const { store } = await setup({ open: true });
    key({ key: "w", code: "KeyW", ctrlKey: true });
    await waitFor(() => expect(store.getSnapshot().path).toBeNull());
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("opening another document with unsaved changes opens a new tab without closing or asking", async () => {
    const { store, hub } = await setup({ open: true });
    act(() => hub.emit({ type: "changed", path: hub.path, version: 1, dirty: true, op: "commands", source: "editor" }));
    await waitFor(() => expect(store.getSnapshot().dirty).toBe(true));
    const open = vi.spyOn(store, "open");
    const close = vi.spyOn(store, "close");
    key({ key: "o", code: "KeyO", ctrlKey: true });
    const d = await dialog("Abrir documento");
    fireEvent.doubleClick(await within(d).findByText("a.vct"));
    await waitFor(() => expect(open).toHaveBeenCalledWith(`${HOME}/a.vct`));
    await waitFor(() => expect(store.getSnapshot().tabs).toHaveLength(2));
    expect(store.getSnapshot().path).toBe(`${HOME}/a.vct`);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(close).not.toHaveBeenCalled();
  });
});

describe("open dialog", () => {
  it("marks documents open by MCP or the editor; double click on a folder lists it", async () => {
    const { api } = await setup();
    key({ key: "o", code: "KeyO", ctrlKey: true });
    const d = await dialog("Abrir documento");
    const a = await within(d).findByText("a.vct");
    expect(a.closest("li")!.textContent).toContain("en uso por IA (MCP)");
    expect(within(d).getByText("b.vct").closest("li")!.textContent).toContain("abierto");
    expect(within(d).getByText("caja.vct").closest("li")!.textContent).not.toContain("abierto");
    fireEvent.doubleClick(within(d).getByText("cajas"));
    await waitFor(() => expect(api.listDir).toHaveBeenLastCalledWith(`${HOME}/cajas`));
    await waitFor(() => expect((within(d).getByLabelText("Carpeta") as HTMLInputElement).value).toBe(`${HOME}/cajas`));
    expect(localStorage.getItem("vector.lastDir")).toBe(`${HOME}/cajas`);
  });

  it("double click on a .vct opens it and adds it to the recent list; Esc cancels", async () => {
    const { store } = await setup();
    const open = vi.spyOn(store, "open").mockResolvedValue();
    key({ key: "o", code: "KeyO", ctrlKey: true });
    let d = await dialog("Abrir documento");
    fireEvent.keyDown(d, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    key({ key: "o", code: "KeyO", ctrlKey: true });
    d = await dialog("Abrir documento");
    fireEvent.doubleClick(await within(d).findByText("caja.vct"));
    await waitFor(() => expect(open).toHaveBeenCalledWith(`${HOME}/caja.vct`));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("while a dialog is open the editor's shortcuts don't fire", async () => {
    const { store } = await setup({ open: true });
    key({ key: "o", code: "KeyO", ctrlKey: true });
    const d = await dialog("Abrir documento");
    await within(d).findByText("cajas");
    const undo = vi.spyOn(store, "undo");
    fireEvent.keyDown(d, { key: "z", code: "KeyZ", ctrlKey: true });
    fireEvent.keyDown(d, { key: "m", code: "KeyM" });
    expect(undo).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Seleccionar (V)" }).getAttribute("aria-pressed")).toBe("true");
  });
});

describe("new dialog", () => {
  it("a width of 0 disables Crear and marks the field", async () => {
    await setup();
    key({ key: "n", code: "KeyN", ctrlKey: true });
    const d = await dialog("Nuevo documento");
    const crear = within(d).getByRole("button", { name: "Crear" }) as HTMLButtonElement;
    expect(crear.disabled).toBe(false);
    const ancho = within(d).getByLabelText("Ancho");
    fireEvent.change(ancho, { target: { value: "0" } });
    expect(crear.disabled).toBe(true);
    expect(ancho.getAttribute("aria-invalid")).toBe("true");
  });

  it("Crear creates an in-RAM document with the size and color mode (no folder picker)", async () => {
    const { store } = await setup();
    const create = vi.spyOn(store, "create").mockResolvedValue();
    key({ key: "n", code: "KeyN", ctrlKey: true });
    const d = await dialog("Nuevo documento");
    expect(within(d).queryByLabelText("Carpeta")).toBeNull();
    const ancho = within(d).getByLabelText("Ancho") as HTMLInputElement;
    expect(ancho.value).toBe("297");
    expect(ancho.parentElement!.querySelector(".unit")!.textContent).toBe("mm");
    expect((within(d).getByLabelText("Alto") as HTMLInputElement).value).toBe("210");
    expect(within(d).getByRole("button", { name: "CMYK" }).getAttribute("aria-pressed")).toBe("true");
    expect((within(d).getByLabelText("Nombre") as HTMLInputElement).value).toBe("Sin título 1");
    fireEvent.change(within(d).getByLabelText("Nombre"), { target: { value: "caja-08" } });
    fireEvent.change(within(d).getByLabelText("Alto"), { target: { value: "100,5" } });
    fireEvent.click(within(d).getByRole("button", { name: "RGB" }));
    fireEvent.click(within(d).getByRole("button", { name: "Crear" }));
    await waitFor(() =>
      expect(create).toHaveBeenCalledWith({ name: "caja-08", width: 297, height: 100.5, colorMode: "rgb" }),
    );
  });

  it("sizes take units and show the number in mm on leaving the field; other letters can't be typed", async () => {
    const { store } = await setup();
    const create = vi.spyOn(store, "create").mockResolvedValue();
    key({ key: "n", code: "KeyN", ctrlKey: true });
    const d = await dialog("Nuevo documento");
    const ancho = within(d).getByLabelText("Ancho") as HTMLInputElement;
    fireEvent.change(ancho, { target: { value: "-20 cm" } });
    expect(ancho.value).toBe("20 cm");
    fireEvent.blur(ancho);
    expect(ancho.value).toBe("200");
    fireEvent.change(ancho, { target: { value: "20a" } });
    expect(ancho.value).toBe("20");
    fireEvent.change(ancho, { target: { value: "1 in" } });
    fireEvent.click(within(d).getByRole("button", { name: "Crear" }));
    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({ width: 25.4, height: 210 })));
  });

  it("picking a format fills the size; orientation and flip swap it; double click creates", async () => {
    const { store } = await setup();
    const create = vi.spyOn(store, "create").mockResolvedValue();
    key({ key: "n", code: "KeyN", ctrlKey: true });
    const d = await dialog("Nuevo documento");
    fireEvent.click(within(d).getByRole("button", { name: /^A3 vertical/ }));
    expect((within(d).getByLabelText("Ancho") as HTMLInputElement).value).toBe("297");
    expect((within(d).getByLabelText("Alto") as HTMLInputElement).value).toBe("420");
    expect(within(d).getByRole("button", { name: "Vertical" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(within(d).getByRole("button", { name: "Horizontal" }));
    expect((within(d).getByLabelText("Ancho") as HTMLInputElement).value).toBe("420");
    fireEvent.click(within(d).getByRole("tab", { name: "Packaging" }));
    fireEvent.doubleClick(within(d).getByRole("button", { name: /^Sticker/ }));
    await waitFor(() =>
      expect(create).toHaveBeenCalledWith({ name: "Sin título 1", width: 80, height: 60, colorMode: "cmyk" }),
    );
  });

  it("Pantalla formats show px, convert to mm at 96 ppi and suggest RGB until the user picks a mode", async () => {
    await setup();
    key({ key: "n", code: "KeyN", ctrlKey: true });
    const d = await dialog("Nuevo documento");
    fireEvent.click(within(d).getByRole("tab", { name: "Pantalla" }));
    fireEvent.click(within(d).getByRole("button", { name: /^Full HD/ }));
    expect(d.textContent).toContain("1920 × 1080 px");
    expect((within(d).getByLabelText("Ancho") as HTMLInputElement).value).toBe("508");
    expect((within(d).getByLabelText("Alto") as HTMLInputElement).value).toBe("285,75");
    expect(within(d).getByRole("button", { name: "RGB" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(within(d).getByRole("button", { name: "CMYK" }));
    fireEvent.click(within(d).getByRole("button", { name: /^Full HD/ }));
    expect(within(d).getByRole("button", { name: "CMYK" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("Crear sends the bleed only when there is one; the lock evens the sides", async () => {
    const { store } = await setup();
    const create = vi.spyOn(store, "create").mockResolvedValue();
    key({ key: "n", code: "KeyN", ctrlKey: true });
    const d = await dialog("Nuevo documento");
    const side = (n: string) => within(d).getByLabelText(`Sangrado ${n}`) as HTMLInputElement;
    fireEvent.change(side("arriba"), { target: { value: "3" } });
    expect(side("izquierda").value).toBe("3");
    fireEvent.click(within(d).getByRole("button", { name: "Sangrado uniforme" }));
    fireEvent.change(side("izquierda"), { target: { value: "1,5" } });
    fireEvent.click(within(d).getByRole("button", { name: "Crear" }));
    await waitFor(() =>
      expect(create).toHaveBeenCalledWith({
        name: "Sin título 1",
        width: 297,
        height: 210,
        colorMode: "cmyk",
        bleed: { top: 3, right: 3, bottom: 3, left: 1.5 },
      }),
    );
  });

  it("Crear sends the artboard layout: grid by default, row or column on request, none for one", async () => {
    const { store } = await setup();
    const create = vi.spyOn(store, "create").mockResolvedValue();
    key({ key: "n", code: "KeyN", ctrlKey: true });
    const d = await dialog("Nuevo documento");
    const more = () => fireEvent.click(within(d).getByRole("button", { name: "Más mesas" }));
    more(); more(); more();
    expect(within(d).getByLabelText("Cantidad de mesas").textContent).toBe("4");
    expect(d.textContent).toContain("2 columnas × 2 filas");
    fireEvent.click(within(d).getByRole("button", { name: "Fila" }));
    expect(d.textContent).toContain("4 columnas × 1 fila");
    fireEvent.click(within(d).getByRole("button", { name: "Columna" }));
    fireEvent.change(within(d).getByLabelText("Separación (mm)"), { target: { value: "10" } });
    fireEvent.click(within(d).getByRole("button", { name: "Crear" }));
    await waitFor(() =>
      expect(create).toHaveBeenCalledWith(expect.objectContaining({ artboards: { count: 4, columns: 1, gap: 10 } })),
    );
  });

  it("searching filters formats across categories and shows an empty state", async () => {
    await setup();
    key({ key: "n", code: "KeyN", ctrlKey: true });
    const d = await dialog("Nuevo documento");
    fireEvent.change(within(d).getByLabelText("Buscar formato"), { target: { value: "200×200" } });
    expect(within(d).getByRole("button", { name: /^Cuadrado/ })).toBeTruthy();
    expect(within(d).queryByRole("button", { name: /^A4 vertical/ })).toBeNull();
    fireEvent.change(within(d).getByLabelText("Buscar formato"), { target: { value: "zzz" } });
    expect(d.textContent).toContain("Sin resultados");
  });

  it("Abrir archivo existente… switches to the Open dialog", async () => {
    await setup();
    key({ key: "n", code: "KeyN", ctrlKey: true });
    const d = await dialog("Nuevo documento");
    fireEvent.click(within(d).getByRole("button", { name: "Abrir archivo existente…" }));
    expect(await dialog("Abrir documento")).toBeTruthy();
  });

  it("an empty or invalid name disables Crear", async () => {
    await setup();
    key({ key: "n", code: "KeyN", ctrlKey: true });
    const d = await dialog("Nuevo documento");
    fireEvent.change(within(d).getByLabelText("Nombre"), { target: { value: "   " } });
    expect((within(d).getByRole("button", { name: "Crear" }) as HTMLButtonElement).disabled).toBe(true);
    expect(within(d).getByLabelText("Nombre").getAttribute("aria-invalid")).toBe("true");
  });
});

describe("recent documents", () => {
  it("a recent that no longer exists is reported and removed", async () => {
    localStorage.setItem("vector.recent", JSON.stringify([`${HOME}/ya-no.vct`, `${HOME}/caja.vct`]));
    const { store } = await setup();
    const open = vi.spyOn(store, "open");
    const empty = screen.getByRole("list", { name: "Recientes" });
    fireEvent.click(within(empty).getByRole("button", { name: /ya-no\.vct/ }));
    expect(await screen.findByText(/ya-no\.vct.*ya no existe/)).toBeTruthy();
    expect(JSON.parse(localStorage.getItem("vector.recent")!)).toEqual([`${HOME}/caja.vct`]);
    expect(open).not.toHaveBeenCalled();
  });

  it("opening a document puts it first in vector.recent (at most 8)", async () => {
    localStorage.setItem("vector.recent", JSON.stringify(Array.from({ length: 8 }, (_, i) => `/x/${i}.vct`)));
    const { store } = await setup();
    key({ key: "o", code: "KeyO", ctrlKey: true });
    const d = await dialog("Abrir documento");
    fireEvent.doubleClick(await within(d).findByText("caja.vct"));
    await waitFor(() => expect(store.getSnapshot().document).not.toBeNull());
    const recent = JSON.parse(localStorage.getItem("vector.recent")!) as string[];
    expect(recent).toHaveLength(8);
    expect(recent[0]).toBe(`${HOME}/caja.vct`);
  });
});

describe("menu bar", () => {
  it("Alt+A opens Archivo; arrows move, Enter runs, Esc closes", async () => {
    await setup();
    key({ key: "a", code: "KeyA", altKey: true });
    expect(screen.getByRole("menu", { name: "Archivo" })).toBeTruthy();
    expect(document.activeElement!.textContent).toContain("Nuevo…");
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement!.textContent).toContain("Abrir…");
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    expect(screen.getByRole("menu", { name: "Editar" })).toBeTruthy();
    fireEvent.keyDown(document.activeElement!, { key: "ArrowLeft" });
    expect(screen.getByRole("menu", { name: "Archivo" })).toBeTruthy();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    key({ key: "a", code: "KeyA", altKey: true });
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    fireEvent.keyDown(document.activeElement!, { key: "Enter" });
    expect(await dialog("Abrir documento")).toBeTruthy();
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("Archivo has the design's separators", async () => {
    await setup();
    fireEvent.click(screen.getByRole("button", { name: "Archivo" }));
    const menu = screen.getByRole("menu", { name: "Archivo" });
    const seq = Array.from(menu.children).map((c) => (c.getAttribute("role") === "separator" ? "|" : c.textContent!.split(/Ctrl|▸/)[0]));
    expect(seq).toEqual([
      "Nuevo…",
      "Abrir…",
      "Abrir reciente",
      "|",
      "Guardar",
      "Guardar como…",
      "Guardar como plantilla…",
      "|",
      "Importar…",
      "Exportar…",
      "|",
      "Cerrar documento",
    ]);
  });

  it("shows the document's name, unsaved mark and folder with ~; the tab title follows", async () => {
    const { hub } = await setup({ open: true });
    const bar = screen.getByRole("banner");
    expect(bar.textContent).toContain("caja.vct");
    expect(bar.textContent).not.toContain("sin guardar");
    expect(document.title).toBe("caja.vct — Vector");
    act(() => hub.emit({ type: "changed", path: hub.path, version: 1, dirty: true, op: "commands", source: "editor" }));
    await waitFor(() => expect(bar.textContent).toContain("sin guardar"));
    expect(document.title).toBe("• caja.vct — Vector");
  });
});

describe("help", () => {
  it("Acerca de Vector shows the server's version", async () => {
    await setup();
    fireEvent.click(screen.getByRole("button", { name: "Ayuda" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Acerca de Vector/ }));
    const d = await dialog("Acerca de Vector");
    expect(await within(d).findByText(/0\.4\.2/)).toBeTruthy();
  });

  it("Atajos de teclado lists the registry's shortcuts", async () => {
    await setup();
    fireEvent.click(screen.getByRole("button", { name: "Ayuda" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Atajos de teclado/ }));
    const d = await dialog("Atajos de teclado");
    const row = within(d).getByText("Guardar como…").closest("tr")!;
    expect(row.textContent).toContain("Ctrl+Shift+S");
    expect(within(d).getByText("Rectángulo").closest("tr")!.textContent).toContain("M");
  });
});

describe("paths", () => {
  it("abbreviates the home folder with ~", async () => {
    const { tildePath } = await import("../src/actions/file");
    expect(tildePath("/home/u/Funko/cajas", "/home/u")).toBe("~/Funko/cajas");
    expect(tildePath("/home/u", "/home/u")).toBe("~");
    expect(tildePath("/home/uu/x", "/home/u")).toBe("/home/uu/x");
    expect(tildePath("/tmp/x", null)).toBe("/tmp/x");
  });
});

describe("submenus", () => {
  it("Abrir reciente lists the recent documents with ~; picking one opens it", async () => {
    localStorage.setItem("vector.recent", JSON.stringify([`${HOME}/caja.vct`]));
    const { store, api } = await setup();
    await waitFor(() => expect(api.listDir).toHaveBeenCalledTimes(1));
    const open = vi.spyOn(store, "open").mockResolvedValue();
    fireEvent.click(screen.getByRole("button", { name: "Archivo" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Abrir reciente/ }));
    const sub = screen.getByRole("menu", { name: "Abrir reciente" });
    fireEvent.click(within(sub).getByRole("menuitem", { name: "~/caja.vct" }));
    await waitFor(() => expect(open).toHaveBeenCalledWith(`${HOME}/caja.vct`));
  });

  it("Configuración › Modo de color asks like the panel, then converts", async () => {
    const { store } = await setup({ open: true });
    const exec = vi.spyOn(store, "exec").mockResolvedValue();
    fireEvent.click(screen.getByRole("button", { name: "Configuración" }));
    const item = screen.getByRole("menuitem", { name: /Modo de color/ });
    expect(item.textContent).toContain("RGB ▸");
    fireEvent.keyDown(item, { key: "ArrowRight" });
    const sub = screen.getByRole("menu", { name: "Modo de color" });
    expect(document.activeElement!.textContent).toContain("RGB");
    fireEvent.click(within(sub).getByRole("menuitem", { name: /CMYK/ }));
    const d = await dialog("Cambiar el modo de color a CMYK");
    expect(d.textContent).toContain("Podés deshacer el cambio con Ctrl+Z");
    fireEvent.click(within(d).getByRole("button", { name: "Convertir" }));
    await waitFor(() => expect(exec).toHaveBeenCalledWith([expect.objectContaining({})], "Modo de color"));
  });
});

const makeDirty = async (store: { getSnapshot(): { dirty: boolean } }, hub: { path: string; emit(e: never): void }) => {
  act(() => hub.emit({ type: "changed", path: hub.path, version: 1, dirty: true, op: "commands", source: "editor" } as never));
  await waitFor(() => expect(store.getSnapshot().dirty).toBe(true));
};

describe("review fixes", () => {
  it("switching from a clean document opens the new one without closing the old one", async () => {
    const { store } = await setup({ open: true });
    const close = vi.spyOn(store, "close");
    const open = vi.spyOn(store, "open");
    key({ key: "o", code: "KeyO", ctrlKey: true });
    fireEvent.doubleClick(await within(await dialog("Abrir documento")).findByText("a.vct"));
    await waitFor(() => expect(open).toHaveBeenCalledWith(`${HOME}/a.vct`));
    await waitFor(() => expect(store.getSnapshot().path).toBe(`${HOME}/a.vct`));
    expect(close).not.toHaveBeenCalled();
  });

  it("dirty + Ctrl+W + Guardar saves and closes the tab", async () => {
    const { store, hub } = await setup({ open: true });
    await makeDirty(store, hub);
    const calls: string[] = [];
    vi.spyOn(store, "save").mockImplementation(async () => void calls.push("save"));
    const close = vi.spyOn(store, "close").mockImplementation(async () => void calls.push("close"));
    key({ key: "w", code: "KeyW", ctrlKey: true });
    fireEvent.click(within(await dialog("¿Guardar los cambios?")).getByRole("button", { name: "Guardar" }));
    await waitFor(() => expect(calls).toEqual(["save", "close"]));
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("a network failure listing a recent's folder shows Spanish text, no raw code", async () => {
    localStorage.setItem("vector.recent", JSON.stringify(["/net/x.vct"]));
    await setup();
    fireEvent.click(within(screen.getByRole("list", { name: "Recientes" })).getByRole("button", { name: /x\.vct/ }));
    const alert = await screen.findByText(/No hay conexión con el servidor/);
    const text = alert.closest(".toasts")!.textContent!;
    expect(text).not.toContain("HUB_UNKNOWN");
    expect(text).not.toContain("NETWORK");
  });

  it("the top bar's Deshacer sends undo", async () => {
    const { store, hub } = await setup({ open: true });
    await makeDirty(store, hub);
    const undo = vi.spyOn(store, "undo").mockResolvedValue();
    const button = screen.getByRole("button", { name: "Deshacer" }) as HTMLButtonElement;
    await waitFor(() => expect(button.disabled).toBe(false));
    fireEvent.click(button);
    await waitFor(() => expect(undo).toHaveBeenCalledTimes(1));
    expect((screen.getByRole("button", { name: "Rehacer" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("Esc does not dismiss the recovery dialog", async () => {
    const { store, hub } = await setup();
    const request = hub.request.bind(hub);
    vi.spyOn(hub, "request").mockImplementation((op: Record<string, unknown>) =>
      op.op === "open" && op.recover === undefined ? Promise.reject(new HubError("RECOVERY_AVAILABLE")) : request(op),
    );
    await act(async () => {
      await store.open(hub.path);
    });
    const d = await dialog("Hay cambios sin guardar");
    fireEvent.keyDown(d, { key: "Escape" });
    expect(screen.getByRole("dialog", { name: "Hay cambios sin guardar" })).toBeTruthy();
  });

  it("a save still succeeds when storage throws", async () => {
    const { store } = await setup({ open: true });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    const save = vi.spyOn(store, "save").mockResolvedValue();
    const { FileFlows } = await import("../src/actions/file");
    const flows = new FileFlows(store, fakeApi(TREE));
    await expect(flows.save()).resolves.toBeUndefined();
    expect(save).toHaveBeenCalled();
    expect(flows.getSnapshot().recent[0]).toBe(store.getSnapshot().path);
  });

  it("an MCP close while the unsaved close dialog is up drops the dialog cleanly", async () => {
    const { store, hub } = await setup({ open: true });
    await makeDirty(store, hub);
    key({ key: "w", code: "KeyW", ctrlKey: true });
    await dialog("¿Guardar los cambios?");
    act(() => hub.emit({ type: "closed", path: hub.path }));
    await waitFor(() => expect(store.getSnapshot().path).toBeNull());
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("Ctrl+S during a save in flight sends no second save", async () => {
    const { store } = await setup({ open: true });
    let finish!: () => void;
    const save = vi.spyOn(store, "save").mockImplementation(() => new Promise<void>((r) => (finish = r)));
    key({ key: "s", code: "KeyS", ctrlKey: true });
    key({ key: "s", code: "KeyS", ctrlKey: true });
    expect(save).toHaveBeenCalledTimes(1);
    await act(async () => finish());
  });

  it("asks before unloading the page only while there are unsaved changes", async () => {
    const { store, hub } = await setup({ open: true });
    const unload = () => {
      const e = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(e);
      return e.defaultPrevented;
    };
    expect(unload()).toBe(false);
    await makeDirty(store, hub);
    expect(unload()).toBe(true);
  });
});

describe("templates (.vctt)", () => {
  it("handles .vctt helpers cleanly", async () => {
    const { isTemplatePath, stem, vctName, vcttName } = await import("../src/actions/file");
    expect(isTemplatePath("/a/base.vctt")).toBe(true);
    expect(isTemplatePath("/a/caja.vct")).toBe(false);
    expect(vctName("caja")).toBe("caja.vct");
    expect(vctName("base.vctt")).toBe("base.vctt");
    expect(vcttName("base")).toBe("base.vctt");
    expect(vcttName("base.vct")).toBe("base.vctt");
    expect(stem("base.vctt")).toBe("base");
  });

  it("Abrir on a .vctt defaults to creating a new document from template, with explicit Editar plantilla", async () => {
    const { store } = await setup({
      tree: {
        [HOME]: [{ name: "funko.vctt", kind: "vctt", mtimeMs: 1, size: 100 }],
      },
    });
    const open = vi.spyOn(store, "open").mockResolvedValue();

    key({ key: "o", code: "KeyO", ctrlKey: true });
    const d = await dialog("Abrir documento");
    const row = await within(d).findByText("funko.vctt");
    fireEvent.click(row);
    expect(within(d).getByRole("button", { name: "Usar plantilla…" })).toBeTruthy();
    expect(within(d).getByRole("button", { name: "Editar plantilla" })).toBeTruthy();

    // Primary button switches to Nuevo documento prefilled with the template.
    fireEvent.click(within(d).getByRole("button", { name: "Usar plantilla…" }));
    const nd = await dialog("Nuevo documento");
    expect(nd.textContent).toContain("Desde plantilla: funko.vctt");
    expect(open).not.toHaveBeenCalled();

    // Closing Nuevo and picking Editar plantilla opens the .vctt directly.
    fireEvent.click(within(nd).getByRole("button", { name: "Cancelar" }));
    key({ key: "o", code: "KeyO", ctrlKey: true });
    const d2 = await dialog("Abrir documento");
    fireEvent.click(await within(d2).findByText("funko.vctt"));
    fireEvent.click(within(d2).getByRole("button", { name: "Editar plantilla" }));
    await waitFor(() => expect(open).toHaveBeenCalledWith(`${HOME}/funko.vctt`));
  });

  it("Archivo › Guardar como plantilla… saves a .vctt copy without changing the open document", async () => {
    const { store } = await setup({ open: true });
    const save = vi.spyOn(store, "save").mockResolvedValue();
    fireEvent.click(screen.getByRole("button", { name: "Archivo" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Guardar como plantilla/ }));
    const d = await dialog("Guardar como plantilla");
    const input = within(d).getByLabelText("Nombre");
    fireEvent.change(input, { target: { value: "mi-plantilla" } });
    fireEvent.click(within(d).getByRole("button", { name: "Guardar plantilla" }));
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith({ saveAs: `${HOME}/mi-plantilla.vctt`, copy: true }),
    );
  });
});

describe("URL hash document persistence", () => {
  it("encodes and parses .vct and .vctt paths with spaces and accents, rejecting invalid hashes", () => {
    const p = "/home/u/Mis diseños/caja #1.vct";
    const hash = encodeDocHash(p);
    expect(hash).toBe("#/home/u/Mis%20dise%C3%B1os/caja%20%231.vct");
    expect(parseDocHash(hash)).toBe(p);
    expect(parseDocHash("#/home/u/base.vctt")).toBe("/home/u/base.vctt");
    expect(parseDocHash("")).toBeNull();
    expect(parseDocHash("#")).toBeNull();
    expect(parseDocHash("#/home/u/not-vector.png")).toBeNull();
    expect(parseDocHash("#relative/caja.vct")).toBeNull();
    expect(parseDocHash("#/home/u/%E0%A4%A.vct")).toBeNull();
  });

  it("writes the open document path to location.hash and clears it when closed", async () => {
    const { store, hub } = await setup({ open: true });
    expect(window.location.hash).toBe(encodeDocHash(hub.path));
    await act(async () => {
      await store.close();
    });
    expect(window.location.hash).toBe("");
  });

  it("reopens the document from location.hash on reload", async () => {
    const { store, hub } = fakeStore();
    const api = fakeApi(TREE);
    window.history.replaceState(null, "", `${window.location.pathname}${encodeDocHash(hub.path)}`);
    render(<App store={store} api={api} />);
    await waitFor(() => expect(store.getSnapshot().path).toBe(hub.path));
    expect(window.location.hash).toBe(encodeDocHash(hub.path));
  });

  it("clears a stale hash when opening from location.hash fails", async () => {
    const { store } = fakeStore();
    const api = fakeApi(TREE);
    vi.spyOn(store, "open").mockRejectedValueOnce(new HubError("FILE_NOT_FOUND"));
    window.history.replaceState(null, "", `${window.location.pathname}${encodeDocHash("/home/u/borrado.vct")}`);
    render(<App store={store} api={api} />);
    await waitFor(() => expect(window.location.hash).toBe(""));
  });

  it("opens a new path when the user changes location.hash", async () => {
    const { store } = await setup({ open: true });
    const open = vi.spyOn(store, "open").mockResolvedValue();
    window.history.replaceState(null, "", `${window.location.pathname}${encodeDocHash("/home/u/otro.vct")}`);
    fireEvent(window, new HashChangeEvent("hashchange"));
    await waitFor(() => expect(open).toHaveBeenCalledWith("/home/u/otro.vct"));
  });
});

describe("in-RAM documents and multi-tab bar", () => {
  it("creating a new document creates an unsaved in-RAM tab above the ruler and asks before closing even when unedited", async () => {
    const { store } = await setup();
    key({ key: "n", code: "KeyN", ctrlKey: true });
    const d = await dialog("Nuevo documento");
    fireEvent.click(within(d).getByRole("button", { name: "Crear" }));

    await waitFor(() => expect(store.getSnapshot().document).not.toBeNull());
    expect(store.getSnapshot().persisted).toBe(false);
    expect(store.getSnapshot().dirty).toBe(true);
    expect(window.location.hash).toBe("");
    expect(document.title).toContain("Sin título 1");
    expect(document.title).toContain("sin guardar");

    // Tab bar renders with the untitled tab, unsaved dot, and `+` button.
    const tablist = screen.getByRole("tablist", { name: "Documentos abiertos" });
    const tab = within(tablist).getByRole("tab", { name: /Sin título 1/ });
    expect(tab.getAttribute("aria-selected")).toBe("true");
    expect(within(tab).getByLabelText("Sin guardar")).toBeTruthy();

    // Trying to close immediately (without editing) prompts "¿Guardar antes de cerrar?".
    fireEvent.click(within(tab).getByRole("button", { name: "Cerrar Sin título 1" }));
    const ask = await dialog("¿Guardar antes de cerrar?");
    expect(ask.textContent).toContain("todavía no fue guardado en disco");
    fireEvent.click(within(ask).getByRole("button", { name: "No guardar" }));
    await waitFor(() => expect(store.getSnapshot().tabs).toHaveLength(0));
    expect(store.getSnapshot().path).toBeNull();
  });

  it("closing an in-RAM document with Guardar… chains SaveAsDialog and closes the tab after saving", async () => {
    const { store } = await setup();
    key({ key: "n", code: "KeyN", ctrlKey: true });
    fireEvent.click(within(await dialog("Nuevo documento")).getByRole("button", { name: "Crear" }));
    await waitFor(() => expect(store.getSnapshot().persisted).toBe(false));

    // Ctrl+W -> Guardar… -> Guardar como -> Guardar -> saves to disk and closes the tab.
    key({ key: "w", code: "KeyW", ctrlKey: true });
    const ask = await dialog("¿Guardar antes de cerrar?");
    fireEvent.click(within(ask).getByRole("button", { name: "Guardar…" }));
    const saveAs = await dialog("Guardar como");
    await within(saveAs).findByText("cajas");
    fireEvent.change(within(saveAs).getByLabelText("Nombre"), { target: { value: "mi-diseno" } });
    fireEvent.click(within(saveAs).getByRole("button", { name: "Guardar" }));

    await waitFor(() => expect(store.getSnapshot().tabs).toHaveLength(0));
    const recent = JSON.parse(localStorage.getItem("vector.recent")!) as string[];
    expect(recent[0]).toBe(`${HOME}/mi-diseno.vct`);
  });

  it("Ctrl+S on an in-RAM document opens Guardar como and promotes the tab to disk", async () => {
    const { store } = await setup();
    key({ key: "n", code: "KeyN", ctrlKey: true });
    fireEvent.click(within(await dialog("Nuevo documento")).getByRole("button", { name: "Crear" }));
    await waitFor(() => expect(store.getSnapshot().persisted).toBe(false));
    const tabId = store.getSnapshot().activeTabId;

    key({ key: "s", code: "KeyS", ctrlKey: true });
    const saveAs = await dialog("Guardar como");
    await within(saveAs).findByText("cajas");
    fireEvent.change(within(saveAs).getByLabelText("Nombre"), { target: { value: "nuevo-guardado" } });
    fireEvent.click(within(saveAs).getByRole("button", { name: "Guardar" }));

    await waitFor(() => expect(store.getSnapshot().path).toBe(`${HOME}/nuevo-guardado.vct`));
    expect(store.getSnapshot().activeTabId).toBe(tabId);
    expect(store.getSnapshot().persisted).toBe(true);
    expect(store.getSnapshot().dirty).toBe(false);
    expect(window.location.hash).toBe(encodeDocHash(`${HOME}/nuevo-guardado.vct`));
  });

  it("supports switching between multiple open tabs, middle-click close, + button, and beforeunload across tabs", async () => {
    const { store, hub } = await setup({ open: true });
    // Open a second file via Abrir…
    key({ key: "o", code: "KeyO", ctrlKey: true });
    fireEvent.doubleClick(await within(await dialog("Abrir documento")).findByText("a.vct"));
    await waitFor(() => expect(store.getSnapshot().tabs).toHaveLength(2));

    // Create a third in-RAM tab via the `+` button on the tab bar.
    const tablist = screen.getByRole("tablist", { name: "Documentos abiertos" });
    fireEvent.click(within(tablist).getByRole("button", { name: "Nuevo documento" }));
    fireEvent.click(within(await dialog("Nuevo documento")).getByRole("button", { name: "Crear" }));
    await waitFor(() => expect(store.getSnapshot().tabs).toHaveLength(3));

    // Switch to the clean first tab (`caja.vct`): beforeunload must STILL warn because the 3rd tab is unsaved in RAM!
    const tabCaja = within(tablist).getByRole("tab", { name: /caja\.vct/ });
    fireEvent.click(tabCaja);
    await waitFor(() => expect(store.getSnapshot().path).toBe(hub.path));
    const unload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);

    // Middle-click on clean inactive tab `a.vct` closes it directly without switching away from `caja.vct`.
    const tabA = within(tablist).getByRole("tab", { name: /^a\.vct/ });
    fireEvent(tabA, new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 }));
    await waitFor(() => expect(store.getSnapshot().tabs).toHaveLength(2));
    expect(store.getSnapshot().path).toBe(hub.path);
  });
});
