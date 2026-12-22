import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createDocument, createGroup, createLayer } from "@vector/core";
import { FileFlows } from "../src/actions/file";
import { formatSize, pngPixels, importLayer, viewCenter } from "../src/actions/import-export";
import { App } from "../src/App";
import { Selection } from "../src/edit/selection";
import { ApiError, type DirEntry, type DirListing, type FileApi, type FileKind } from "../src/net/api";
import { HubError } from "../src/net/hub-client";
import { FileDialogs } from "../src/ui/dialogs/FileDialogs";
import { ActionRegistry } from "../src/actions/registry";
import { ViewState } from "../src/view/view-state";
import { fakeStore } from "./fake-hub";

const HOME = "/home/u";
const file = (name: string, kind: FileKind): DirEntry => ({ name, kind, mtimeMs: 0, size: 2000 });

function fakeApi(tree: Record<string, DirEntry[]>, pages: { width: number; height: number }[] = []) {
  return {
    listDir: vi.fn(async (d?: string, _kinds?: readonly FileKind[]): Promise<DirListing> => {
      const at = d ?? HOME;
      const entries = tree[at];
      if (entries === undefined) throw new ApiError("FILE_NOT_FOUND", at);
      return { dir: at, parent: "/", entries };
    }),
    health: vi.fn(async () => ({ version: "0.4.2" })),
    pdfInfo: vi.fn(async () => ({ pageCount: pages.length, pages })),
  } satisfies FileApi;
}

async function setup(
  opts: {
    tree?: Record<string, DirEntry[]>;
    pages?: { width: number; height: number }[];
    width?: number;
    height?: number;
    bleed?: { top: number; right: number; bottom: number; left: number };
    extraArtboards?: { id: string; name: string; x: number; y: number; width: number; height: number }[];
  } = {},
) {
  const { store, hub } = fakeStore();
  hub.document = createDocument({
    name: "Caja",
    width: opts.width ?? 297,
    height: opts.height ?? 210,
    ...(opts.bleed ? { bleed: opts.bleed } : {}),
  });
  hub.document.artboards.push(...(opts.extraArtboards ?? []));
  await store.open(hub.path);
  const api = fakeApi(opts.tree ?? { [HOME]: [] }, opts.pages);
  const flows = new FileFlows(store, api);
  const requests = () => hub.requests.filter((r) => r.op !== "state" && r.op !== "open");
  return { store, hub, api, flows, requests };
}

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("helpers", () => {
  it("shows the PNG size and the notice size as the design does", () => {
    expect(pngPixels(297, 210, 300)).toEqual({ width: 3508, height: 2480 });
    expect(formatSize(1_200_000)).toBe("1,2 MB");
    expect(formatSize(350_000)).toBe("350 KB");
  });

  it("imports into the layer that holds the scope group", () => {
    const g = createGroup([]);
    const layer = createLayer("Capa 2");
    layer.children.push(g);
    const doc = { ...createDocument(), layers: [createLayer("Capa 1"), layer] };
    const sel = new Selection();
    sel.prune(doc);
    sel.set([g.id]);
    sel.enter(g.id);
    expect(importLayer(doc, sel)).toBe(layer.id);
  });

  it("the view center is the middle of the canvas in page mm", () => {
    const view = new ViewState();
    Object.assign(view.viewport, { width: 800, height: 600, zoom: 1, panX: 100, panY: 50 });
    const k = view.viewport.pxPerMm();
    expect(viewCenter(view.viewport)).toEqual({ x: (400 - 100) / k, y: (300 - 50) / k });
  });
});

