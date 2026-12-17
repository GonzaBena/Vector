import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createDocument, createImage, type VectorDocument } from "@vector/core";
import { App } from "../src/App";
import { FakeDocStore } from "./fake-doc-store";
import { idleApi } from "./fake-hub";

const SAMPLE_PREVIEW = {
  svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 60 60" width="60" height="60"><path d="M5 5L55 5L55 55L5 55Z" fill="rgba(220,40,40,1)"/><path d="M15 15L45 15L45 45L15 45Z" fill="rgba(30,90,210,1)"/></svg>',
  width: 60,
  height: 60,
  stats: {
    pathCount: 2,
    subpathCount: 2,
    pointCount: 8,
    colors: ["#dc2828", "#1e5ad2"],
    traceWidth: 128,
    traceHeight: 128,
    durationMs: 14,
  },
};

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/doc/trace-preview")) {
        return new Response(JSON.stringify(SAMPLE_PREVIEW), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({}), { status: 200, headers: { "Content-Type": "application/json" } });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function mountWithImage() {
  const doc: VectorDocument = createDocument({ name: "Caja", width: 200, height: 150 });
  doc.assets["img1"] = {
    id: "img1",
    kind: "image",
    mime: "image/png",
    path: "assets/logo.png",
    name: "logo.png",
    width: 128,
    height: 128,
  };
  const img = createImage("img1", { id: "node_img1", name: "logo.png", width: 60, height: 60 });
  doc.layers[0]!.children = [img];
  const store = new FakeDocStore(doc);
  const ops: Record<string, unknown>[] = [];
  (store as unknown as { op(o: Record<string, unknown>): Promise<unknown> }).op = async (o) => {
    ops.push(o);
    return { groupId: "g_traced_1", stats: SAMPLE_PREVIEW.stats };
  };
  render(<App store={store as never} api={idleApi} />);
  return { store, img, ops };
}

describe("Image Trace UI (Calco de imagen)", () => {
  it("opens from the Properties panel, previews paths/outlines, switches presets, and commits traceImage", async () => {
    const { ops } = mountWithImage();

    // Select the single image via Ctrl+A
    fireEvent.keyDown(window, { key: "a", ctrlKey: true });

    // Properties panel ImageSection exposes "Calco de imagen…"
    const btn = await screen.findByRole("button", { name: /Calco de imagen/ });
    fireEvent.click(btn);

    const dialog = screen.getByRole("dialog", { name: "Calco de imagen" });
    await waitFor(() => expect(within(dialog).getByText("trazados")).toBeTruthy());

    // Stats & SVG paths rendered
    expect(dialog.querySelectorAll("svg.trace-svg path")).toHaveLength(2);
    expect(within(dialog).getByLabelText("Paleta detectada").children).toHaveLength(2);

    // Switch to Outlines view (no re-fetch required)
    fireEvent.click(within(dialog).getByRole("button", { name: "Contornos" }));
    expect(dialog.querySelector("svg.trace-svg.outlines")).not.toBeNull();

    // Switch preset to B&N logo
    const presetSelect = within(dialog).getByLabelText("Preajuste") as HTMLSelectElement;
    fireEvent.change(presetSelect, { target: { value: "logo_bw" } });
    expect(within(dialog).getByRole("button", { name: "B&N" }).getAttribute("aria-pressed")).toBe("true");

    // Expand trace
    fireEvent.click(within(dialog).getByRole("button", { name: "Expandir trazado" }));
    await waitFor(() => expect(ops).toHaveLength(1));
    expect(ops[0]).toMatchObject({
      op: "traceImage",
      nodeId: "node_img1",
      options: expect.objectContaining({ preset: "logo_bw", mode: "bw", ignoreWhite: true }),
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
