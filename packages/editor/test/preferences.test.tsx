import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDocument, createRect } from "@vector/core";
import { App } from "../src/App";
import type { FileApi, ServerInfo } from "../src/net/api";
import { PREFS_KEY } from "../src/view/preferences";
import { FakeDocStore } from "./fake-doc-store";
import { idleApi } from "./fake-hub";

afterEach(() => {
  cleanup();
  localStorage.removeItem(PREFS_KEY);
});

const sampleInfo: ServerInfo = {
  version: "0.1.0",
  port: 7431,
  pid: 4242,
  hubFile: "/run/user/1000/vector/hub.json",
  openDocuments: [{ path: "/home/u/caja.vct", dirty: true, openedBy: "editor" }],
  mcpClients: 1,
  editorClients: 1,
};

function renderWithDoc(api: FileApi = { ...idleApi, serverInfo: vi.fn(async () => sampleInfo) }) {
  const doc = createDocument({ name: "Caja", width: 200, height: 150, colorMode: "rgb" });
  const r = createRect({ width: 20, height: 10 });
  doc.layers[0]!.children.push(r);
  const store = new FakeDocStore(doc);
  render(<App store={store as never} api={api} />);
  return { store, doc, r, api };
}

describe("Preferences and Settings dialogs (Plan 3c Task 5)", () => {
  it("opens Preferences via Ctrl+, changes nudge/grid, persists to localStorage, and restores defaults", async () => {
    const { store } = renderWithDoc();
    // Open via Ctrl+,
    fireEvent.keyDown(window, { key: ",", ctrlKey: true });
    const dialog = screen.getByRole("dialog", { name: "Preferencias" });

    const nudge = within(dialog).getByLabelText("Paso de flechas") as HTMLInputElement;
    const grid = within(dialog).getByLabelText("Tamaño de cuadrícula") as HTMLInputElement;
    expect(nudge.value).toBe("0,5");
    expect(grid.value).toBe("5");

    fireEvent.change(nudge, { target: { value: "2" } });
    fireEvent.blur(nudge);
    fireEvent.change(grid, { target: { value: "10" } });
    fireEvent.blur(grid);

    const stored = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}");
    expect(stored.nudgeMm).toBe(2);
    expect(stored.gridMm).toBe(10);

    fireEvent.click(within(dialog).getByRole("button", { name: "Cerrar" }));
    expect(screen.queryByRole("dialog")).toBeNull();

    // Select all and nudge right: uses the new 2 mm step!
    fireEvent.keyDown(window, { key: "a", ctrlKey: true });
    fireEvent.keyDown(window, { key: "ArrowRight" });
    await waitFor(() => expect(store.execs.length).toBe(1));
    expect(store.execs[0]!.commands).toEqual([
      expect.objectContaining({ type: "updateNode", patch: expect.objectContaining({ transform: expect.objectContaining({ x: 2 }) }) }),
    ]);

    // Reopen and restore defaults
    fireEvent.keyDown(window, { key: ",", ctrlKey: true });
    const dialog2 = screen.getByRole("dialog", { name: "Preferencias" });
    fireEvent.click(within(dialog2).getByRole("button", { name: "Restaurar valores" }));
    expect((within(dialog2).getByLabelText("Paso de flechas") as HTMLInputElement).value).toBe("0,5");
    expect((within(dialog2).getByLabelText("Tamaño de cuadrícula") as HTMLInputElement).value).toBe("5");
  });

  it("Configuración menu has all 7 enabled items and zero 3c tags", () => {
    renderWithDoc();
    fireEvent.click(screen.getByRole("button", { name: "Configuración" }));
    const menu = screen.getByRole("menu", { name: "Configuración" });
    const items = within(menu).getAllByRole("menuitem") as HTMLButtonElement[];
    expect(items.map((i) => i.textContent)).toEqual([
      "Preferencias…Ctrl+,",
      "Agente / Terminal…",
      "Atajos de teclado…",
      "Modo de colorRGB ▸",
      "Servidor…",
      "Nube…",
      "IA (MCP)…",
    ]);
    for (const item of items) {
      expect(item.disabled).toBe(false);
      expect(item.textContent).not.toContain("3c");
    }
  });

  it("ServerDialog and IA (MCP) dialog display live server info and active MCP documents", async () => {
    renderWithDoc();
    fireEvent.click(screen.getByRole("button", { name: "Configuración" }));
    fireEvent.click(within(screen.getByRole("menu", { name: "Configuración" })).getByRole("menuitem", { name: /Servidor/ }));
    const srv = screen.getByRole("dialog", { name: "Servidor" });
    await waitFor(() => expect(srv.textContent).toContain("7431"));
    expect(srv.textContent).toContain("caja.vct");
    expect(srv.textContent).toContain("4242");
    fireEvent.click(within(srv).getByRole("button", { name: "Cerrar" }));

    fireEvent.click(screen.getByRole("button", { name: "Configuración" }));
    fireEvent.click(within(screen.getByRole("menu", { name: "Configuración" })).getByRole("menuitem", { name: /IA \(MCP\)/ }));
    const mcp = screen.getByRole("dialog", { name: "IA (MCP)" });
    await waitFor(() => expect(mcp.textContent).toContain("Conectado"));
    expect(mcp.textContent).toContain("vector-mcp");
  });

  it("ShortcutsDialog filters shortcuts by search query and category tabs", () => {
    renderWithDoc();
    fireEvent.click(screen.getByRole("button", { name: "Configuración" }));
    fireEvent.click(within(screen.getByRole("menu", { name: "Configuración" })).getByRole("menuitem", { name: /Atajos de teclado/ }));
    const dlg = screen.getByRole("dialog", { name: "Atajos de teclado" });

    // Filter by category tab "Herramientas"
    fireEvent.click(within(dlg).getByRole("tab", { name: "Herramientas" }));
    expect(within(dlg).getByText("Rectángulo")).toBeTruthy();
    expect(within(dlg).queryByText("Guardar como…")).toBeNull();

    // Back to "Todas" and filter by search query
    fireEvent.click(within(dlg).getByRole("tab", { name: "Todas" }));
    const search = within(dlg).getByLabelText("Buscar atajos");
    fireEvent.change(search, { target: { value: "Pluma" } });
    expect(within(dlg).getByText("Pluma")).toBeTruthy();
    expect(within(dlg).queryByText("Guardar como…")).toBeNull();

    // Non-matching query shows empty message
    fireEvent.change(search, { target: { value: "zzzz-inexistente" } });
    expect(dlg.textContent).toContain("No hay atajos que coincidan");
  });
});
