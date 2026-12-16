import { describe, it, expect } from "vitest";
import { createDocument, createRect } from "../src/model/factory";
import { DocumentSchema } from "../src/model/schema";
import type { VectorDocument } from "../src/model/types";
import { applyCommand } from "../src/commands/apply";
import { CommandError, type Command } from "../src/commands/types";
import { addGuideCommand, deleteGuideCommand, moveGuideCommand } from "../src/edit/guides";
import { snapBox, snapPoint, snapTargets } from "../src/edit/snap";
import { exportSvg } from "../src/export/svg";
import { FontLibrary } from "../src/text/fonts";
import { readVct, writeVct } from "../src/vct/vct";

const run = (doc: VectorDocument, cmd: Command) => applyCommand(doc, cmd);

describe("guides in the document", () => {
  it("are optional: a document without them is valid and has no key", () => {
    const doc = createDocument();
    expect(DocumentSchema.safeParse(doc).success).toBe(true);
    expect("guides" in doc).toBe(false);
  });

  it("add, move and delete are undoable commands", () => {
    const doc = createDocument();
    const added = run(doc, addGuideCommand(doc, { id: "g1", axis: "x", at: 40 }));
    expect(added.doc.guides).toEqual([{ id: "g1", axis: "x", at: 40 }]);
    const moved = run(added.doc, moveGuideCommand(added.doc, "g1", 55.5));
    expect(moved.doc.guides).toEqual([{ id: "g1", axis: "x", at: 55.5 }]);
    expect(run(moved.doc, moved.inverse).doc.guides).toEqual([{ id: "g1", axis: "x", at: 40 }]);
    const deleted = run(moved.doc, deleteGuideCommand(moved.doc, "g1"));
    expect("guides" in deleted.doc).toBe(false);
    expect(run(deleted.doc, deleted.inverse).doc.guides).toEqual([{ id: "g1", axis: "x", at: 55.5 }]);
    expect("guides" in run(added.doc, added.inverse).doc).toBe(false);
  });

  it("keeps the other guides when one is deleted", () => {
    let doc = createDocument();
    doc = run(doc, addGuideCommand(doc, { id: "a", axis: "x", at: 1 })).doc;
    doc = run(doc, addGuideCommand(doc, { id: "b", axis: "y", at: 2 })).doc;
    doc = run(doc, deleteGuideCommand(doc, "a")).doc;
    expect(doc.guides).toEqual([{ id: "b", axis: "y", at: 2 }]);
  });

  it("moving or deleting an unknown guide, or adding a repeated id, is an error", () => {
    const doc = run(createDocument(), { type: "updateDocument", patch: { guides: [{ id: "g1", axis: "x", at: 1 }] } }).doc;
    expect(() => moveGuideCommand(doc, "nope", 3)).toThrow(CommandError);
    expect(() => deleteGuideCommand(doc, "nope")).toThrow(CommandError);
    expect(() => addGuideCommand(doc, { id: "g1", axis: "y", at: 9 })).toThrow(CommandError);
  });

  it("rejects a guide with a bad axis or a position that is not a finite number", () => {
    const doc = createDocument();
    for (const guide of [{ id: "g", axis: "z", at: 1 }, { id: "g", axis: "x", at: Number.NaN }, { id: "", axis: "x", at: 1 }]) {
      expect(() => run(doc, { type: "updateDocument", patch: { guides: [guide] } } as unknown as Command)).toThrow(CommandError);
    }
  });

  it("survive a save and a reload of the .vct file", () => {
    const doc = createDocument();
    const withGuides = run(doc, addGuideCommand(doc, { id: "g1", axis: "y", at: 12.25 })).doc;
    const back = readVct(writeVct({ document: withGuides, assets: new Map() })).document;
    expect(back.guides).toEqual([{ id: "g1", axis: "y", at: 12.25 }]);
    const plain = readVct(writeVct({ document: doc, assets: new Map() })).document;
    expect("guides" in plain).toBe(false);
  });
});

describe("snapping to guides", () => {
  it("adds the guides' positions to the snap targets", () => {
    const doc = run(createDocument({ width: 100, height: 100 }), {
      type: "updateDocument",
      patch: { guides: [{ id: "a", axis: "x", at: 33 }, { id: "b", axis: "y", at: 71 }] },
    }).doc;
    const t = snapTargets(doc, []);
    expect(t.x).toContain(33);
    expect(t.y).toContain(71);
    expect(t.x).not.toContain(71);
    expect(snapPoint({ x: 33.5, y: 10 }, t, 1).p.x).toBe(33);
    const box = snapBox({ x: 30.4, y: 0, width: 5, height: 5 }, t, 1);
    // The box's center (32.9) is the closest thing to the guide at 33.
    expect(box.dx).toBeCloseTo(0.1, 9);
  });

  it("does not need any guides: the targets are the page's and the objects' as before", () => {
    const doc = createDocument({ width: 100, height: 50 });
    doc.layers[0]!.children = [createRect({ width: 10, height: 10 })];
    expect(snapTargets(doc, []).x).toEqual([0, 50, 100, 0, 5, 10]);
  });
});

describe("export ignores guides", () => {
  it("gives the same SVG with and without them", () => {
    const doc = createDocument({ width: 100, height: 50 });
    doc.layers[0]!.children = [createRect({ width: 10, height: 10 })];
    const withGuides = run(doc, addGuideCommand(doc, { id: "g", axis: "x", at: 20 })).doc;
    const opts = { assets: new Map<string, Uint8Array>(), fonts: new FontLibrary() };
    expect(exportSvg(withGuides, opts)).toBe(exportSvg(doc, opts));
  });
});
