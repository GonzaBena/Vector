import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { rgb } from "../src/color";
import {
  createDocument,
  createEllipse,
  createGroup,
  createImage,
  createRect,
  createText,
} from "../src/model/factory";
import { DocumentSchema } from "../src/model/schema";
import { findNode } from "../src/model/tree";
import type { ImageNode, RectNode, SceneNode, TextNode, Variable, VectorDocument } from "../src/model/types";
import { FontLibrary } from "../src/text/fonts";
import { interpolate, resolveDocument } from "../src/index";

const readFixture = (n: string) => new Uint8Array(readFileSync(fileURLToPath(new URL(`./fixtures/fonts/${n}`, import.meta.url))));
const lib = new FontLibrary();
lib.add("f1", readFixture("NotoSans-Regular.ttf"));
lib.add("f2", readFixture("NotoSans-Bold.ttf"));

const FONDO = rgb(200, 30, 40);
const vars: Variable[] = [
  { name: "numero", type: "text", value: "07" },
  { name: "nombre", type: "text", value: "TETE" },
  { name: "fondo", type: "color", value: FONDO },
  { name: "foto", type: "image", value: "img2" },
  { name: "ancho", type: "number", value: 25 },
];

function docWith(children: SceneNode[], extra: Partial<VectorDocument> = {}): VectorDocument {
  const d = createDocument();
  d.layers[0]!.children = children;
  d.variables = vars;
  d.assets = {
    img1: { id: "img1", kind: "image", mime: "image/png", path: "a/img1.png", name: "img1", width: 400, height: 300 },
    img2: { id: "img2", kind: "image", mime: "image/png", path: "a/img2.png", name: "img2", width: 300, height: 400 },
  };
  return { ...d, ...extra };
}
const get = <T extends SceneNode>(d: VectorDocument, id: string) => findNode(d, id)!.node as T;

describe("interpolate", () => {
  it("interpolates", () => expect(interpolate("#{{numero}} {{ nombre }}", vars).text).toBe("#07 TETE"));
  it("missing stays literal", () =>
    expect(interpolate("{{nope}}", vars)).toEqual({ text: "{{nope}}", missing: ["nope"], mismatched: [] }));
  it("color in text is mismatch", () => expect(interpolate("{{fondo}}", vars).mismatched).toEqual(["fondo"]));
  it("numbers stringify; image mismatched; names listed once in order", () => {
    const r = interpolate("{{ancho}}{{foto}}{{b}}{{a}}{{b}}{{foto}}", vars);
    expect(r).toEqual({ text: "25{{foto}}{{b}}{{a}}{{b}}{{foto}}", missing: ["b", "a"], mismatched: ["foto"] });
  });
  it("invalid names are left literal and not reported", () => {
    expect(interpolate("{{Nope}} {{1a}} {{}} {{ a b }}", vars)).toEqual({
      text: "{{Nope}} {{1a}} {{}} {{ a b }}",
      missing: [],
      mismatched: [],
    });
  });
});

