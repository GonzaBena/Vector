import { describe, expect, it } from "vitest";
import { createDocument, createGroup, createRect, createText, summarizeDocument } from "../src";

describe("summarizeDocument", () => {
  it("summarizes a small box", () => {
    const doc = createDocument({ name: "Caja", width: 100, height: 50, colorMode: "cmyk" });
    const layer = doc.layers[0]!;
    layer.children = [
      createRect({ id: "r", name: "fondo", width: 10, height: 5, transform: { x: 2, y: 3, rotation: 0, scaleX: 1, scaleY: 1 } }),
      createGroup(
        [createText({ id: "t", content: "{{nombre}}", bindings: [{ property: "opacity", variable: "o" }] })],
        { id: "g", locked: true },
      ),
    ];
    doc.variables = [{ name: "nombre", type: "text", value: "TETE" }];
    const s = summarizeDocument(doc);
    expect(s).toMatchObject({ name: "Caja", colorMode: "cmyk", page: { width: 100, height: 50 }, assets: [] });
    expect(s.variables).toEqual(doc.variables);
    const l = s.layers[0]!;
    expect(l).toMatchObject({ id: layer.id, type: "layer", name: layer.name, bounds: null, visible: true, locked: false });
    expect(l.children!.map((c) => c.id)).toEqual(["r", "g"]);
    const [r, g] = l.children!;
    expect(r!.bounds).toEqual({ x: 2, y: 3, width: 10, height: 5 });
    expect(r!.name).toBe("fondo");
    expect(r!).not.toHaveProperty("bindings");
    expect(g!.locked).toBe(true);
    const t = g!.children![0]!;
    expect(t.text).toBe("TETE");
    expect(t.bounds).toBeNull(); // no fonts -> no layout
    expect(t.bindings).toEqual([{ property: "opacity", variable: "o" }]);
  });
});
