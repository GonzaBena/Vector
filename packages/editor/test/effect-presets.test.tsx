import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  createDocument,
  createRect,
  defaultDropShadowEffect,
  defaultOutlineEffect,
  findNode,
  rgb,
  type EffectPreset,
  type NodeEffects,
  type VectorDocument,
} from "@vector/core";
import type { FileFlows } from "../src/actions/file";
import type { DocStore } from "../src/doc/doc-store";
import { DocStoreContext } from "../src/doc/store-context";
import { Selection } from "../src/edit/selection";
import type { EffectPresetsApi } from "../src/net/api";
import { EffectsDialog } from "../src/ui/dialogs/EffectsDialog";
import { setEffectPresetsApiForTest } from "../src/ui/effect-presets-store";
import { EffectsPanel } from "../src/ui/EffectsPanel";
import { PropertiesPanel } from "../src/ui/PropertiesPanel";
import { FakeDocStore } from "./fake-doc-store";

function makeFakePresetsApi(initial: EffectPreset[] = []): EffectPresetsApi {
  let list = [...initial];
  let seq = 1;
  return {
    list: async () => [...list],
    create: async (name: string, effects: NodeEffects) => {
      const now = Date.now() + seq;
      const preset: EffectPreset = { id: `fxp_${seq++}`, name, effects, createdAt: now, updatedAt: now };
      list = [preset, ...list];
      return { preset, presets: [...list] };
    },
    update: async (id: string, patch: { name?: string; effects?: NodeEffects }) => {
      const idx = list.findIndex((p) => p.id === id);
      if (idx === -1) throw new Error("not found");
      const next: EffectPreset = { ...list[idx]!, ...patch, updatedAt: Date.now() + seq++ };
      list = list.map((p, i) => (i === idx ? next : p));
      return { preset: next, presets: [...list] };
    },
    delete: async (id: string) => {
      list = list.filter((p) => p.id !== id);
      return [...list];
    },
  };
}

const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 0)));

afterEach(() => {
  cleanup();
  setEffectPresetsApiForTest(null);
});

describe("Saved Effect Presets Library UI", () => {
  it("applies a saved preset in 1 click from PropertiesPanel and converts RGB colors to CMYK", async () => {
    const preset: EffectPreset = {
      id: "fxp_sticker",
      name: "Sticker Funko",
      effects: {
        outline: { enabled: true, width: 2.5, color: rgb(255, 255, 255), distance: 1, fill: rgb(255, 255, 255) },
        dropShadow: defaultDropShadowEffect("rgb"),
      },
      createdAt: 100,
      updatedAt: 100,
    };
    setEffectPresetsApiForTest(makeFakePresetsApi([preset]));

    const doc: VectorDocument = createDocument({ name: "Caja CMYK", colorMode: "cmyk" });
    const rect = createRect({ width: 40, height: 40 });
    doc.layers[0]!.children.push(rect);

    const store = new FakeDocStore(doc);
    const selection = new Selection();
    selection.set([rect.id]);

    render(
      <DocStoreContext.Provider value={store as unknown as DocStore}>
        <EffectsPanel selection={selection} />
      </DocStoreContext.Provider>,
    );
    await settle();

    const applyBtn = screen.getByRole("button", { name: "Aplicar estilo Sticker Funko" });
    fireEvent.click(applyBtn);
    await settle();

    const updated = findNode(store.getSnapshot().document!, rect.id)!.node;
    expect(updated.effects?.outline?.width).toBe(2.5);
    expect(updated.effects?.outline?.color.space).toBe("cmyk");
    expect(updated.effects?.dropShadow?.color.space).toBe("cmyk");
  });

  it("saves, renames, updates, and deletes presets directly from EffectsDialog", async () => {
    setEffectPresetsApiForTest(makeFakePresetsApi([]));

    const doc: VectorDocument = createDocument({ name: "Fx", colorMode: "rgb" });
    const rect = createRect({
      width: 40,
      height: 40,
      effects: { outline: defaultOutlineEffect("rgb") },
    });
    doc.layers[0]!.children.push(rect);

    const store = new FakeDocStore(doc);
    const selection = new Selection();
    selection.set([rect.id]);
    const flows = { dismiss: () => {}, show: () => {} } as unknown as FileFlows;

    render(
      <DocStoreContext.Provider value={store as unknown as DocStore}>
        <EffectsDialog flows={flows} selection={selection} initialTab="outline" />
      </DocStoreContext.Provider>,
    );
    await settle();

    // Save current effects as a new preset
    fireEvent.click(screen.getByRole("button", { name: /\+ Guardar estilo/i }));
    const nameInput = screen.getByLabelText("Nombre del nuevo estilo");
    fireEvent.change(nameInput, { target: { value: "Mi Borde" } });
    fireEvent.keyDown(nameInput, { key: "Enter" });
    await settle();

    expect(screen.getByRole("button", { name: "Aplicar estilo Mi Borde" })).toBeTruthy();

    // Rename it
    fireEvent.click(screen.getByRole("button", { name: "Renombrar Mi Borde" }));
    const renameInput = screen.getByLabelText("Renombrar Mi Borde");
    fireEvent.change(renameInput, { target: { value: "Borde Pro" } });
    fireEvent.keyDown(renameInput, { key: "Enter" });
    await settle();

    expect(screen.getByRole("button", { name: "Aplicar estilo Borde Pro" })).toBeTruthy();

    // Delete it
    fireEvent.click(screen.getByRole("button", { name: "Eliminar Borde Pro" }));
    await settle();

    expect(screen.queryByRole("button", { name: "Aplicar estilo Borde Pro" })).toBeNull();
  });
});
