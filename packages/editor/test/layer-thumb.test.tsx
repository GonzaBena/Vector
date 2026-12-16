import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { createDocument, createGroup, createLayer, createRect, rgb, toCssColor, type SceneNode, type VectorDocument } from "@vector/core";
import type { DocStore } from "../src/doc/doc-store";
import { DocStoreContext } from "../src/doc/store-context";
import { Selection } from "../src/edit/selection";
import { LayersPanel } from "../src/ui/LayersPanel";
import { MAX_THUMB_BOXES, thumbBoxes } from "../src/ui/LayerThumb";
import { FakeDocStore } from "./fake-doc-store";
import { recordingContext, type RecordingContext } from "./recording-ctx";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const at = (x: number, y: number) => ({ x, y, rotation: 0, scaleX: 1, scaleY: 1 });
const red = rgb(255, 0, 0);

function docWith(...children: SceneNode[]): VectorDocument {
  const doc = createDocument({ width: 100, height: 50 });
  doc.layers[0]!.children = children;
  return doc;
}

describe("thumbBoxes", () => {
  it("lists a layer's visible objects with their page bounds and fill", () => {
    const r = createRect({ width: 20, height: 10, transform: at(5, 6), style: { fill: red, stroke: null } });
    const hidden = createRect({ width: 5, height: 5, visible: false });
    const doc = docWith(r, hidden);
    expect(thumbBoxes(doc, doc.layers[0]!)).toEqual([{ x: 5, y: 6, width: 20, height: 10, color: toCssColor(red) }]);
  });

  it("walks into groups, in the group's page space, and a group row shows only its own children", () => {
    const inner = createRect({ width: 4, height: 4, transform: at(1, 1), style: { fill: red, stroke: null } });
    const g = createGroup([inner], { transform: at(10, 20) });
    const other = createRect({ width: 9, height: 9 });
    const doc = docWith(g, other);
    expect(thumbBoxes(doc, g)).toEqual([{ x: 11, y: 21, width: 4, height: 4, color: toCssColor(red) }]);
    expect(thumbBoxes(doc, doc.layers[0]!)).toHaveLength(2);
  });

  it("falls back to the stroke color, then to grey, for an object without fill", () => {
    const stroked = createRect({ width: 4, height: 4, style: { fill: null, stroke: { color: red, width: 1, cap: "butt", join: "miter", dash: [] } } });
    const bare = createRect({ width: 4, height: 4, style: { fill: null, stroke: null } });
    const doc = docWith(stroked, bare);
    const [a, b] = thumbBoxes(doc, doc.layers[0]!);
    expect(a!.color).toBe(toCssColor(red));
    expect(b!.color).toBe("#8a8d96");
  });

  it("is empty for an empty layer and caps the work on a huge one", () => {
    const empty = createDocument();
    expect(thumbBoxes(empty, empty.layers[0]!)).toEqual([]);
    const many = docWith(...Array.from({ length: MAX_THUMB_BOXES + 50 }, () => createRect({ width: 1, height: 1 })));
    expect(thumbBoxes(many, many.layers[0]!)).toHaveLength(MAX_THUMB_BOXES);
  });
});

describe("layer thumbnails in the panel", () => {
  function mount(doc: VectorDocument) {
    const contexts: RecordingContext[] = [];
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => {
      const c = recordingContext(24, 24);
      contexts.push(c);
      return c as unknown as CanvasRenderingContext2D;
    });
    const store = new FakeDocStore(doc);
    render(
      <DocStoreContext.Provider value={store as unknown as DocStore}>
        <LayersPanel selection={new Selection()} />
      </DocStoreContext.Provider>,
    );
    return { contexts, store };
  }

  it("gives every row a small canvas drawn with its objects", () => {
    const doc = docWith(createRect({ width: 20, height: 10, style: { fill: red, stroke: null } }));
    const extra = createLayer("Otra");
    doc.layers.push(extra);
    const { contexts } = mount(doc);
    const rows = screen.getAllByRole("treeitem");
    expect(rows.length).toBe(3);
    for (const li of rows) expect(li.querySelector("canvas.thumb")).not.toBeNull();
    const fills = contexts.flatMap((c) => c.calls.filter((x) => x.name === "fillRect" || x.name === "fill"));
    expect(fills.length).toBeGreaterThan(0);
  });

  it("does not make the row's name or accessible text change", () => {
    const doc = docWith(createRect({ width: 20, height: 10, name: "foto" }));
    mount(doc);
    expect(screen.getAllByRole("treeitem").map((li) => li.querySelector(".name")!.textContent)).toEqual(["Capa 1", "foto"]);
    const thumbs = document.querySelectorAll("canvas.thumb");
    expect(thumbs.length).toBe(2);
    for (const c of thumbs) expect(c.getAttribute("aria-hidden")).toBe("true");
  });
});