describe("resolveDocument bindings", () => {
  it("color binding", () => {
    const r = createRect({ id: "r", bindings: [{ property: "style.fill", variable: "fondo" }] });
    const out = resolveDocument(docWith([r]));
    expect(get<RectNode>(out.doc, "r").style.fill).toEqual(FONDO);
    expect(out.issues).toEqual([]);
  });
  it("binding type mismatch keeps value and reports", () => {
    const r = createRect({ id: "r", width: 33, bindings: [{ property: "width", variable: "nombre" }] });
    const out = resolveDocument(docWith([r]));
    expect(get<RectNode>(out.doc, "r").width).toBe(33);
    expect(out.issues).toHaveLength(1);
    expect(out.issues[0]).toMatchObject({ nodeId: "r", kind: "type_mismatch" });
    expect(out.issues[0]!.detail).toContain("nombre");
  });
  it("unknown variable → missing_variable", () => {
    const r = createRect({ id: "r", bindings: [{ property: "opacity", variable: "nope" }] });
    const out = resolveDocument(docWith([r]));
    expect(get<RectNode>(out.doc, "r").opacity).toBe(1);
    expect(out.issues).toEqual([{ nodeId: "r", kind: "missing_variable", detail: expect.stringContaining("nope") }]);
  });
  it("number bindings: width, radius (4 corners), transform", () => {
    const r = createRect({
      id: "r",
      bindings: [
        { property: "width", variable: "ancho" },
        { property: "radius", variable: "ancho" },
        { property: "transform.rotation", variable: "ancho" },
      ],
    });
    const n = get<RectNode>(resolveDocument(docWith([r])).doc, "r");
    expect(n.width).toBe(25);
    expect(n.radius).toEqual([25, 25, 25, 25]);
    expect(n.transform.rotation).toBe(25);
  });
  it("stroke color binding on a null stroke → type_mismatch, unchanged", () => {
    const r = createRect({ id: "r", bindings: [{ property: "style.stroke.color", variable: "fondo" }] });
    r.style = { ...r.style, stroke: null };
    const out = resolveDocument(docWith([r]));
    expect(get<RectNode>(out.doc, "r").style.stroke).toBeNull();
    expect(out.issues).toEqual([{ nodeId: "r", kind: "type_mismatch", detail: expect.stringContaining("fondo") }]);
  });
  it("stroke color binding applies when stroke exists", () => {
    const r = createRect({ id: "r", bindings: [{ property: "style.stroke.color", variable: "fondo" }] });
    expect(get<RectNode>(resolveDocument(docWith([r])).doc, "r").style.stroke!.color).toEqual(FONDO);
  });
  it("asset binding on a non-image node → type_mismatch", () => {
    const r = createRect({ id: "r", bindings: [{ property: "asset", variable: "foto" }] });
    const out = resolveDocument(docWith([r]));
    expect(out.issues).toEqual([{ nodeId: "r", kind: "type_mismatch", detail: expect.stringContaining("foto") }]);
  });
  it("asset binding to an unknown asset id → type_mismatch, unchanged", () => {
    const i = createImage("img1", { id: "i", fit: "keep", bindings: [{ property: "asset", variable: "foto" }] });
    const d = docWith([i]);
    d.variables = [{ name: "foto", type: "image", value: "ghost" }];
    const out = resolveDocument(d);
    expect(get<ImageNode>(out.doc, "i").asset).toBe("img1");
    expect(out.issues).toEqual([
      { nodeId: "i", kind: "type_mismatch", detail: expect.stringMatching(/foto.*asset not found/) },
    ]);
  });
  it("asset binding to a non-image asset → type_mismatch, unchanged", () => {
    const i = createImage("img1", { id: "i", fit: "keep", bindings: [{ property: "asset", variable: "foto" }] });
    const d = docWith([i]);
    d.assets = { ...d.assets, doc1: { id: "doc1", kind: "pdf", mime: "application/pdf", path: "a/doc1.pdf", name: "doc1" } };
    d.variables = [{ name: "foto", type: "image", value: "doc1" }];
    const out = resolveDocument(d);
    expect(get<ImageNode>(out.doc, "i").asset).toBe("img1");
    expect(out.issues).toEqual([
      { nodeId: "i", kind: "type_mismatch", detail: expect.stringMatching(/foto.*asset is not an image/) },
    ]);
  });
  it("asset binding on image swaps asset", () => {
    const i = createImage("img1", { id: "i", fit: "keep", bindings: [{ property: "asset", variable: "foto" }] });
    expect(get<ImageNode>(resolveDocument(docWith([i])).doc, "i").asset).toBe("img2");
  });
});

