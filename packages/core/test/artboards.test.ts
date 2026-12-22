import { describe, expect, it } from "vitest";
import { strToU8, zipSync } from "fflate";
import { applyCommand } from "../src/commands/apply";
import type { Command } from "../src/commands/types";
import {
  addArtboardCommands,
  artboardAt,
  artboardsBounds,
  moveArtboardCommands,
  removeArtboardCommands,
} from "../src/edit/artboards";
import { snapTargets } from "../src/edit/snap";
import { resizePageRectCommands } from "../src/edit/page";
import { createDocument, createRect } from "../src/model/factory";
import { DocumentSchema } from "../src/model/schema";
import type { VectorDocument } from "../src/model/types";
import { summarizeDocument } from "../src/summary";
import { readVct } from "../src/vct/vct";

const run = (doc: VectorDocument, cmds: Command[]) => cmds.reduce((d, c) => applyCommand(d, c).doc, doc);
const tf = (x: number, y: number) => ({ x, y, rotation: 0, scaleX: 1, scaleY: 1 });
const ab = (id: string, x: number, y: number, w = 100, h = 50, name = id) => ({ id, name, x, y, width: w, height: h });

/** A document with three artboards (the first is the page) and one rect per artboard. */
function three(): VectorDocument {
  const d = createDocument({ width: 100, height: 50 });
  d.artboards[0] = ab("a0", 0, 0, 100, 50, "Mesa 1");
  d.artboards.push(ab("a1", 120, 0, 80, 40, "Mesa 2"), ab("a2", 0, 70, 60, 60, "Mesa 3"));
  d.layers[0]!.children = [
    createRect({ id: "r0", width: 10, height: 10, transform: tf(5, 5) }),
    createRect({ id: "r1", width: 10, height: 10, transform: tf(125, 5) }),
    createRect({ id: "r2", width: 10, height: 10, transform: tf(5, 75) }),
  ];
  return d;
}

describe("artboard model", () => {
  it("a new document has one artboard that matches the page", () => {
    const d = createDocument({ width: 100, height: 50 });
    expect(d.artboards).toHaveLength(1);
    expect(d.artboards[0]).toMatchObject({ name: "Mesa 1", x: 0, y: 0, width: 100, height: 50 });
    expect(DocumentSchema.safeParse(d).success).toBe(true);
  });

  it("is invalid when the first artboard drifts from the page or ids repeat", () => {
    const d = three();
    expect(DocumentSchema.safeParse(d).success).toBe(true);
    expect(DocumentSchema.safeParse({ ...d, artboards: [ab("a0", 5, 0), ...d.artboards.slice(1)] }).success).toBe(false);
    expect(DocumentSchema.safeParse({ ...d, artboards: [ab("a0", 0, 0, 99, 50), ...d.artboards.slice(1)] }).success).toBe(false);
    expect(DocumentSchema.safeParse({ ...d, artboards: [...d.artboards, ab("a1", 300, 0)] }).success).toBe(false);
    expect(DocumentSchema.safeParse({ ...d, artboards: [] }).success).toBe(false);
    // An artboard can't reuse a node's id.
    expect(DocumentSchema.safeParse({ ...d, artboards: [...d.artboards, ab("r0", 300, 0)] }).success).toBe(false);
  });

  it("summary always lists the artboards", () => {
    expect(summarizeDocument(createDocument()).artboards).toHaveLength(1);
    expect(summarizeDocument(three()).artboards?.map((a) => a.name)).toEqual(["Mesa 1", "Mesa 2", "Mesa 3"]);
  });
});

describe("artboard layout", () => {
  it("lays N equal artboards out row by row from the origin", () => {
    const d = createDocument({ width: 100, height: 50, artboards: { count: 5, columns: 2, gap: 10 } });
    expect(d.artboards.map((a) => [a.name, a.x, a.y])).toEqual([
      ["Mesa 1", 0, 0], ["Mesa 2", 110, 0], ["Mesa 3", 0, 60], ["Mesa 4", 110, 60], ["Mesa 5", 0, 120],
    ]);
    expect(d.page).toEqual({ width: 100, height: 50 });
    expect(DocumentSchema.safeParse(d).success).toBe(true);
    expect(createDocument({ artboards: { count: 3 } }).artboards.map((a) => a.x)).toEqual([0, 230, 460]);
    expect(createDocument({ artboards: { count: 999 } }).artboards).toHaveLength(64);
  });
});

