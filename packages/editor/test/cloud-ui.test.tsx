import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { App } from "../src/App";
import type { CloudApi, CloudIndexEntry, CloudSyncStatus, DirListing, DiscoveredCloudServer, FileApi } from "../src/net/api";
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

  it("Nuevo documento lists global templates and can create a document directly in Mi Nube", async () => {
    const { store, cloud } = await setupCloud();
    const fromTemplate = vi.spyOn(store, "fromTemplate").mockResolvedValue();

    fireEvent.click(screen.getByRole("button", { name: "Archivo" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Nuevo…/ }));
    const d = await screen.findByRole("dialog", { name: "Nuevo documento" });

    // Pick global template chip
    const chip = await within(d).findByRole("option", { name: /funko-base/ });
    fireEvent.click(chip);
    // Pick Mi Nube destination
    fireEvent.click(within(d).getByRole("button", { name: "Mi Nube" }));
    fireEvent.change(within(d).getByLabelText("Nombre"), { target: { value: "caja-07" } });
    fireEvent.click(within(d).getByRole("button", { name: "Crear" }));

    await waitFor(() => expect(cloud.prepareTarget).toHaveBeenCalledWith("project", "caja-07.vct"));
    await waitFor(() =>
      expect(fromTemplate).toHaveBeenCalledWith("/cache/templates/funko-base.vctt", "/cache/projects/caja-07.vct", "caja-07"),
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

  it("opens CloudConflictDialog from the conflict pill and runs the chosen resolution strategy", async () => {
    const conflictItem = makeItem({ id: "tete.vct", name: "tete.vct", status: "conflict" });
    const { cloud } = await setupCloud({
      status: makeCloudStatus({ conflictCount: 1, conflicts: [conflictItem] }),
      projects: [conflictItem],
    });

    const pill = await screen.findByRole("button", { name: /Nube · 1 conflicto/ });
    fireEvent.click(pill);
    const d = await screen.findByRole("dialog", { name: "Conflicto de sincronización" });
    fireEvent.click(within(d).getByRole("button", { name: "Guardar como copia nueva" }));
    await waitFor(() => expect(cloud.resolveConflict).toHaveBeenCalledWith("project", "tete.vct", "saveAsCopy"));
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
    const projectCard = await screen.findByRole("button", { name: /tete\.vct/ });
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
});