describe("resolveDocument image fit", () => {
  const clipDoc = (fit: ImageNode["fit"], extra: Partial<ImageNode> = {}) => {
    const mask = createRect({ id: "m", width: 40, height: 60 });
    const img = createImage("img1", {
      id: "i",
      fit,
      width: 7,
      height: 9,
      transform: { x: 3, y: 4, rotation: 30, scaleX: 2, scaleY: 2 },
      ...extra,
    });
    return docWith([createGroup([mask, img], { id: "g", clip: true })]);
  };
  it("image fill covers mask", () => {
    const n = get<ImageNode>(resolveDocument(clipDoc("fill")).doc, "i");
    expect(n.width).toBeCloseTo(80);
    expect(n.height).toBeCloseTo(60);
    expect(n.transform).toEqual({ x: expect.closeTo(-20), y: expect.closeTo(0), rotation: 0, scaleX: 1, scaleY: 1 });
  });
  it("image fit contains", () => {
    const n = get<ImageNode>(resolveDocument(clipDoc("fit")).doc, "i");
    expect(n.width).toBeCloseTo(40);
    expect(n.height).toBeCloseTo(30);
    expect(n.transform.x).toBeCloseTo(0);
    expect(n.transform.y).toBeCloseTo(15);
  });
  it("image keep untouched", () => {
    const d = clipDoc("keep");
    expect(get<ImageNode>(resolveDocument(d).doc, "i")).toEqual(get<ImageNode>(d, "i"));
  });
  it("uses the mask's transform and the re-bound asset", () => {
    const d = clipDoc("fit", { bindings: [{ property: "asset", variable: "foto" }] }); // 300×400 asset
    const g = d.layers[0]!.children[0] as SceneNode & { children: SceneNode[] };
    g.children[0] = createEllipse({ id: "m", width: 40, height: 60, transform: { x: 10, y: 5, rotation: 0, scaleX: 1, scaleY: 1 } });
    const n = get<ImageNode>(resolveDocument(d).doc, "i");
    expect(n.width).toBeCloseTo(40);
    expect(n.height).toBeCloseTo(160 / 3);
    expect(n.transform.x).toBeCloseTo(10);
    expect(n.transform.y).toBeCloseTo(5 + (60 - 160 / 3) / 2);
  });
  it("image not in a clip group is untouched", () => {
    const img = createImage("img1", { id: "i", fit: "fill", width: 7, height: 9 });
    const d = docWith([createGroup([createRect({ width: 40, height: 60 }), img], { clip: false })]);
    expect(get<ImageNode>(resolveDocument(d).doc, "i")).toEqual(img);
    const d2 = docWith([createImage("img1", { id: "j", fit: "fill", width: 7, height: 9 })]);
    expect(get<ImageNode>(resolveDocument(d2).doc, "j").width).toBe(7);
  });
  it("image that is the mask, text mask, or asset without size → untouched", () => {
    const asMask = createImage("img1", { id: "i", width: 7, height: 9 });
    const d1 = docWith([createGroup([asMask, createRect()], { clip: true })]);
    expect(get<ImageNode>(resolveDocument(d1).doc, "i").width).toBe(7);
    const d2 = docWith([createGroup([createText({ content: "x" }), createImage("img1", { id: "i", width: 7 })], { clip: true })]);
    expect(get<ImageNode>(resolveDocument(d2).doc, "i").width).toBe(7);
    const d3 = clipDoc("fill");
    d3.assets = { ...d3.assets, img1: { ...d3.assets["img1"]!, width: undefined } };
    expect(get<ImageNode>(resolveDocument(d3).doc, "i").width).toBe(7);
  });
});

