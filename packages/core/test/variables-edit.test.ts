import { describe, expect, it } from "vitest";
import { applyCommand } from "../src/commands/apply";
import { CommandError } from "../src/commands/types";
import { rgb } from "../src/color";
import { createDocument, createGroup, createImage, createRect, createText } from "../src/model/factory";
import { findNode } from "../src/model/tree";
import type { SceneNode, Variable, VectorDocument } from "../src/model/types";
import { removeVariableCommands, renameVariableCommands, resolveDocument, variableUsage } from "../src/index";

const RED = rgb(200, 30, 40);

function docWith(children: SceneNode[], variables: Variable[]): VectorDocument {
  const d = createDocument();
  d.layers[0]!.children = children;
  d.variables = variables;
  d.assets = {
    img1: { id: "img1", kind: "image", mime: "image/png", path: "a/img1.png", name: "img1", width: 4, height: 3 },
    img2: { id: "img2", kind: "image", mime: "image/png", path: "a/img2.png", name: "img2", width: 3, height: 4 },
  };
  return d;
}

const VARS: Variable[] = [
  { name: "fondo", type: "color", value: RED },
  { name: "numero", type: "text", value: "07" },
  { name: "ancho", type: "number", value: 25 },
];

function sample() {
  const rect = createRect({ bindings: [{ property: "style.fill", variable: "fondo" }] });
  const text = createText({ content: "#{{numero}} {{numero_x}} {{ numero }}", bindings: [{ property: "opacity", variable: "numero" }] });
  const inGroup = createText({ content: "{{numero}}" });
  const group = createGroup([inGroup]);
  const plain = createRect();
  return { rect, text, inGroup, group, plain, doc: docWith([rect, text, group, plain], VARS) };
}

describe("variableUsage", () => {
  it("lists binding and text users in document order, at any depth", () => {
    const { rect, text, inGroup, doc } = sample();
    expect(variableUsage(doc, "numero")).toEqual([text.id, inGroup.id]);
    expect(variableUsage(doc, "fondo")).toEqual([rect.id]);
    expect(variableUsage(doc, "nada")).toEqual([]);
  });
});

describe("renameVariableCommands", () => {
  it("renames {{name}} inside a group too", () => {
    const inner = createText({ content: "{{numero}}!" });
    const doc = docWith([createGroup([inner])], VARS);
    const next = applyCommand(doc, renameVariableCommands(doc, "numero", "folio")).doc;
    expect((findNode(next, inner.id)!.node as { content: string }).content).toBe("{{folio}}!");
  });

  it("renames in place, rewrites bindings and exact tokens, and resolves the same", () => {
    const rect = createRect({ bindings: [{ property: "radius", variable: "ancho" }] });
    const text = createText({ content: "#{{ancho}} {{ancho_x}}" });
    const doc = docWith([rect, text], VARS);
    const next = applyCommand(doc, renameVariableCommands(doc, "ancho", "num")).doc;
    expect(next.variables.map((v) => v.name)).toEqual(["fondo", "numero", "num"]);
    expect(findNode(next, rect.id)!.node.bindings).toEqual([{ property: "radius", variable: "num" }]);
    expect((findNode(next, text.id)!.node as { content: string }).content).toBe("#{{num}} {{ancho_x}}");
    const a = resolveDocument(doc).doc;
    const b = resolveDocument(next).doc;
    expect(findNode(b, rect.id)!.node).toEqual({ ...findNode(a, rect.id)!.node, bindings: [{ property: "radius", variable: "num" }] });
    expect((findNode(b, text.id)!.node as { content: string }).content).toBe((findNode(a, text.id)!.node as { content: string }).content);
  });

  it("keeps the list position of a middle variable", () => {
    const { doc } = sample();
    const next = applyCommand(doc, renameVariableCommands(doc, "numero", "folio")).doc;
    expect(next.variables.map((v) => v.name)).toEqual(["fondo", "folio", "ancho"]);
  });

  it("fails with VARIABLE_EXISTS and INVALID_VALUE", () => {
    const { doc } = sample();
    expect(() => renameVariableCommands(doc, "numero", "fondo")).toThrowError(expect.objectContaining({ code: "VARIABLE_EXISTS" }));
    expect(() => renameVariableCommands(doc, "numero", "Num")).toThrowError(expect.objectContaining({ code: "INVALID_VALUE" }));
    expect(() => renameVariableCommands(doc, "numero", "1x")).toThrow(CommandError);
  });
});