describe("migration from v1", () => {
  const v1 = () => {
    const { artboards: _a, ...rest } = createDocument({ name: "Viejo", width: 90, height: 60 });
    return { ...rest, formatVersion: 1 };
  };
  const zip = (doc: object) => zipSync({ "document.json": strToU8(JSON.stringify(doc)) });

  it("a v1 file opens with its page as the single artboard", () => {
    const { document } = readVct(zip(v1()));
    expect(document.formatVersion).toBe(2);
    expect(document.artboards).toEqual([{ id: "mesa-1", name: "Mesa 1", x: 0, y: 0, width: 90, height: 60 }]);
    expect(document.page).toEqual({ width: 90, height: 60 });
    expect(document.name).toBe("Viejo");
  });

  it("keeps the rest of a v1 document (bleed, layers) as it was", () => {
    const old = { ...v1(), bleed: { top: 1, right: 2, bottom: 3, left: 4 } };
    const { document } = readVct(zip(old));
    expect(document.bleed).toEqual(old.bleed);
    expect(document.layers).toEqual(old.layers);
  });

  it("a v1 file without a page size is rejected", () => {
    const { page: _p, ...noPage } = v1();
    expect(() => readVct(zip(noPage))).toThrow(/INVALID_DOCUMENT|page/);
  });
});

describe("artboard commands", () => {
  it("addArtboard appends (never before the first), undoes, and rejects duplicate ids", () => {
    const d = createDocument({ width: 100, height: 50 });
    const r = applyCommand(d, { type: "addArtboard", artboard: ab("x", 120, 0), index: 0 });
    expect(r.doc.artboards.map((a) => a.id)).toEqual([d.artboards[0]!.id, "x"]);
    expect(applyCommand(r.doc, r.inverse).doc.artboards).toEqual(d.artboards);
    expect(() => applyCommand(r.doc, { type: "addArtboard", artboard: ab("x", 0, 90) })).toThrow(/DUPLICATE_ID/);
  });

  it("removeArtboard removes any but the first, and undoes", () => {
    const d = three();
    const r = applyCommand(d, { type: "removeArtboard", id: "a1" });
    expect(r.doc.artboards.map((a) => a.id)).toEqual(["a0", "a2"]);
    expect(applyCommand(r.doc, r.inverse).doc.artboards).toEqual(d.artboards);
    expect(() => applyCommand(d, { type: "removeArtboard", id: "a0" })).toThrow(/INVALID_COMMAND/);
    expect(() => applyCommand(d, { type: "removeArtboard", id: "nope" })).toThrow(/ARTBOARD_NOT_FOUND/);
  });

  it("updateArtboard patches, undoes, and keeps the page in step with the first", () => {
    const d = three();
    const moved = applyCommand(d, { type: "updateArtboard", id: "a1", patch: { x: 300, name: "Dorso" } });
    expect(moved.doc.artboards[1]).toMatchObject({ x: 300, name: "Dorso" });
    expect(applyCommand(moved.doc, moved.inverse).doc).toEqual(d);

    const resized = applyCommand(d, { type: "updateArtboard", id: "a0", patch: { width: 200, height: 90 } });
    expect(resized.doc.page).toEqual({ width: 200, height: 90 });
    expect(applyCommand(resized.doc, resized.inverse).doc).toEqual(d);
    // The first artboard can't leave the origin.
    expect(() => applyCommand(d, { type: "updateArtboard", id: "a0", patch: { x: 10 } })).toThrow();
    expect(() => applyCommand(d, { type: "updateArtboard", id: "a1", patch: { width: -1 } })).toThrow();
    expect(() => applyCommand(d, { type: "updateArtboard", id: "a1", patch: { id: "z" } as never })).toThrow();
  });

  it("updateDocument page resizes the first artboard and undoes together", () => {
    const d = three();
    const r = applyCommand(d, { type: "updateDocument", patch: { page: { width: 150, height: 80 } } });
    expect(r.doc.artboards[0]).toMatchObject({ width: 150, height: 80 });
    expect(applyCommand(r.doc, r.inverse).doc).toEqual(d);
  });

  it("resizing the page with a new origin carries the other artboards along", () => {
    const d = three();
    const out = run(d, resizePageRectCommands(d, { x: -10, y: -20, width: 120, height: 70 }));
    expect(out.page).toEqual({ width: 120, height: 70 });
    expect(out.artboards.map((a) => [a.x, a.y])).toEqual([[0, 0], [130, 20], [10, 90]]);
    expect(out.layers[0]!.children.map((n) => [n.transform.x, n.transform.y])).toEqual([[15, 25], [135, 25], [15, 95]]);
  });
});

