import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { createDocument } from "@vector/core";
import { App } from "../src/App";
import { DocStore } from "../src/doc/doc-store";
import type { HubClient, HubStatus, WorkspaceEvent } from "../src/net/hub-client";
import { formatBytes } from "../src/ui/Toasts";

afterEach(cleanup);

/** Just the surface DocStore uses, driven by the test. */
class FakeHub {
  status: HubStatus = "connecting";
  readonly requests: Record<string, unknown>[] = [];
  private readonly events = new Set<(e: WorkspaceEvent) => void>();
  private readonly statuses = new Set<(s: HubStatus) => void>();
  private version = 0;
  readonly path = "/tmp/caja.vct";
  readonly document = createDocument({ name: "Caja" });

  request<T>(op: Record<string, unknown>): Promise<T> {
    this.requests.push(op);
    if (op.op === "state") {
      return Promise.resolve({
        path: this.path,
        document: this.document,
        version: this.version,
        dirty: this.version > 0,
        canUndo: this.version > 0,
        canRedo: false,
      } as T);
    }
    return Promise.resolve({ summary: {}, recoveredAvailable: false } as T);
  }
  subscribe(path: string): Promise<string> {
    return Promise.resolve(path);
  }
  unsubscribe(): void {}
  onEvent(fn: (e: WorkspaceEvent) => void) {
    this.events.add(fn);
    return () => void this.events.delete(fn);
  }
  onStatus(fn: (s: HubStatus) => void) {
    this.statuses.add(fn);
    return () => void this.statuses.delete(fn);
  }
  setStatus(s: HubStatus) {
    this.status = s;
    for (const fn of this.statuses) fn(s);
  }
  emit(e: WorkspaceEvent) {
    if (e.type === "changed") this.version = e.version;
    for (const fn of this.events) fn(e);
  }
}

async function setup() {
  const hub = new FakeHub();
  const store = new DocStore(hub as unknown as HubClient);
  render(<App store={store} />);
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
    expect(footer.textContent).toMatch(/Autoguardado \d\d:\d\d/);

    act(() => hub.setStatus("closed"));
    expect(footer.textContent).toContain("Sin conexión · reintentando");
    expect(screen.getByRole("alert").textContent).toContain("Se perdió la conexión con el servidor");
  });

  it("an AI edit shows a toast with Deshacer and fills the top bar's pill", async () => {
    const { hub } = await setup();
    expect(document.querySelector(".ai-pill")).toBeNull();
    await act(async () =>
      hub.emit({ type: "changed", path: hub.path, version: 1, dirty: true, op: "commands", label: "Agregar badge #07", source: "mcp" }),
    );
    const toast = screen.getByRole("status");
    expect(toast.textContent).toContain("Claude editó «Agregar badge #07»");
    expect(document.querySelector(".ai-pill")?.textContent).toBe("Claude editó «Agregar badge #07» · Ctrl+Z deshace");

    await act(async () => fireEvent.click(within(toast).getByRole("button", { name: "Deshacer" })));
    expect(hub.requests.at(-2)).toEqual({ op: "undo", path: hub.path });
    expect(screen.queryByRole("status")).toBeNull(); // dismissed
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
