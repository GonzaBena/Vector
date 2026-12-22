import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { App } from "../src/App";
import type { CloudApi, CloudIndexEntry, CloudSyncStatus, DirListing, DiscoveredCloudServer, FileApi, FileMeta } from "../src/net/api";
import { fakeStore } from "./fake-hub";

const HOME = "/home/u";

function makeCloudStatus(overrides: Partial<CloudSyncStatus> = {}): CloudSyncStatus {
  return {
    configured: true,
    enabled: true,
    url: "https://pc-linux.ts.net",
    autoSync: true,
    hasToken: true,
    online: true,
    syncing: false,
    lastSyncAt: Date.now(),
    lastError: null,
    pendingCount: 0,
    conflictCount: 0,
    conflicts: [],
    ...overrides,
  };
}

function makeItem(overrides: Partial<CloudIndexEntry>): CloudIndexEntry {
  return {
    kind: "project",
    id: "caja.vct",
    name: "caja.vct",
    folder: "",
    localPath: "/cache/projects/caja.vct",
    baseHash: "aaa",
    localHash: "aaa",
    serverHash: "aaa",
    size: 1024,
    mtimeMs: Date.now(),
    widthMm: 160,
    heightMm: 115,
    colorMode: "cmyk",
    hasPreview: false,
    status: "synced",
    ...overrides,
  };
}

function makeFakeCloud(opts: {
  status?: CloudSyncStatus;
  projects?: CloudIndexEntry[];
  templates?: CloudIndexEntry[];
  discovered?: DiscoveredCloudServer[];
} = {}) {
  const status = opts.status ?? makeCloudStatus();
  const projects = opts.projects ?? [makeItem({ id: "tete.vct", name: "tete.vct", localPath: "/cache/projects/tete.vct" })];
  const templates = opts.templates ?? [
    makeItem({
      kind: "template",
      id: "funko-base.vctt",
      name: "funko-base.vctt",
      localPath: "/cache/templates/funko-base.vctt",
    }),
  ];
  const discovered = opts.discovered ?? [];
  const cloud: CloudApi = {
    status: vi.fn(async () => status),
    updateConfig: vi.fn(async (patch) => ({ ...status, ...patch })),
    testConnection: vi.fn(async () => ({ ok: true, version: "0.1.0" })),
    syncNow: vi.fn(async () => status),
    discover: vi.fn(async () => discovered),
    startPairing: vi.fn(async () => ({ code: "482-915", expiresAt: Date.now() + 300_000 })),
    pairConnect: vi.fn(async (url) => ({ ...status, enabled: true, url, online: true })),
    listItems: vi.fn(async (kind) => (kind === "project" ? projects : templates)),
    prepareOpen: vi.fn(async (kind, id) => ({
      path: `/cache/${kind === "project" ? "projects" : "templates"}/${id}`,
      entry: (kind === "project" ? projects : templates).find((x) => x.id === id) ?? projects[0]!,
    })),
    prepareTarget: vi.fn(async (kind, id) => ({
      path: `/cache/${kind === "project" ? "projects" : "templates"}/${id}`,
      id,
      exists: false,
    })),
    deleteItem: vi.fn(async () => {}),
    resolveConflict: vi.fn(async (_kind, id) => ({
      entry: makeItem({ id, name: id }),
      localPath: `/cache/projects/${id}`,
    })),
    previewUrl: (kind, id) => `/api/cloud-sync/preview?kind=${kind}&id=${id}`,
  };
  return cloud;
}

