import { describe, it, expect } from "vitest";
import { cmyk } from "../src/color";
import { DocumentSchema, SceneNodeSchema, VariableSchema } from "../src/model/schema";
import { newId } from "../src/model/id";
import { createDocument, createRect, createGroup, defaultStyle } from "../src/model/factory";
import { encodeBase64 } from "../src/util/base64";

describe("model", () => {
  it("createDocument defaults", () => {
    const d = createDocument();
    expect(d).toMatchObject({ formatVersion: 2, name: "Sin título", page: { width: 210, height: 297 }, artboards: [{ name: "Mesa 1", x: 0, y: 0, width: 210, height: 297 }], colorMode: "rgb", isTemplate: false });
    expect(d.layers).toHaveLength(1);
    expect(DocumentSchema.safeParse(d).success).toBe(true);
  });
  it("cmyk defaults", () => expect(createRect({}, "cmyk").style.stroke?.color).toEqual(cmyk(0, 0, 0, 100)));
  it("ids unique", () => expect(new Set(Array.from({ length: 1000 }, newId)).size).toBe(1000));
  it("ids have 10 chars [a-z0-9]", () => expect(newId()).toMatch(/^[a-z0-9]{10}$/));
  it("rejects bad variable name", () =>
    expect(VariableSchema.safeParse({ name: "Numero", type: "text", value: "07" }).success).toBe(false));
  it("rejects negative radius", () =>
    expect(SceneNodeSchema.safeParse({ ...createRect(), radius: [-1, 0, 0, 0] }).success).toBe(false));
  it("rejects out-of-range color", () =>
    expect(SceneNodeSchema.safeParse({ ...createRect(), style: { fill: { space: "rgb", r: 300, g: 0, b: 0, a: 1 }, stroke: null } }).success).toBe(false));
  it("nested groups validate", () => {
    const d = createDocument();
    d.layers[0]!.children.push(createGroup([createGroup([createRect()])]));
    expect(DocumentSchema.safeParse(d).success).toBe(true);
  });
  it("defaults are not shared", () => {
    const a = defaultStyle("shape", "rgb");
    const b = defaultStyle("shape", "rgb");
    expect(a.fill).not.toBe(b.fill);
    expect(a.stroke!.color).not.toBe(b.stroke!.color);
    expect(createRect().transform).not.toBe(createRect().transform);
  });
  it("base64", () => expect(encodeBase64(new Uint8Array([104, 111, 108, 97]))).toBe("aG9sYQ=="));
  it("base64 padding", () => {
    expect(encodeBase64(new Uint8Array([1]))).toBe("AQ==");
    expect(encodeBase64(new Uint8Array([1, 2]))).toBe("AQI=");
    expect(encodeBase64(new Uint8Array([]))).toBe("");
  });
  it("DocumentSchema rejects zero/negative page sizes", () => {
    const d = createDocument();
    expect(DocumentSchema.safeParse({ ...d, page: { width: 0, height: 100 } }).success).toBe(false);
    expect(DocumentSchema.safeParse({ ...d, page: { width: 100, height: 0 } }).success).toBe(false);
  });
  it("DocumentSchema rejects mismatched asset keys and duplicate node/layer ids", () => {
    const badAsset = createDocument();
    badAsset.assets = { a: { id: "b", kind: "image", mime: "image/png", path: "assets/b.png", name: "b.png" } };
    expect(DocumentSchema.safeParse(badAsset).success).toBe(false);

    const dupNodes = createDocument();
    dupNodes.layers[0]!.children = [createRect({ id: "same" }), createRect({ id: "same" })];
    expect(DocumentSchema.safeParse(dupNodes).success).toBe(false);

    const dupLayerNode = createDocument();
    dupLayerNode.layers[0]!.children = [createRect({ id: dupLayerNode.layers[0]!.id })];
    expect(DocumentSchema.safeParse(dupLayerNode).success).toBe(false);
  });
  it("factories ignore explicit undefined overrides", () => {
    const r = createRect({ width: undefined, height: undefined });
    expect(r.width).toBe(10);
    expect(r.height).toBe(10);
  });
});
