import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createDocument, createRect, nodeBounds, type SceneNode, type VectorDocument } from "@vector/core";
import type { DocStore } from "../src/doc/doc-store";
import { DocStoreContext } from "../src/doc/store-context";
import { Selection } from "../src/edit/selection";
import { measureFrame } from "../src/tools/types";
import { AlignSection } from "../src/ui/AlignSection";
import { FakeDocStore } from "./fake-doc-store";

afterEach(cleanup);

const rect = (x: number, y: number, w = 10, h = 10) => createRect({ width: w, height: h, transform: { x, y, rotation: 0, scaleX: 1, scaleY: 1 } });

function setup(nodes: SceneNode[], selected: SceneNode[]) {
  const doc: VectorDocument = createDocument({ width: 200, height: 100 });
  doc.layers[0]!.children = nodes;
  const store = new FakeDocStore(doc);
  const selection = new Selection();
  selection.set(selected.map((n) => n.id));
  render(
    <DocStoreContext.Provider value={store as unknown as DocStore}>
      <AlignSection selection={selection} measure={{ current: measureFrame }} />
    </DocStoreContext.Provider>,
  );
  return { store, selection };
}

const btn = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;

describe("AlignSection", () => {
  it("has six align buttons, two distribute buttons and the target selector", () => {
    const a = rect(0, 0);
    setup([a], [a]);
    for (const name of ["Alinear a la izquierda", "Centrar horizontalmente", "Alinear a la derecha", "Alinear arriba", "Centrar verticalmente", "Alinear abajo", "Distribuir horizontalmente", "Distribuir verticalmente"]) {
      expect(btn(name)).toBeTruthy();
    }
    expect((screen.getByLabelText("Alinear a") as HTMLSelectElement).value).toBe("selection");
  });

  it("is disabled with fewer objects than it needs, but a single one can align or distribute to the page", () => {
    const a = rect(0, 0);
    const b = rect(30, 0);
    setup([a, b], [a]);
    expect(btn("Alinear a la izquierda").disabled).toBe(true);
    expect(btn("Distribuir horizontalmente").disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Alinear a"), { target: { value: "page" } });
    expect(btn("Alinear a la izquierda").disabled).toBe(false);
    expect(btn("Distribuir horizontalmente").disabled).toBe(false);
  });

  it("one click is one edit that aligns the selection", async () => {
    const a = rect(10, 0);
    const b = rect(50, 20);
    const { store } = setup([a, b], [a, b]);
    fireEvent.click(btn("Alinear a la derecha"));
    await waitFor(() => expect(store.execs).toHaveLength(1));
    expect(store.execs[0]!.label).toBe("Alinear");
    expect(nodeBounds(store.doc, a.id)!.x).toBeCloseTo(50, 9);
  });

  it("aligns to the page when asked to", async () => {
    const a = rect(10, 0);
    const { store } = setup([a], [a]);
    fireEvent.change(screen.getByLabelText("Alinear a"), { target: { value: "page" } });
    fireEvent.click(btn("Centrar horizontalmente"));
    await waitFor(() => expect(store.execs).toHaveLength(1));
    expect(nodeBounds(store.doc, a.id)!.x).toBeCloseTo(95, 9);
  });

  it("distributes three objects in one edit", async () => {
    const a = rect(0, 0);
    const b = rect(15, 0);
    const c = rect(100, 0);
    const { store } = setup([a, b, c], [a, b, c]);
    fireEvent.click(btn("Distribuir horizontalmente"));
    await waitFor(() => expect(store.execs).toHaveLength(1));
    expect(nodeBounds(store.doc, b.id)!.x).toBeCloseTo(50, 9);
  });

  it("distributes two objects across the page when Alinear a is Página", async () => {
    const a = rect(0, 0, 20, 10);
    const b = rect(30, 0, 20, 10);
    const { store } = setup([a, b], [a, b]);
    fireEvent.change(screen.getByLabelText("Alinear a"), { target: { value: "page" } });
    fireEvent.click(btn("Distribuir horizontalmente"));
    await waitFor(() => expect(store.execs).toHaveLength(1));
    expect(nodeBounds(store.doc, a.id)!.x).toBeCloseTo(160 / 3, 9);
    expect(nodeBounds(store.doc, b.id)!.x).toBeCloseTo((160 / 3) * 2 + 20, 9);
  });

  it("sends nothing when everything is already aligned", async () => {
    const a = rect(10, 0);
    const b = rect(10, 30);
    const { store } = setup([a, b], [a, b]);
    fireEvent.click(btn("Alinear a la izquierda"));
    await new Promise((r) => setTimeout(r, 10));
    expect(store.execs).toHaveLength(0);
  });
});
