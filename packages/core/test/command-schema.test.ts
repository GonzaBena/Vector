import { describe, expect, it } from "vitest";
import { CommandError, applyCommand, validateCommand, type Command } from "../src";
import { createDocument, createGroup, createLayer, createRect } from "../src/model/factory";

const red = { space: "rgb", r: 255, g: 0, b: 0, a: 1 } as const;

const samples: Command[] = [
  { type: "createNode", parentId: "l", node: createRect({ id: "r" }) },
  { type: "updateNode", id: "r", patch: { width: 5 } },
  { type: "deleteNode", id: "r" },
  { type: "moveNode", id: "r", parentId: "l", index: 0 },
  { type: "createLayer", layer: createLayer("x"), index: 0 },
  { type: "updateLayer", id: "l", patch: { name: "n" } },
  { type: "deleteLayer", id: "l" },
  { type: "moveLayer", id: "l", index: 0 },
  { type: "addVariable", variable: { name: "a", type: "color", value: red } },
  { type: "setVariable", name: "a", value: "x" },
  { type: "removeVariable", name: "a" },
  {
    type: "addAsset",
    asset: { id: "as", kind: "image", mime: "image/png", path: "assets/a.png", name: "a" },
  },
  { type: "removeAsset", id: "as" },
  { type: "updateDocument", patch: { name: "n" } },
  { type: "batch", label: "b", commands: [{ type: "deleteNode", id: "r" }, { type: "batch", commands: [] }] },
];

function code(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    if (e instanceof CommandError) return e.code;
    throw e;
  }
  return undefined;
}

describe("validateCommand", () => {
  it("covers all 15 command types", () => {
    expect(new Set(samples.map((s) => s.type)).size).toBe(15);
  });
  it("rejects non-integer index in moveLayer", () => {
    expect(code(() => validateCommand({ type: "moveLayer", id: "l", index: 1.5 }))).toBe("INVALID_COMMAND");
  });
  it.each(samples.map((s) => [s.type, s] as const))("accepts %s", (_t, cmd) => {
    expect(validateCommand(cmd)).toEqual(cmd);
  });
  it("returns the input as given (does not strip extra keys)", () => {
    const cmd = { type: "deleteNode", id: "r", extra: 1 };
    expect(validateCommand(cmd)).toBe(cmd);
  });
  it("rejects a missing node with a path mentioning node", () => {
    try {
      validateCommand({ type: "createNode", parentId: "x" });
      expect.unreachable();
    } catch (e) {
      expect((e as CommandError).code).toBe("INVALID_COMMAND");
      expect((e as CommandError).detail).toContain("node");
    }
  });
  it("rejects unknown types and non-objects", () => {
    expect(code(() => validateCommand({ type: "nope" }))).toBe("INVALID_COMMAND");
    expect(code(() => validateCommand(null))).toBe("INVALID_COMMAND");
  });
  it("validates nested batch children", () => {
    expect(code(() => validateCommand({ type: "batch", commands: [{ type: "deleteNode" }] }))).toBe("INVALID_COMMAND");
  });
});

describe("applyCommand validation", () => {
  it("throws CommandError, not TypeError, for malformed commands", () => {
    const doc = createDocument();
    expect(code(() => applyCommand(doc, { type: "updateNode" } as any))).toBe("INVALID_COMMAND");
    expect(code(() => applyCommand(doc, { type: "batch", commands: [{ type: "deleteLayer" }] } as any))).toBe(
      "INVALID_COMMAND",
    );
  });
  it("updateLayer rejects unknown keys", () => {
    const doc = createDocument();
    const id = doc.layers[0]!.id;
    expect(code(() => applyCommand(doc, { type: "updateLayer", id, patch: { name: "a", extra: 1 } } as any))).toBe(
      "INVALID_VALUE",
    );
  });
  it("updateDocument rejects nested unknown keys and stores the parsed value", () => {
    const doc = createDocument();
    expect(
      code(() => applyCommand(doc, { type: "updateDocument", patch: { page: { width: 1, height: 2, bleed: 3 } } } as any)),
    ).toBe("INVALID_VALUE");
    const ok = applyCommand(doc, { type: "updateDocument", patch: { page: { width: 1, height: 2 } } });
    expect(ok.doc.page).toEqual({ width: 1, height: 2 });
  });
  it("still works with groups in createNode", () => {
    const doc = createDocument();
    const r = applyCommand(doc, { type: "createNode", parentId: doc.layers[0]!.id, node: createGroup([createRect()]) });
    expect(r.doc.layers[0]!.children).toHaveLength(1);
  });
});