describe("artboard helpers", () => {
  it("addArtboardCommands places it right of the rightmost, with a free name and the page size", () => {
    const d = three();
    const out = run(d, addArtboardCommands(d));
    const added = out.artboards[3]!;
    expect(added).toMatchObject({ name: "Mesa 4", x: 220, y: 0, width: 100, height: 50 });
    expect(added.id).toMatch(/^[a-z0-9]{10}$/);
    expect(addArtboardCommands(d, { width: 0 })).toEqual([]);
    const named = run(d, addArtboardCommands(d, { name: "Lomo", x: 1, y: 2, width: 5, height: 6, id: "lomo" }));
    expect(named.artboards[3]).toEqual(ab("lomo", 1, 2, 5, 6, "Lomo"));
  });

  it("removeArtboardCommands removes a middle artboard and leaves the artwork", () => {
    const d = three();
    const out = run(d, removeArtboardCommands(d, "a1"));
    expect(out.artboards.map((a) => a.id)).toEqual(["a0", "a2"]);
    expect(out.layers[0]!.children).toHaveLength(3);
  });

  it("removing the first promotes the next: it takes the origin, name and size", () => {
    const d = three();
    const cmds = removeArtboardCommands(d, "a0");
    const out = run(d, cmds);
    expect(DocumentSchema.safeParse(out).success).toBe(true);
    expect(out.artboards.map((a) => a.name)).toEqual(["Mesa 2", "Mesa 3"]);
    expect(out.artboards[0]).toMatchObject({ id: "a0", x: 0, y: 0, width: 80, height: 40 });
    expect(out.page).toEqual({ width: 80, height: 40 });
    // Everything shifted by the promoted artboard's old origin (-120, 0): Mesa 2's rect keeps its place in it.
    expect(out.artboards[1]).toMatchObject({ id: "a2", x: -120, y: 70 });
    expect(out.layers[0]!.children.map((n) => [n.transform.x, n.transform.y])).toEqual([[-115, 5], [5, 5], [-115, 75]]);
    // One undo step restores everything.
    const undone = applyCommand(d, { type: "batch", commands: cmds });
    expect(applyCommand(undone.doc, undone.inverse).doc).toEqual(d);
  });

  it("the last artboard can't be removed", () => {
    const d = createDocument();
    expect(removeArtboardCommands(d, d.artboards[0]!.id)).toEqual([]);
    expect(removeArtboardCommands(three(), "nope")).toEqual([]);
  });
});

describe("artboard geometry", () => {
  it("bounds hold every artboard and hit-testing picks the topmost", () => {
    const d = three();
    expect(artboardsBounds(d)).toEqual({ x: 0, y: 0, width: 200, height: 130 });
    expect(artboardsBounds(createDocument({ width: 30, height: 20 }))).toEqual({ x: 0, y: 0, width: 30, height: 20 });
    expect(artboardAt(d, { x: 130, y: 10 })?.id).toBe("a1");
    expect(artboardAt(d, { x: 10, y: 80 })?.id).toBe("a2");
    expect(artboardAt(d, { x: 110, y: 60 })).toBeNull();
  });

  it("moveArtboardCommands moves the artboard with the artwork centered in it, or alone", () => {
    const d = three();
    const withContent = run(d, moveArtboardCommands(d, "a1", 300, 10));
    expect(withContent.artboards[1]).toMatchObject({ x: 300, y: 10 });
    expect(withContent.layers[0]!.children.map((n) => [n.transform.x, n.transform.y])).toEqual([[5, 5], [305, 15], [5, 75]]);
    const alone = run(d, moveArtboardCommands(d, "a1", 300, 10, { withContent: false }));
    expect(alone.layers[0]!.children[1]!.transform.x).toBe(125);
    // The first artboard is the origin: it stays, and unknown or unchanged moves do nothing.
    expect(moveArtboardCommands(d, "a0", 50, 50)).toEqual([]);
    expect(moveArtboardCommands(d, "a1", 120, 0)).toEqual([]);
    expect(moveArtboardCommands(d, "nope", 1, 1)).toEqual([]);
  });

  it("snap targets include the edges and centers of every artboard", () => {
    const t = snapTargets(three(), []);
    for (const v of [0, 50, 100, 120, 160, 200]) expect(t.x).toContain(v);
    for (const v of [0, 25, 50, 20, 40, 70, 100, 130]) expect(t.y).toContain(v);
    // A single-artboard document keeps exactly the page's three lines per axis.
    const single = snapTargets(createDocument({ width: 100, height: 50 }), []);
    expect(single.x).toEqual([0, 50, 100]);
    expect(single.y).toEqual([0, 25, 50]);
  });
});
