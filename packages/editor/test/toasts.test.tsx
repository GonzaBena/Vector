import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { App } from "../src/App";
import { formatBytes } from "../src/ui/Toasts";
import { fakeStore, idleApi } from "./fake-hub";

afterEach(cleanup);

async function setup() {
  const { hub, store } = fakeStore();
  render(<App store={store} api={idleApi} />);
  await act(async () => {
    hub.setStatus("open");
    await store.open(hub.path);
  });
  return { hub, store };
}

describe("Toasts and status bar", () => {
  it("the status bar shows the connection and the last autosave", async () => {
    const { hub } = await setup();
    const footer = screen.getByRole("contentinfo");
    expect(footer.textContent).toContain(`Servidor 127.0.0.1:${location.port}`);
    expect(footer.textContent).not.toContain("Autoguardado");

    await act(async () => hub.emit({ type: "changed", path: hub.path, version: 1, dirty: true, op: "commands", source: "editor" }));
    expect(footer.textContent).not.toContain("Autoguardado"); // edited, not written yet
    act(() => hub.emit({ type: "autosaved", path: hub.path, version: 1 }));
    expect(footer.textContent).toMatch(/Autoguardado \d\d:\d\d/);

    act(() => hub.setStatus("closed"));
    expect(footer.textContent).toContain("Sin conexión · reintentando");
    expect(screen.getByRole("alert").textContent).toContain("Se perdió la conexión con el servidor");
  });

  it("an autosave that could not be written shows a warning and does not count as saved", async () => {
    const { hub } = await setup();
    act(() => hub.emit({ type: "autosaved", path: hub.path, version: 1, warning: "disco lleno" }));
    expect(screen.getByText(/disco lleno/)).toBeTruthy();
    expect(screen.getByRole("contentinfo").textContent).not.toContain("Autoguardado");
  });

  it("an AI edit shows a toast with Deshacer and fills the top bar's pill (generic or named client)", async () => {
    const { hub } = await setup();
    expect(document.querySelector(".ai-pill")).toBeNull();
    await act(async () =>
      hub.emit({ type: "changed", path: hub.path, version: 1, dirty: true, op: "commands", label: "Agregar badge #07", source: "mcp" }),
    );
    const toast = screen.getByRole("status");
    expect(toast.textContent).toContain("IA (MCP) editó «Agregar badge #07»");
    expect(document.querySelector(".ai-pill")?.textContent).toBe("IA (MCP) editó «Agregar badge #07» · Ctrl+Z deshace");

    await act(async () => fireEvent.click(within(toast).getByRole("button", { name: "Deshacer" })));
    expect(hub.requests.at(-2)).toEqual({ op: "undo", path: hub.path });
    expect(screen.queryByRole("status")).toBeNull(); // dismissed

    await act(async () =>
      hub.emit({
        type: "changed",
        path: hub.path,
        version: 2,
        dirty: true,
        op: "commands",
        label: "Alinear texto",
        source: "mcp",
        clientName: "Antigravity",
      }),
    );
    expect(screen.getByRole("status").textContent).toContain("Antigravity editó «Alinear texto»");
    expect(document.querySelector(".ai-pill")?.textContent).toBe("Antigravity editó «Alinear texto» · Ctrl+Z deshace");
  });

  it("a close by someone else says so", async () => {
    const { hub } = await setup();
    await act(async () => hub.emit({ type: "closed", path: hub.path }));
    expect(screen.getByRole("status").textContent).toBe("Se cerró el documento");
  });

  it("formats sizes as in the design", () => {
    expect(formatBytes(1_200_000)).toBe("1,2 MB");
    expect(formatBytes(980_000)).toBe("980 KB");
    expect(formatBytes(12)).toBe("12 B");
  });
});