describe("removeVariableCommands", () => {
  it("leaves the resolved color and text, and the document resolves the same", () => {
    const { rect, text, inGroup, doc } = sample();
    const before = resolveDocument(doc).doc;
    const rm = applyCommand(doc, removeVariableCommands(doc, "fondo")).doc;
    expect(rm.variables.map((v) => v.name)).toEqual(["numero", "ancho"]);
    const r = findNode(rm, rect.id)!.node;
    expect(r.style.fill).toEqual(RED);
    expect(r.bindings).toEqual([]);

    const rm2 = applyCommand(doc, removeVariableCommands(doc, "numero")).doc;
    expect((findNode(rm2, text.id)!.node as { content: string }).content).toBe("#07 {{numero_x}} 07");
    expect(findNode(rm2, text.id)!.node.bindings).toEqual([]);
    expect((findNode(rm2, inGroup.id)!.node as { content: string }).content).toBe("07");
    const after = resolveDocument(rm2).doc;
    // The text's opacity binding failed (text variable): nothing to preserve, the text is the same.
    expect((findNode(after, text.id)!.node as { content: string }).content).toBe((findNode(before, text.id)!.node as { content: string }).content);
  });

  it("writes numbers like interpolate and each bound property", () => {
    const rect = createRect({
      width: 5,
      bindings: [
        { property: "radius", variable: "ancho" },
        { property: "width", variable: "ancho" },
        { property: "opacity", variable: "ancho" },
      ],
    });
    const text = createText({ content: "{{ancho}} mm" });
    const doc = docWith([rect, text], [{ name: "ancho", type: "number", value: 0.5 }]);
    const next = applyCommand(doc, removeVariableCommands(doc, "ancho")).doc;
    const r = findNode(next, rect.id)!.node as typeof rect;
    expect(r.width).toBe(0.5);
    expect(r.radius).toEqual([0.5, 0.5, 0.5, 0.5]);
    expect(r.opacity).toBe(0.5);
    expect((findNode(next, text.id)!.node as { content: string }).content).toBe("0.5 mm");
    expect(resolveDocument(next).doc.layers).toEqual(resolveDocument(doc).doc.layers.map((l) => ({
      ...l,
      children: l.children.map((c) => ({ ...c, bindings: [] })),
    })));
  });

  it("an image node keeps the resolved asset", () => {
    const img = createImage("img1", { bindings: [{ property: "asset", variable: "foto" }] });
    const doc = docWith([img], [{ name: "foto", type: "image", value: "img2" }]);
    const next = applyCommand(doc, removeVariableCommands(doc, "foto")).doc;
    const n = findNode(next, img.id)!.node as typeof img;
    expect(n.asset).toBe("img2");
    expect(n.bindings).toEqual([]);
  });

  it("a stroke color binding keeps the color in the stroke", () => {
    const rect = createRect({ bindings: [{ property: "style.stroke.color", variable: "fondo" }] });
    const doc = docWith([rect], VARS);
    const next = applyCommand(doc, removeVariableCommands(doc, "fondo")).doc;
    expect(findNode(next, rect.id)!.node.style.stroke!.color).toEqual(RED);
  });

  it("keeps both values when one variable is bound to transform.x and transform.y", () => {
    const rect = createRect({
      bindings: [
        { property: "transform.x", variable: "pos" },
        { property: "transform.y", variable: "pos" },
      ],
    });
    const doc = docWith([rect], [{ name: "pos", type: "number", value: 7 }]);
    const next = applyCommand(doc, removeVariableCommands(doc, "pos")).doc;
    const t = (findNode(next, rect.id)!.node as typeof rect).transform;
    expect([t.x, t.y]).toEqual([7, 7]);
    expect(resolveDocument(next).doc.layers).toEqual(resolveDocument(doc).doc.layers.map((l) => ({
      ...l,
      children: l.children.map((c) => ({ ...c, bindings: [] })),
    })));
  });

  it("a fill bound to a then b: removing b leaves the resolved fill unchanged", () => {
    const BLUE = rgb(0, 0, 255);
    const rect = createRect({
      bindings: [
        { property: "style.fill", variable: "a" },
        { property: "style.fill", variable: "b" },
      ],
    });
    const doc = docWith([rect], [
      { name: "a", type: "color", value: RED },
      { name: "b", type: "color", value: BLUE },
    ]);
    const next = applyCommand(doc, removeVariableCommands(doc, "b")).doc;
    expect(resolveDocument(next).doc.layers[0]!.children[0]!.style.fill).toEqual(BLUE);
    expect(resolveDocument(doc).doc.layers[0]!.children[0]!.style.fill).toEqual(BLUE);
  });

  it("another variable's later binding of the same property keeps winning", () => {
    const BLUE = rgb(0, 0, 255);
    const rect = createRect({
      bindings: [
        { property: "style.fill", variable: "a" },
        { property: "style.fill", variable: "b" },
      ],
    });
    const doc = docWith([rect], [
      { name: "a", type: "color", value: RED },
      { name: "b", type: "color", value: BLUE },
    ]);
    const next = applyCommand(doc, removeVariableCommands(doc, "a")).doc;
    expect(resolveDocument(next).doc.layers[0]!.children[0]!.style.fill).toEqual(BLUE);
  });
});
