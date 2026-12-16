import { describe, it, expect } from "vitest";
import { createDocument, createGroup, createRect } from "../src/model/factory";
import { DocumentSchema } from "../src/model/schema";
import { applyCommand } from "../src/commands/apply";
import { CommandError } from "../src/commands/types";
import { findNode } from "../src/model/tree";

describe("label color of layers and groups", () => {
  it("is optional: a document without it is valid and serializes without the key", () => {
    const doc = createDocument();
    expect(DocumentSchema.safeParse(doc).success).toBe(true);
    expect("labelColor" in doc.layers[0]!).toBe(false);
  });

  it("is set and cleared on a layer with updateLayer, and undone by the inverse", () => {
    const doc = createDocument();
    const id = doc.layers[0]!.id;
    const set = applyCommand(doc, { type: "updateLayer", id, patch: { labelColor: "#e5484d" } });
    expect(set.doc.layers[0]!.labelColor).toBe("#e5484d");
    expect(DocumentSchema.safeParse(set.doc).success).toBe(true);
    const cleared = applyCommand(set.doc, { type: "updateLayer", id, patch: { labelColor: null } });
    expect("labelColor" in cleared.doc.layers[0]!).toBe(false);
    const undone = applyCommand(set.doc, set.inverse);
    expect("labelColor" in undone.doc.layers[0]!).toBe(false);
  });

  it("is set on a group with updateNode", () => {
    const doc = createDocument();
    const g = createGroup([createRect({ width: 5, height: 5 })]);
    doc.layers[0]!.children = [g];
    const out = applyCommand(doc, { type: "updateNode", id: g.id, patch: { labelColor: "#30a46c" } }).doc;
    expect((findNode(out, g.id)!.node as { labelColor?: string }).labelColor).toBe("#30a46c");
    expect(DocumentSchema.safeParse(out).success).toBe(true);
  });

  it("rejects a value that is not a #rrggbb color", () => {
    const doc = createDocument();
    const id = doc.layers[0]!.id;
    for (const bad of ["rojo", "#fff", "#12345g", 7]) {
      expect(() => applyCommand(doc, { type: "updateLayer", id, patch: { labelColor: bad as string } })).toThrow(CommandError);
    }
  });

  it("is not accepted on shapes that are not groups", () => {
    const doc = createDocument();
    const r = createRect({ width: 5, height: 5 });
    doc.layers[0]!.children = [r];
    expect(() => applyCommand(doc, { type: "updateNode", id: r.id, patch: { labelColor: "#e5484d" } })).toThrow(CommandError);
  });
});
