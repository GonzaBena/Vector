import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createDocument, createImage, type VectorDocument } from "@vector/core";
import { App } from "../src/App";
import { FakeDocStore } from "./fake-doc-store";
import { idleApi } from "./fake-hub";

vi.mock("../src/edit/remove-bg-ai", () => ({
  runAiBackgroundMask: vi.fn(async (_blob: Blob, w: number, h: number) => {
    const mask = new Uint8ClampedArray(w * h);
    // Keep center 2x2 pixels of a 4x4 image
    for (let y = 1; y <= 2; y++) {
      for (let x = 1; x <= 2; x++) {
        mask[y * w + x] = 255;
      }
    }
    return mask;
  }),
}));

// Minimal valid 4x4 PNG bytes (only used to satisfy fetchAsset -> Blob)
const FAKE_PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

let origGetContext: typeof HTMLCanvasElement.prototype.getContext;
let origToBlob: typeof HTMLCanvasElement.prototype.toBlob;
let origToDataURL: typeof HTMLCanvasElement.prototype.toDataURL;

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(FAKE_PNG, { status: 200, headers: { "Content-Type": "image/png" } })),
  );
  vi.stubGlobal(
    "createImageBitmap",
    vi.fn(async () => ({ width: 4, height: 4, close: vi.fn() })),
  );
  vi.stubGlobal("URL", {
    ...URL,
    createObjectURL: vi.fn(() => "blob:mock-orig"),
    revokeObjectURL: vi.fn(),
  });

  // Minimal 2D context mock for jsdom pixel read/write
  const srcRgba = new Uint8ClampedArray(4 * 4 * 4);
  for (let i = 0; i < 16; i++) {
    srcRgba[i * 4] = 255;
    srcRgba[i * 4 + 1] = 255;
    srcRgba[i * 4 + 2] = 255;
    srcRgba[i * 4 + 3] = 255;
  }
  // Center red square (1..2, 1..2)
  for (const idx of [5, 6, 9, 10]) {
    srcRgba[idx * 4] = 220;
    srcRgba[idx * 4 + 1] = 20;
    srcRgba[idx * 4 + 2] = 20;
  }

  origGetContext = HTMLCanvasElement.prototype.getContext;
  origToBlob = HTMLCanvasElement.prototype.toBlob;
  origToDataURL = HTMLCanvasElement.prototype.toDataURL;

  HTMLCanvasElement.prototype.getContext = vi.fn(function (this: HTMLCanvasElement) {
    const base: Record<string, unknown> = {
      drawImage: vi.fn(),
      clearRect: vi.fn(),
      fillRect: vi.fn(),
      strokeRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      setTransform: vi.fn(),
      transform: vi.fn(),
      getTransform: vi.fn(() => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 })),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      bezierCurveTo: vi.fn(),
      closePath: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      clip: vi.fn(),
      setLineDash: vi.fn(),
      fillText: vi.fn(),
      getImageData: vi.fn(() => ({ data: new Uint8ClampedArray(srcRgba), width: 4, height: 4 })),
      createImageData: vi.fn((w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h })),
      putImageData: vi.fn(),
    };
    return base as unknown as CanvasRenderingContext2D;
  }) as unknown as typeof HTMLCanvasElement.prototype.getContext;

  HTMLCanvasElement.prototype.toDataURL = vi.fn(() => "data:image/png;base64,iVBORw0KGgo=");
  HTMLCanvasElement.prototype.toBlob = vi.fn((cb: BlobCallback) => {
    cb(new Blob([FAKE_PNG], { type: "image/png" }));
  });
});

afterEach(() => {
  cleanup();
  HTMLCanvasElement.prototype.getContext = origGetContext;
  HTMLCanvasElement.prototype.toBlob = origToBlob;
  HTMLCanvasElement.prototype.toDataURL = origToDataURL;
  vi.unstubAllGlobals();
});

function mountWithImage() {
  const doc: VectorDocument = createDocument({ name: "Rbg", width: 200, height: 150 });
  doc.assets["img1"] = {
    id: "img1",
    kind: "image",
    mime: "image/png",
    path: "assets/char.png",
    name: "char.png",
    width: 4,
    height: 4,
  };
  const img = createImage("img1", { id: "node_img1", name: "char.png", width: 40, height: 40 });
  doc.layers[0]!.children = [img];
  const store = new FakeDocStore(doc);
  const ops: Record<string, unknown>[] = [];
  (store as unknown as { op(o: Record<string, unknown>): Promise<unknown> }).op = async (o) => {
    ops.push(o);
    return { ids: ["node_img1"], assetId: "new_asset" };
  };
  render(<App store={store as never} api={idleApi} />);
  fireEvent.keyDown(window, { key: "a", ctrlKey: true });
  return { store, ops };
}

describe("Quitar fondo UI (RemoveBackgroundDialog)", () => {
  it("opens from ImageSection, runs AI mode, switches to Color mode, and commits replaceImageAsset with crop", async () => {
    const { ops } = mountWithImage();

    const btn = within(await screen.findByRole("group", { name: "Imagen" })).getByRole("button", { name: /Quitar fondo/ });
    fireEvent.click(btn);

    const dlg = screen.getByRole("dialog", { name: "Quitar fondo" });
    // Wait until AI mask resolves and stats appear
    await waitFor(() => expect(dlg.textContent).toContain("Fondo quitado: 75%"));
    expect(dlg.textContent).toContain("Recortada: 2 × 2 px");

    // Switch to Por color mode (instant flood-fill)
    fireEvent.click(within(dlg).getByRole("button", { name: "Por color" }));
    await waitFor(() => expect(dlg.textContent).toContain("#FFFFFF"));
    expect(dlg.textContent).toContain("Fondo quitado: 75%");

    // Apply -> sends replaceImageAsset with normalized crop { x: 0.25, y: 0.25, width: 0.5, height: 0.5 }
    fireEvent.click(within(dlg).getByRole("button", { name: "Aplicar" }));
    await waitFor(() => expect(ops).toHaveLength(1));
    expect(ops[0]).toMatchObject({
      op: "replaceImageAsset",
      nodeId: "node_img1",
      sourceAction: "replace",
      crop: { x: 0.25, y: 0.25, width: 0.5, height: 0.5 },
      label: "Quitar fondo",
    });
    expect(screen.queryByRole("dialog", { name: "Quitar fondo" })).toBeNull();
  });

  it("is accessible from the Imagen navbar menu", () => {
    mountWithImage();
    const nav = screen.getByRole("navigation", { name: "Menú principal" });
    fireEvent.click(within(nav).getByRole("button", { name: "Imagen" }));
    const item = within(screen.getByRole("menu", { name: "Imagen" })).getByRole("menuitem", { name: /Quitar fondo/ });
    expect((item as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(item);
    expect(screen.getByRole("dialog", { name: "Quitar fondo" })).toBeTruthy();
  });
});