async function setupCloud(opts: {
  open?: boolean;
  status?: CloudSyncStatus;
  projects?: CloudIndexEntry[];
  templates?: CloudIndexEntry[];
  discovered?: DiscoveredCloudServer[];
  cloudEnabledHost?: boolean;
} = {}) {
  const { store, hub } = fakeStore();
  const cloud = makeFakeCloud(opts);
  const api: FileApi = {
    listDir: vi.fn(async (d?: string): Promise<DirListing> => ({ dir: d ?? HOME, parent: "/", entries: [] })),
    health: vi.fn(async () => ({ version: "0.1.0" })),
    pdfInfo: vi.fn(async () => ({ pageCount: 0, pages: [] })),
    ...(opts.cloudEnabledHost
      ? {
          serverInfo: vi.fn(async () => ({
            version: "0.1.0",
            port: 7431,
            pid: 1,
            hubFile: null,
            cloudEnabled: true,
            openDocuments: [],
            mcpClients: 0,
            editorClients: 0,
          })),
        }
      : {}),
    cloud,
  };
  render(<App store={store} api={api} />);
  await waitFor(() => expect(cloud.status).toHaveBeenCalled());
  if (opts.open) {
    await act(async () => {
      await store.open(hub.path);
    });
  }
  return { store, hub, api, cloud };
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("Vector Cloud UI", () => {
  it("discovers peers for 1-click Tailscale connect, 6-digit LAN pairing, and host pairing code generation", async () => {
    const { cloud } = await setupCloud({
      status: makeCloudStatus({ enabled: false, url: "" }),
      cloudEnabledHost: true,
      discovered: [
        {
          url: "https://atlas-linux.ts.net",
          name: "atlas-linux",
          version: "0.1.0",
          via: "tailscale-serve",
          oneClick: true,
          pairingActive: false,
        },
        {
          url: "http://192.168.1.20:7431",
          name: "atlas-lan",
          version: "0.1.0",
          via: "lan",
          oneClick: false,
          pairingActive: true,
        },
      ],
    });

    fireEvent.click(screen.getByRole("button", { name: "Configuración" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Nube/ }));
    const d = await screen.findByRole("dialog", { name: "Vector Cloud (Nube personal)" });

    // Host machine can generate a 6-digit code
    const genBtn = await within(d).findByRole("button", { name: "Vincular otro equipo" });
    fireEvent.click(genBtn);
    expect(await within(d).findByText("482-915")).toBeTruthy();

    // 1-click Tailscale peer connects directly with zero typing
    const tsPeer = (await within(d).findByText("atlas-linux")).closest(".cloud-peer")! as HTMLElement;
    fireEvent.click(within(tsPeer).getByRole("button", { name: "Conectar" }));
    await waitFor(() => expect(cloud.pairConnect).toHaveBeenCalledWith("https://atlas-linux.ts.net", undefined));

    // LAN peer prompts for 6-digit code
    const lanPeer = within(d).getByText("atlas-lan").closest(".cloud-peer")! as HTMLElement;
    fireEvent.click(within(lanPeer).getByRole("button", { name: "Conectar" }));
    fireEvent.change(within(lanPeer).getByLabelText("Código de 6 dígitos"), { target: { value: "482-915" } });
    fireEvent.click(within(lanPeer).getByRole("button", { name: "Vincular" }));
    await waitFor(() => expect(cloud.pairConnect).toHaveBeenCalledWith("http://192.168.1.20:7431", "482-915"));
  });

  it("Abrir shows Local, Mi Nube, and Plantillas globales tabs and lets you open or use a global template", async () => {
    const { store, cloud } = await setupCloud();
    const open = vi.spyOn(store, "open").mockResolvedValue();

    fireEvent.click(screen.getByRole("button", { name: "Archivo" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Abrir…/ }));
    const d = await screen.findByRole("dialog", { name: "Abrir documento" });

    // Switch to Mi Nube tab and open a cloud project
    fireEvent.click(within(d).getByRole("tab", { name: "Mi Nube" }));
    const card = await within(d).findByText("tete.vct");
    fireEvent.click(card);
    fireEvent.click(within(d).getByRole("button", { name: "Abrir" }));
    await waitFor(() => expect(cloud.prepareOpen).toHaveBeenCalledWith("project", "tete.vct"));
    await waitFor(() => expect(open).toHaveBeenCalledWith("/cache/projects/tete.vct"));

    // Reopen and switch to Plantillas globales -> Usar plantilla… opens Nuevo documento prefilled
    fireEvent.click(screen.getByRole("button", { name: "Archivo" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Abrir…/ }));
    const d2 = await screen.findByRole("dialog", { name: "Abrir documento" });
    fireEvent.click(within(d2).getByRole("tab", { name: "Plantillas globales" }));
    const tplCard = await within(d2).findByText("funko-base.vctt");
    fireEvent.click(tplCard);
    fireEvent.click(within(d2).getByRole("button", { name: "Usar plantilla…" }));
    const nd = await screen.findByRole("dialog", { name: "Nuevo documento" });
    expect(nd.textContent).toContain("Desde plantilla: funko-base.vctt");
  });

  it("Nuevo documento lists global templates and creates from a template in RAM", async () => {
    const { store } = await setupCloud();
    const fromTemplate = vi.spyOn(store, "fromTemplate").mockResolvedValue();

    fireEvent.click(screen.getByRole("button", { name: "Archivo" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Nuevo…/ }));
    const d = await screen.findByRole("dialog", { name: "Nuevo documento" });

    // Global templates live in the Plantillas tab (no folder/cloud picker in Nuevo; destination is chosen on first Save)
    fireEvent.click(within(d).getByRole("tab", { name: "Plantillas" }));
    const chip = await within(d).findByRole("option", { name: /funko-base/ });
    fireEvent.click(chip);
    fireEvent.change(within(d).getByLabelText("Nombre"), { target: { value: "caja-07" } });
    fireEvent.click(within(d).getByRole("button", { name: "Crear" }));

    await waitFor(() =>
      expect(fromTemplate).toHaveBeenCalledWith("/cache/templates/funko-base.vctt", undefined, "caja-07"),
    );
  });

  it("Archivo › Guardar como plantilla… defaults to Plantillas globales (Nube) when cloud is enabled", async () => {
    const { store, cloud } = await setupCloud({ open: true });
    const save = vi.spyOn(store, "save").mockResolvedValue();

    fireEvent.click(screen.getByRole("button", { name: "Archivo" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Guardar como plantilla/ }));
    const d = await screen.findByRole("dialog", { name: "Guardar como plantilla" });

    const tab = within(d).getByRole("tab", { name: "Plantillas globales (Nube)" });
    expect(tab.getAttribute("aria-selected")).toBe("true");
    fireEvent.change(within(d).getByLabelText("Nombre"), { target: { value: "caja-2pack" } });
    fireEvent.click(within(d).getByRole("button", { name: "Guardar plantilla" }));

    await waitFor(() => expect(cloud.prepareTarget).toHaveBeenCalledWith("template", "caja-2pack.vctt"));
    await waitFor(() => expect(save).toHaveBeenCalledWith({ saveAs: "/cache/templates/caja-2pack.vctt", copy: true }));
  });

  it("moves cloud status to the unified status bar popover and opens CloudConflictDialog from it", async () => {
    const conflictItem = makeItem({ id: "tete.vct", name: "tete.vct", status: "conflict" });
    const { cloud, hub } = await setupCloud({
      status: makeCloudStatus({ conflictCount: 1, conflicts: [conflictItem] }),
      projects: [conflictItem],
    });
    act(() => hub.setStatus("open"));

    // Cloud status is no longer a pill in the top navbar
    const header = screen.getByRole("banner");
    expect(within(header).queryByRole("button", { name: /Nube/ })).toBeNull();

    // Instead it is unified with server status in the bottom status bar
    const footer = screen.getByRole("contentinfo");
    const statusBtn = await within(footer).findByRole("button", { name: /Servidor · Nube · 1 conflicto/ });
    expect(statusBtn.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(statusBtn);
    expect(statusBtn.getAttribute("aria-expanded")).toBe("true");

    const popover = within(footer).getByRole("region", { name: "Estado del servidor y la nube" });
    expect(popover.textContent).toContain("Servidor local");
    expect(popover.textContent).toContain("Vector Cloud");
    expect(popover.textContent).toContain("1 conflicto");

    fireEvent.click(within(popover).getByRole("button", { name: "Resolver conflicto…" }));
    const d = await screen.findByRole("dialog", { name: "Conflicto de sincronización" });
    fireEvent.click(within(d).getByRole("button", { name: "Guardar como copia nueva" }));
    await waitFor(() => expect(cloud.resolveConflict).toHaveBeenCalledWith("project", "tete.vct", "saveAsCopy"));
  });

  it("unified status bar popover shows both server and cloud status, syncs cloud, and opens Server/Cloud dialogs", async () => {
    const { cloud, hub } = await setupCloud({
      status: makeCloudStatus({ online: true, pendingCount: 0 }),
    });
    act(() => hub.setStatus("open"));

    const footer = screen.getByRole("contentinfo");
    const statusBtn = await within(footer).findByRole("button", { name: /Servidor · Nube/ });
    fireEvent.click(statusBtn);

    const popover = within(footer).getByRole("region", { name: "Estado del servidor y la nube" });
    expect(popover.textContent).toContain("Servidor local");
    expect(popover.textContent).toContain("pc-linux.ts.net");
    expect(popover.textContent).toContain("Conectada");

    // Sync button invokes cloud.syncNow
    fireEvent.click(within(popover).getByRole("button", { name: "Sincronizar" }));
    await waitFor(() => expect(cloud.syncNow).toHaveBeenCalled());

    // Escape closes the popover and returns focus to the trigger
    fireEvent.keyDown(document, { key: "Escape" });
    expect(within(footer).queryByRole("region", { name: "Estado del servidor y la nube" })).toBeNull();

    // Open again and navigate to Server dialog
    fireEvent.click(statusBtn);
    const pop2 = within(footer).getByRole("region", { name: "Estado del servidor y la nube" });
    fireEvent.click(within(pop2).getByRole("button", { name: "Detalles del servidor…" }));
    expect(await screen.findByRole("dialog", { name: "Servidor" })).toBeTruthy();
  });

  it("Welcome hub shows Recientes, Mi Nube, and Plantillas tabs with 1-click open, template edit, and quick presets", async () => {
    const { store, cloud } = await setupCloud();
    const open = vi.spyOn(store, "open").mockResolvedValue();

    // Quick preset opens NewDialog prefilled with that preset's size
    fireEvent.click(screen.getByRole("button", { name: "A4 vertical" }));
    const presetDlg = await screen.findByRole("dialog", { name: "Nuevo documento" });
    expect((within(presetDlg).getByLabelText("Ancho") as HTMLInputElement).value).toBe("210");
    expect((within(presetDlg).getByLabelText("Alto") as HTMLInputElement).value).toBe("297");
    fireEvent.click(within(presetDlg).getByRole("button", { name: "Cancelar" }));

    // Tabs on the welcome hub: ArrowRight moves from Recientes to Mi Nube
    const tablist = screen.getByRole("tablist", { name: "Documentos" });
    const recentTab = within(tablist).getByRole("tab", { name: /Recientes/ });
    expect(recentTab.getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(tablist, { key: "ArrowRight" });
    const cloudTab = within(tablist).getByRole("tab", { name: /Mi Nube/ });
    expect(cloudTab.getAttribute("aria-selected")).toBe("true");

    // 1-click opens a cloud project directly
    const projectCard = await screen.findByRole("button", { name: /^\.vct tete\.vct/ });
    fireEvent.click(projectCard);
    await waitFor(() => expect(cloud.prepareOpen).toHaveBeenCalledWith("project", "tete.vct"));
    await waitFor(() => expect(open).toHaveBeenCalledWith("/cache/projects/tete.vct"));

    // Switch to Plantillas tab: 1-click uses template, Editar opens template directly
    fireEvent.click(within(tablist).getByRole("tab", { name: /Plantillas/ }));
    const editBtn = await screen.findByRole("button", { name: "Editar plantilla funko-base.vctt" });
    fireEvent.click(editBtn);
    await waitFor(() => expect(cloud.prepareOpen).toHaveBeenCalledWith("template", "funko-base.vctt"));
    await waitFor(() => expect(open).toHaveBeenCalledWith("/cache/templates/funko-base.vctt"));

    const tplCard = screen.getByRole("button", { name: /\.vctt funko-base\.vctt/ });
    fireEvent.click(tplCard);
    const tplDlg = await screen.findByRole("dialog", { name: "Nuevo documento" });
    expect(tplDlg.textContent).toContain("Desde plantilla: funko-base.vctt");
  });

  it("renders preview thumbnails for Recientes and Mi Nube cards and falls back cleanly on image load errors", async () => {
    localStorage.setItem("vector.recent", JSON.stringify([`${HOME}/poster.vct`, `${HOME}/base.vctt`]));
    const { store } = fakeStore();
    const cloud = makeFakeCloud({
      projects: [
        makeItem({
          id: "caja-nube.vct",
          name: "caja-nube.vct",
          hasPreview: true,
          localHash: "h1",
        }),
      ],
    });
    const api: FileApi = {
      listDir: vi.fn(async (d?: string): Promise<DirListing> => ({ dir: d ?? HOME, parent: "/", entries: [] })),
      health: vi.fn(async () => ({ version: "0.1.0" })),
      pdfInfo: vi.fn(async () => ({ pageCount: 0, pages: [] })),
      fileMeta: vi.fn(async (_paths: readonly string[]): Promise<Record<string, FileMeta>> => ({
        [`${HOME}/poster.vct`]: {
          path: `${HOME}/poster.vct`,
          exists: true,
          widthMm: 297,
          heightMm: 210,
          colorMode: "cmyk",
          hasPreview: true,
          mtimeMs: 12345,
          size: 512,
        },
        [`${HOME}/base.vctt`]: {
          path: `${HOME}/base.vctt`,
          exists: true,
          widthMm: 160,
          heightMm: 115,
          colorMode: "rgb",
          hasPreview: true,
          mtimeMs: 67890,
          size: 256,
        },
      })),
      filePreviewUrl: (path, cacheKey) => `/api/fs/preview?path=${encodeURIComponent(path)}${cacheKey ? `&v=${cacheKey}` : ""}`,
      cloud,
    };

    render(<App store={store} api={api} />);
    await waitFor(() => expect(api.fileMeta).toHaveBeenCalled());

    // Recientes shows preview cards with thumbnails, dimensions, and fallback on image error
    const recentList = screen.getByRole("list", { name: "Recientes" });
    const posterCard = within(recentList).getByRole("button", { name: /poster\.vct/ });
    expect(posterCard.textContent).toContain("297×210 mm · CMYK");
    const posterImg = posterCard.querySelector("img") as HTMLImageElement;
    expect(posterImg).toBeTruthy();
    expect(posterImg.getAttribute("src")).toContain("/api/fs/preview?path=");
    expect(posterImg.getAttribute("src")).toContain("v=12345");

    // Broken image falls back to .vct placeholder
    fireEvent.error(posterImg);
    expect(posterCard.querySelector("img")).toBeNull();
    expect(posterCard.textContent).toContain(".vct");

    // Mi Nube shows preview thumbnail just like Plantillas
    const tablist = screen.getByRole("tablist", { name: "Documentos" });
    fireEvent.click(within(tablist).getByRole("tab", { name: /Mi Nube/ }));
    const cloudCard = await screen.findByRole("button", { name: /^(\.vct )?caja-nube\.vct/ });
    const cloudImg = cloudCard.querySelector("img") as HTMLImageElement;
    expect(cloudImg).toBeTruthy();
    expect(cloudImg.getAttribute("src")).toBe("/api/cloud-sync/preview?kind=project&id=caja-nube.vct");

    localStorage.clear();
  });

  it("highlights active MCP documents on the Welcome hub and top bar with 1-click open and client name", async () => {
    localStorage.setItem("vector.recent", JSON.stringify([`${HOME}/caja-ai.vct`]));
    const { store } = fakeStore();
    const open = vi.spyOn(store, "open").mockResolvedValue();
    const api: FileApi = {
      listDir: vi.fn(async (d?: string): Promise<DirListing> => ({ dir: d ?? HOME, parent: "/", entries: [] })),
      health: vi.fn(async () => ({ version: "0.1.0" })),
      pdfInfo: vi.fn(async () => ({ pageCount: 0, pages: [] })),
      serverInfo: vi.fn(async () => ({
        version: "0.1.0",
        port: 7431,
        pid: 99,
        hubFile: null,
        openDocuments: [{ path: `${HOME}/caja-ai.vct`, dirty: true, openedBy: "mcp" as const, mcpActive: true, mcpClient: "Antigravity" }],
        mcpClients: 1,
        mcpClientNames: ["Antigravity"],
        editorClients: 1,
      })),
    };

    render(<App store={store} api={api} />);

    // Top bar pill shows active MCP doc with client name (not hardcoded Claude)
    const pill = await screen.findByRole("button", { name: /Antigravity · caja-ai\.vct/ });
    expect(pill.textContent).not.toContain("Claude");

    // Welcome hub shows live MCP banner + badge on the recent card
    const banner = screen.getByRole("region", { name: "Documentos en uso por MCP" });
    expect(banner.textContent).toContain("caja-ai.vct");
    expect(banner.textContent).toContain("Antigravity (MCP)");

    const recentList = screen.getByRole("list", { name: "Recientes" });
    expect(recentList.textContent).toContain("MCP · Antigravity");

    // Clicking the pill opens the document directly
    fireEvent.click(pill);
    await waitFor(() => expect(open).toHaveBeenCalledWith(`${HOME}/caja-ai.vct`));
  });
  it("deleteCloudItem borra, refresca, sube cloudRev y cierra; si falla relanza sin cerrar", async () => {
    const { store, api, cloud } = await setupCloud();
    const { FileFlows } = await import("../src/actions/file");
    const flows = new FileFlows(store, api);
    const item = makeItem({ id: "tete.vct", name: "tete.vct" });
    flows.show({ kind: "cloudDelete", item });
    await flows.deleteCloudItem(item);
    expect(cloud.deleteItem).toHaveBeenCalledWith("project", "tete.vct");
    expect(flows.getSnapshot().dialog).toBeNull();
    expect(flows.getSnapshot().cloudRev).toBe(1);

    (cloud.deleteItem as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("boom"));
    flows.show({ kind: "cloudDelete", item });
    await expect(flows.deleteCloudItem(item)).rejects.toThrow("boom");
    expect(flows.getSnapshot().dialog?.kind).toBe("cloudDelete");
    expect(flows.getSnapshot().cloudRev).toBe(1);
  });

  it("Welcome: la × de Mi Nube y Plantillas pide confirmación, borra, y muestra el error del servidor", async () => {
    const { cloud } = await setupCloud();
    const tablist = screen.getByRole("tablist", { name: "Documentos" });
    fireEvent.click(within(tablist).getByRole("tab", { name: /Mi Nube/ }));

    fireEvent.click(await screen.findByRole("button", { name: "Eliminar tete.vct de la nube" }));
    let dlg = await screen.findByRole("dialog", { name: "Eliminar de la nube" });
    fireEvent.click(within(dlg).getByRole("button", { name: "Cancelar" }));
    expect(cloud.deleteItem).not.toHaveBeenCalled();

    (cloud.deleteItem as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("boom"));
    fireEvent.click(await screen.findByRole("button", { name: "Eliminar tete.vct de la nube" }));
    dlg = await screen.findByRole("dialog", { name: "Eliminar de la nube" });
    fireEvent.click(within(dlg).getByRole("button", { name: "Eliminar" }));
    expect((await within(dlg).findByRole("alert")).textContent).toContain("boom");

    const listCalls = (cloud.listItems as ReturnType<typeof vi.fn>).mock.calls.length;
    fireEvent.click(within(dlg).getByRole("button", { name: "Eliminar" }));
    await waitFor(() => expect(cloud.deleteItem).toHaveBeenLastCalledWith("project", "tete.vct"));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Eliminar de la nube" })).toBeNull());
    await waitFor(() => expect((cloud.listItems as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(listCalls));

    fireEvent.click(within(tablist).getByRole("tab", { name: /Plantillas/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Eliminar funko-base.vctt de la nube" }));
    dlg = await screen.findByRole("dialog", { name: "Eliminar de la nube" });
    fireEvent.click(within(dlg).getByRole("button", { name: "Eliminar" }));
    await waitFor(() => expect(cloud.deleteItem).toHaveBeenLastCalledWith("template", "funko-base.vctt"));
  });

  it("Welcome offline: una tarjeta remoteOnly igual se puede eliminar", async () => {
    const { cloud } = await setupCloud({
      status: makeCloudStatus({ online: false }),
      projects: [makeItem({ id: "lejos.vct", name: "lejos.vct", status: "remoteOnly" })],
    });
    fireEvent.click(within(screen.getByRole("tablist", { name: "Documentos" })).getByRole("tab", { name: /Mi Nube/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Eliminar lejos.vct de la nube" }));
    const dlg = await screen.findByRole("dialog", { name: "Eliminar de la nube" });
    fireEvent.click(within(dlg).getByRole("button", { name: "Eliminar" }));
    await waitFor(() => expect(cloud.deleteItem).toHaveBeenCalledWith("project", "lejos.vct"));
  });

  it("Abrir › Mi Nube › Eliminar confirma, y Cancelar vuelve a Abrir", async () => {
    const { cloud } = await setupCloud();
    fireEvent.click(screen.getByRole("button", { name: /^Abrir…/ }));
    const open = await screen.findByRole("dialog", { name: "Abrir documento" });
    fireEvent.click(within(open).getByRole("tab", { name: /Mi Nube/ }));
    fireEvent.click(await within(open).findByRole("option", { name: /tete\.vct/ }));
    fireEvent.click(within(open).getByRole("button", { name: "Eliminar" }));
    const dlg = await screen.findByRole("dialog", { name: "Eliminar de la nube" });
    fireEvent.click(within(dlg).getByRole("button", { name: "Cancelar" }));
    expect(cloud.deleteItem).not.toHaveBeenCalled();
    expect(await screen.findByRole("dialog", { name: "Abrir documento" })).toBeTruthy();
  });
});