describe("importar", () => {
  const tree = { [HOME]: [file("foto.png", "image"), file("plano.pdf", "pdf")] };

  function renderImport(s: Awaited<ReturnType<typeof setup>>) {
    const view = new ViewState();
    Object.assign(view.viewport, { width: 800, height: 600, panX: 100, panY: 50 });
    const selection = new Selection();
    s.flows.show({ kind: "import" });
    render(<FileDialogs flows={s.flows} registry={new ActionRegistry()} view={view} selection={selection} />);
    return { view, selection };
  }

  it("an image goes in with importImage centered on the view, and gets selected", async () => {
    const s = await setup({ tree });
    const { view, selection } = renderImport(s);
    vi.spyOn(s.hub, "request").mockImplementation(async (op: Record<string, unknown>) => {
      if (op.op === "importImage") return { ids: ["n1"], summary: {} } as never;
      return { summary: {}, recoveredAvailable: false } as never;
    });
    const d = await screen.findByRole("dialog", { name: "Importar" });
    fireEvent.click(await within(d).findByText("foto.png"));
    fireEvent.click(within(d).getByRole("button", { name: "Importar" }));
    await waitFor(() => expect(selection.ids).toEqual(["n1"]));
    const req = (s.hub.request as unknown as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0] as Record<string, unknown>).find((r) => r.op === "importImage")!;
    expect(req).toMatchObject({ path: s.hub.path, imagePath: `${HOME}/foto.png`, center: viewCenter(view.viewport) });
    expect(req).toMatchObject({ maxWidth: 297 });
    expect(req).not.toHaveProperty("width");
    expect(req).toMatchObject({ label: "Importar", parentId: expect.any(String) });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(localStorage.getItem("vector.importDir")).toBe(HOME);
  });

  it("for a variable it lists images only and adds the asset without a node, handing its id over", async () => {
    const s = await setup({ tree });
    const picked: string[] = [];
    s.flows.show({ kind: "import", pickImage: (id) => picked.push(id) });
    render(<FileDialogs flows={s.flows} registry={new ActionRegistry()} view={new ViewState()} selection={new Selection()} />);
    const spy = vi.spyOn(s.hub, "request").mockImplementation(async (op: Record<string, unknown>) => {
      if (op.op === "importImage") return { assetId: "a7", summary: {} } as never;
      return { summary: {}, recoveredAvailable: false } as never;
    });
    const d = await screen.findByRole("dialog", { name: "Importar imagen" });
    expect(s.api.listDir).toHaveBeenCalledWith(undefined, ["image"]);
    fireEvent.click(await within(d).findByText("foto.png"));
    fireEvent.click(within(d).getByRole("button", { name: "Importar" }));
    await waitFor(() => expect(picked).toEqual(["a7"]));
    const req = spy.mock.calls.map((c) => c[0] as Record<string, unknown>).find((r) => r.op === "importImage")!;
    expect(req).toMatchObject({ imagePath: `${HOME}/foto.png`, node: false });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("with a group scope the image goes into the group's layer, is selected and the scope is left", async () => {
    const s = await setup({ tree });
    const g = createGroup([]);
    const doc = s.hub.document;
    s.hub.document = { ...doc, layers: [{ ...doc.layers[0]!, children: [g] }] };
    await s.store.refresh();
    const { selection } = renderImport(s);
    selection.prune(s.store.getSnapshot().document!);
    selection.enter(g.id);
    const spy = vi.spyOn(s.hub, "request").mockImplementation(async (op: Record<string, unknown>) => {
      if (op.op === "importImage") return { ids: ["n9"], summary: {} } as never;
      return { summary: {}, recoveredAvailable: false } as never;
    });
    const d = await screen.findByRole("dialog", { name: "Importar" });
    fireEvent.click(await within(d).findByText("foto.png"));
    fireEvent.click(within(d).getByRole("button", { name: "Importar" }));
    await waitFor(() => expect(selection.ids).toEqual(["n9"]));
    const req = spy.mock.calls.map((c) => c[0] as Record<string, unknown>).find((r) => r.op === "importImage")!;
    expect(req.parentId).toBe(s.hub.document.layers[0]!.id);
    expect(selection.scope).toBeNull();
  });

  it("selects nothing when the document changed while importing", async () => {
    const s = await setup({ tree });
    const { selection } = renderImport(s);
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    vi.spyOn(s.hub, "request").mockImplementation(async (op: Record<string, unknown>) => {
      if (op.op === "importImage") {
        await held;
        return { ids: ["late"], summary: {} } as never;
      }
      return { summary: {}, recoveredAvailable: false } as never;
    });
    const d = await screen.findByRole("dialog", { name: "Importar" });
    fireEvent.click(await within(d).findByText("foto.png"));
    fireEvent.click(within(d).getByRole("button", { name: "Importar" }));
    await waitFor(() => expect(s.hub.request).toHaveBeenCalledWith(expect.objectContaining({ op: "importImage" })));
    await act(async () => {
      await s.store.open("/tmp/otra.vct");
      release();
    });
    expect(selection.ids).toEqual([]);
  });

  it("a PDF of 3 pages lists them; picking the 2nd sends importPdf with page 2", async () => {
    const pages = [
      { width: 210, height: 297 },
      { width: 297, height: 210 },
      { width: 100, height: 100 },
    ];
    const s = await setup({ tree, pages });
    renderImport(s);
    const spy = vi.spyOn(s.hub, "request").mockImplementation(async (op: Record<string, unknown>) => {
      if (op.op === "importPdf") return { ids: ["r1"], summary: {} } as never;
      return { summary: {}, recoveredAvailable: false } as never;
    });
    const d = await screen.findByRole("dialog", { name: "Importar" });
    fireEvent.click(await within(d).findByText("plano.pdf"));
    fireEvent.click(within(d).getByRole("button", { name: "Importar" }));
    const second = await within(d).findByRole("option", { name: /Página 2/ });
    expect(within(d).getAllByRole("option", { name: /Página/ })).toHaveLength(3);
    expect(second.textContent).toContain("297 × 210 mm");
    fireEvent.click(second);
    fireEvent.click(within(d).getByRole("button", { name: "Importar" }));
    await waitFor(() => expect(spy.mock.calls.some((c) => (c[0] as Record<string, unknown>).op === "importPdf")).toBe(true));
    const req = spy.mock.calls.map((c) => c[0] as Record<string, unknown>).find((r) => r.op === "importPdf")!;
    expect(req).toMatchObject({ pdfPath: `${HOME}/plano.pdf`, page: 2 });
  });

  it("an import error stays in the dialog", async () => {
    const s = await setup({ tree });
    renderImport(s);
    vi.spyOn(s.hub, "request").mockImplementation(async (op: Record<string, unknown>) => {
      if (op.op === "importImage") throw new HubError("INVALID_IMAGE", "bad");
      return { summary: {}, recoveredAvailable: false } as never;
    });
    const d = await screen.findByRole("dialog", { name: "Importar" });
    fireEvent.click(await within(d).findByText("foto.png"));
    fireEvent.click(within(d).getByRole("button", { name: "Importar" }));
    expect((await within(d).findByRole("alert")).textContent).toMatch(/imagen/i);
    expect(screen.getByRole("dialog", { name: "Importar" })).toBeTruthy();
  });
});

describe("exportar", () => {
  async function renderExport(opts: Parameters<typeof setup>[0] = {}) {
    const s = await setup({ tree: { "/tmp": [file("caja.pdf", "pdf")], [HOME]: [] }, ...opts });
    s.flows.show({ kind: "export" });
    render(<FileDialogs flows={s.flows} registry={new ActionRegistry()} view={new ViewState()} selection={new Selection()} />);
    const d = await screen.findByRole("dialog", { name: "Exportar" });
    await waitFor(() => expect(s.api.listDir).toHaveBeenCalled());
    return { ...s, d };
  }

  const exportCalls = (hub: { request: unknown }) =>
    (hub.request as unknown as { mock: { calls: unknown[][] } }).mock.calls.map((c) => c[0] as Record<string, unknown>).filter((r) => r.op === "export");

  it("PNG at 300 dpi shows the pixel size and exports with format, dpi and outPath", async () => {
    const s = await renderExport();
    const spy = vi.spyOn(s.hub, "request").mockImplementation(async (op: Record<string, unknown>) =>
      (op.op === "export" ? { outPath: "/tmp/caja.png", bytes: 1_200_000, dpi: 300 } : { summary: {} }) as never,
    );
    fireEvent.click(within(s.d).getByRole("radio", { name: "PNG" }));
    fireEvent.click(within(s.d).getByRole("radio", { name: "300 dpi" }));
    await waitFor(() => expect((within(s.d).getByRole("button", { name: "Exportar" }) as HTMLButtonElement).disabled).toBe(false));
    expect(within(s.d).getByText("3508 × 2480 px")).toBeTruthy();
    expect((within(s.d).getByLabelText("Nombre") as HTMLInputElement).value).toBe("caja.png");
    const notices: unknown[] = [];
    s.store.onNotice((n) => notices.push(n));
    fireEvent.click(within(s.d).getByRole("button", { name: "Exportar" }));
    await waitFor(() => expect(exportCalls({ request: spy })).toHaveLength(1));
    const req = exportCalls({ request: spy })[0]!;
    expect(req).toMatchObject({ format: "png", dpi: 300, includeReferences: false });
    expect(String(req.outPath)).toMatch(/\.png$/);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(notices).toContainEqual({ kind: "exported", path: "/tmp/caja.png", bytes: 1_200_000 });
  });

  it("with several artboards: PDF picks pages (omitted when all), SVG and PNG pick one", async () => {
    const lomo = { id: "lomo", name: "Lomo", x: 320, y: 0, width: 50, height: 80 };
    const s = await renderExport({ extraArtboards: [lomo] });
    const spy = vi.spyOn(s.hub, "request").mockImplementation(async (op: Record<string, unknown>) =>
      (op.op === "export" ? { outPath: "/tmp/x", bytes: 10 } : { summary: {} }) as never,
    );
    const exportBtn = () => within(s.d).getByRole("button", { name: "Exportar" }) as HTMLButtonElement;
    await waitFor(() => expect(exportBtn().disabled).toBe(false));
    expect(within(s.d).getByText("2 páginas, una por mesa.")).toBeTruthy();

    fireEvent.change(within(s.d).getByLabelText("Nombre"), { target: { value: "lomo.pdf" } });
    fireEvent.click(within(s.d).getByLabelText("Exportar Mesa 1"));
    expect(within(s.d).getByText("1 página, una por mesa.")).toBeTruthy();
    fireEvent.click(exportBtn());
    await waitFor(() => expect(exportCalls({ request: spy })).toHaveLength(1));
    expect(exportCalls({ request: spy })[0]!.artboards).toEqual(["lomo"]);

    cleanup(); // a finished export closes the dialog
    const t = await renderExport({ extraArtboards: [lomo] });
    fireEvent.click(within(t.d).getByLabelText("Exportar Mesa 1"));
    fireEvent.click(within(t.d).getByLabelText("Exportar Lomo"));
    expect(within(t.d).getByText("Elegí al menos una mesa.")).toBeTruthy();
    expect((within(t.d).getByRole("button", { name: "Exportar" }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(within(t.d).getByRole("radio", { name: "PNG" }));
    fireEvent.click(within(t.d).getByRole("radio", { name: "Exportar Lomo" }));
    fireEvent.click(within(t.d).getByRole("radio", { name: "300 dpi" }));
    expect(within(t.d).getByText("591 × 945 px")).toBeTruthy();
  });

  it("offers the bleed only when the document has one, and sends includeBleed and cropMarks for PDF", async () => {
    const plain = await renderExport();
    expect(within(plain.d).queryByLabelText("Incluir sangrado")).toBeNull();
    cleanup();

    const s = await renderExport({ bleed: { top: 3, right: 3, bottom: 3, left: 3 } });
    const spy = vi.spyOn(s.hub, "request").mockImplementation(async (op: Record<string, unknown>) =>
      (op.op === "export" ? { outPath: "/tmp/Caja.pdf", bytes: 10 } : { summary: {} }) as never,
    );
    const withBleed = within(s.d).getByLabelText("Incluir sangrado") as HTMLInputElement;
    expect(withBleed.checked).toBe(true);
    fireEvent.click(within(s.d).getByLabelText("Marcas de corte"));
    fireEvent.change(within(s.d).getByLabelText("Nombre"), { target: { value: "otro.pdf" } });
    await waitFor(() => expect((within(s.d).getByRole("button", { name: "Exportar" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(within(s.d).getByRole("button", { name: "Exportar" }));
    await waitFor(() => expect(exportCalls({ request: spy })).toHaveLength(1));
    expect(exportCalls({ request: spy })[0]).toMatchObject({ format: "pdf", includeBleed: true, cropMarks: true });

    // PNG has no bleed option.
    cleanup();
    const p = await renderExport({ bleed: { top: 1, right: 1, bottom: 1, left: 1 } });
    fireEvent.click(within(p.d).getByRole("radio", { name: "PNG" }));
    expect(within(p.d).queryByLabelText("Incluir sangrado")).toBeNull();
  });

  it("an existing name asks first; Cancelar sends nothing", async () => {
    const s = await renderExport();
    const spy = vi.spyOn(s.hub, "request");
    await waitFor(() => expect(within(s.d).getByLabelText("Carpeta")).toBeTruthy());
    // default folder = the document's: /tmp, which holds caja.pdf
    await waitFor(() => expect((within(s.d).getByLabelText("Carpeta") as HTMLInputElement).value).toBe("/tmp"));
    fireEvent.click(within(s.d).getByRole("button", { name: "Exportar" }));
    const confirm = await screen.findByRole("dialog", { name: "Ya existe «caja.pdf». ¿Reemplazarlo?" });
    fireEvent.click(within(confirm).getByRole("button", { name: "Cancelar" }));
    expect(exportCalls({ request: spy })).toHaveLength(0);
    expect(screen.getByRole("dialog", { name: "Exportar" })).toBeTruthy();
  });

  it("Reemplazar exports", async () => {
    const s = await renderExport();
    const spy = vi.spyOn(s.hub, "request").mockImplementation(async (op: Record<string, unknown>) =>
      (op.op === "export" ? { outPath: "/tmp/caja.pdf", bytes: 350_000 } : { summary: {} }) as never,
    );
    await waitFor(() => expect((within(s.d).getByLabelText("Carpeta") as HTMLInputElement).value).toBe("/tmp"));
    fireEvent.click(within(s.d).getByRole("button", { name: "Exportar" }));
    const confirm = await screen.findByRole("dialog", { name: "Ya existe «caja.pdf». ¿Reemplazarlo?" });
    fireEvent.click(within(confirm).getByRole("button", { name: "Reemplazar" }));
    await waitFor(() => expect(exportCalls({ request: spy })).toHaveLength(1));
    expect(exportCalls({ request: spy })[0]).toMatchObject({
      format: "pdf",
      outPath: "/tmp/caja.pdf",
      pdfStandard: "pdf-x4",
      colorProfile: "swop-v2",
    });
    expect(exportCalls({ request: spy })[0]).not.toHaveProperty("dpi");
  });

  it("PDF options allow switching colorProfile (FOGRA39) or falling back to standard PDF", async () => {
    const s = await renderExport({ tree: { "/tmp": [], [HOME]: [] } });
    const spy = vi.spyOn(s.hub, "request").mockImplementation(async (op: Record<string, unknown>) =>
      (op.op === "export" ? { outPath: "/tmp/caja.pdf", bytes: 420_000 } : { summary: {} }) as never,
    );
    await waitFor(() => expect((within(s.d).getByRole("button", { name: "Exportar" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.change(within(s.d).getByLabelText("Perfil de color"), { target: { value: "fogra39" } });
    fireEvent.click(within(s.d).getByRole("button", { name: "Exportar" }));
    await waitFor(() => expect(exportCalls({ request: spy })).toHaveLength(1));
    expect(exportCalls({ request: spy })[0]).toMatchObject({
      format: "pdf",
      pdfStandard: "pdf-x4",
      colorProfile: "fogra39",
    });

    const s2 = await renderExport({ tree: { "/tmp": [], [HOME]: [] } });
    const spy2 = vi.spyOn(s2.hub, "request").mockImplementation(async (op: Record<string, unknown>) =>
      (op.op === "export" ? { outPath: "/tmp/caja.pdf", bytes: 120_000 } : { summary: {} }) as never,
    );
    await waitFor(() => expect((within(s2.d).getByRole("button", { name: "Exportar" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.change(within(s2.d).getByLabelText("Estándar"), { target: { value: "standard" } });
    expect(within(s2.d).queryByLabelText("Perfil de color")).toBeNull();
    fireEvent.click(within(s2.d).getByRole("button", { name: "Exportar" }));
    await waitFor(() => expect(exportCalls({ request: spy2 })).toHaveLength(1));
    expect(exportCalls({ request: spy2 })[0]).toMatchObject({ format: "pdf", pdfStandard: "standard" });
    expect(exportCalls({ request: spy2 })[0]).not.toHaveProperty("colorProfile");
    expect(exportCalls({ request: spy2 })[0]).not.toHaveProperty("convertImagesToCmyk");
  });

  it("PDF CMYK export checks convertImagesToCmyk by default, supports us-swop-v2, and hides it on sRGB", async () => {
    const s = await renderExport({ tree: { "/tmp": [], [HOME]: [] } });
    const spy = vi.spyOn(s.hub, "request").mockImplementation(async (op: Record<string, unknown>) =>
      (op.op === "export" ? { outPath: "/tmp/caja.pdf", bytes: 380_000 } : { summary: {} }) as never,
    );
    await waitFor(() => expect((within(s.d).getByRole("button", { name: "Exportar" }) as HTMLButtonElement).disabled).toBe(false));
    const chk = within(s.d).getByLabelText("Convertir imágenes a CMYK") as HTMLInputElement;
    expect(chk.checked).toBe(true);
    fireEvent.change(within(s.d).getByLabelText("Perfil de color"), { target: { value: "us-swop-v2" } });
    fireEvent.click(chk);
    expect(chk.checked).toBe(false);
    fireEvent.click(within(s.d).getByRole("button", { name: "Exportar" }));
    await waitFor(() => expect(exportCalls({ request: spy })).toHaveLength(1));
    expect(exportCalls({ request: spy })[0]).toMatchObject({
      format: "pdf",
      pdfStandard: "pdf-x4",
      colorProfile: "us-swop-v2",
      convertImagesToCmyk: false,
    });

    const s2 = await renderExport({ tree: { "/tmp": [], [HOME]: [] } });
    await waitFor(() => expect((within(s2.d).getByRole("button", { name: "Exportar" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.change(within(s2.d).getByLabelText("Perfil de color"), { target: { value: "srgb" } });
    expect(within(s2.d).queryByLabelText("Convertir imágenes a CMYK")).toBeNull();
  });

  it("EXPORT_FAILED keeps the dialog open with the message", async () => {
    const s = await renderExport();
    vi.spyOn(s.hub, "request").mockImplementation(async (op: Record<string, unknown>) => {
      if (op.op === "export") throw new HubError("EXPORT_FAILED", "dpi máximo 1200");
      return { summary: {} } as never;
    });
    fireEvent.click(within(s.d).getByRole("radio", { name: "PNG" }));
    await waitFor(() => expect((within(s.d).getByRole("button", { name: "Exportar" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(within(s.d).getByRole("button", { name: "Exportar" }));
    const alert = await within(s.d).findByRole("alert");
    expect(alert.textContent).toContain("dpi máximo 1200");
    expect(screen.getByRole("dialog", { name: "Exportar" })).toBeTruthy();
  });

  it("Exportar stays disabled while the listing is for another format", async () => {
    const s = await renderExport();
    await waitFor(() => expect((within(s.d).getByRole("button", { name: "Exportar" }) as HTMLButtonElement).disabled).toBe(false));
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    s.api.listDir.mockImplementationOnce(async (d) => {
      await held;
      return { dir: d ?? HOME, parent: "/", entries: [] };
    });
    fireEvent.click(within(s.d).getByRole("radio", { name: "SVG" }));
    expect((within(s.d).getByRole("button", { name: "Exportar" }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => release());
    await waitFor(() => expect((within(s.d).getByRole("button", { name: "Exportar" }) as HTMLButtonElement).disabled).toBe(false));
  });

  it("a dpi outside 36–2400 disables Exportar", async () => {
    const s = await renderExport();
    fireEvent.click(within(s.d).getByRole("radio", { name: "PNG" }));
    fireEvent.change(within(s.d).getByLabelText("Otra resolución (dpi)"), { target: { value: "3000" } });
    expect((within(s.d).getByRole("button", { name: "Exportar" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(within(s.d).getByLabelText("Otra resolución (dpi)"), { target: { value: "2400" } });
    const px = pngPixels(297, 210, 2400);
    expect(within(s.d).getByText(`${px.width} × ${px.height} px`)).toBeTruthy();
  });
});

describe("acciones", () => {
  const key = (init: KeyboardEventInit) => fireEvent.keyDown(document.activeElement ?? document.body, init);

  it("Ctrl+I and Ctrl+E open the dialogs with a document; nothing without one", async () => {
    const { store, hub } = fakeStore();
    const api = fakeApi({ [HOME]: [] });
    render(<App store={store} api={api} />);
    key({ key: "i", code: "KeyI", ctrlKey: true });
    key({ key: "e", code: "KeyE", ctrlKey: true });
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(async () => {
      await store.open(hub.path);
    });
    key({ key: "i", code: "KeyI", ctrlKey: true });
    expect(await screen.findByRole("dialog", { name: "Importar" })).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    key({ key: "e", code: "KeyE", ctrlKey: true });
    expect(await screen.findByRole("dialog", { name: "Exportar" })).toBeTruthy();
  });
});