describe("resolveDocument text", () => {
  const box = (p: Partial<TextNode>) => createText({ id: "t", mode: "box", width: 15, height: 8, ...p });
  it("interpolates content without fonts, no layouts", () => {
    const out = resolveDocument(docWith([createText({ id: "t", content: "#{{numero}} {{nombre}}", font: { family: "Inexistente", weight: 400, style: "normal", size: 12 } })]));
    expect(get<TextNode>(out.doc, "t").content).toBe("#07 TETE");
    expect(out.layouts.size).toBe(0);
    expect(out.issues).toEqual([]);
  });
  it("text interpolation issues: one per name", () => {
    const out = resolveDocument(docWith([createText({ id: "t", content: "{{fondo}} {{nope}} {{nope}}" })]), lib);
    expect(get<TextNode>(out.doc, "t").content).toBe("{{fondo}} {{nope}} {{nope}}");
    expect(out.issues.map((i) => [i.nodeId, i.kind])).toEqual([
      ["t", "missing_variable"],
      ["t", "type_mismatch"],
    ]);
  });
  it("text shrink applied", () => {
    const d = docWith([box({ content: "{{nombre}}", font: { family: "Noto Sans", weight: 400, style: "normal", size: 72 } })]);
    d.variables = [...vars.filter((v) => v.name !== "nombre"), { name: "nombre", type: "text", value: "TETE MUY LARGO DE VERDAD" }];
    const out = resolveDocument(d, lib);
    const n = get<TextNode>(out.doc, "t");
    expect(n.font.size).toBeLessThan(72);
    expect(n.font.size).toBe(out.layouts.get("t")!.fontSize);
    expect(n.content).toBe("TETE MUY LARGO DE VERDAD");
    expect(out.layouts.get("t")!.lines.map((l) => l.text).join(" ")).toContain("TETE");
  });
  it("visible overflow keeps size and reports text_overflow", () => {
    const out = resolveDocument(docWith([box({ content: "{{nombre}} {{nombre}} {{nombre}}", overflow: "visible", width: 5, height: 3, font: { family: "Noto Sans", weight: 400, style: "normal", size: 72 } })]), lib);
    expect(get<TextNode>(out.doc, "t").font.size).toBe(72);
    expect(out.issues).toEqual([{ nodeId: "t", kind: "text_overflow", detail: expect.any(String) }]);
  });
  it("missing font reported", () => {
    const t = createText({ id: "t", content: "{{nombre}}", font: { family: "Inexistente", weight: 400, style: "normal", size: 12 } });
    let out!: ReturnType<typeof resolveDocument>;
    expect(() => (out = resolveDocument(docWith([t]), lib))).not.toThrow();
    expect(out.issues).toEqual([{ nodeId: "t", kind: "missing_font", detail: expect.stringContaining("Inexistente") }]);
    expect(out.layouts.has("t")).toBe(false);
    expect(get<TextNode>(out.doc, "t").content).toBe("TETE");
  });
  it("hidden text is resolved too", () => {
    const out = resolveDocument(docWith([createText({ id: "t", visible: false, content: "{{nombre}}" })]), lib);
    expect(get<TextNode>(out.doc, "t").content).toBe("TETE");
    expect(out.layouts.has("t")).toBe(true);
  });
});

describe("resolveDocument invariants", () => {
  const build = () => {
    const mask = createRect({ id: "m", width: 40, height: 60, bindings: [{ property: "style.fill", variable: "fondo" }] });
    const img = createImage("img1", { id: "i", bindings: [{ property: "asset", variable: "foto" }] });
    return docWith([
      createGroup([mask, img], { id: "g", clip: true }),
      createText({ id: "t", mode: "box", width: 10, height: 5, content: "#{{numero}} {{nombre}} {{nope}}", font: { family: "Noto Sans", weight: 400, style: "normal", size: 60 } }),
      createRect({ id: "r", bindings: [{ property: "width", variable: "nope" }, { property: "radius", variable: "ancho" }] }),
    ]);
  };
  it("output validates", () => {
    const d = build();
    expect(DocumentSchema.safeParse(resolveDocument(d, lib).doc).success).toBe(true);
  });
  it("input is not mutated", () => {
    const d = build();
    const snapshot = JSON.parse(JSON.stringify(d));
    resolveDocument(d, lib);
    expect(d).toEqual(snapshot);
  });
});
