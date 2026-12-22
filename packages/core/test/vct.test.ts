import { describe, it, expect } from "vitest";
import { zipSync, unzipSync, strToU8, strFromU8 } from "fflate";
import { createDocument, createImage } from "../src/model/factory";
import { migrate, CURRENT_FORMAT_VERSION } from "../src/vct/migrations";
import { readVct, writeVct, newFromTemplate, VctError, type VctFile } from "../src/vct/vct";

const PNG = new Uint8Array([137, 80, 78, 71, 1, 2, 3]);

function sample(): VctFile {
  const doc = createDocument({ name: "Plantilla" });
  doc.isTemplate = true;
  doc.assets["a1"] = { id: "a1", kind: "image", mime: "image/png", path: "assets/a1.png", name: "a.png" };
  doc.layers[0]!.children.push(createImage("a1"));
  doc.variables.push({ name: "titulo", type: "text", value: "Hola" });
  return { document: doc, assets: new Map([["a1", PNG]]), preview: new Uint8Array([9, 9]) };
}

function zipOf(doc: unknown, extra: Record<string, Uint8Array> = {}): Uint8Array {
  return zipSync({ "document.json": strToU8(typeof doc === "string" ? doc : JSON.stringify(doc)), ...extra });
}

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(VctError);
    return (e as VctError).code;
  }
  return undefined;
}

describe("vct", () => {
  it("roundtrip", () => {
    const f = sample();
    const r = readVct(writeVct(f));
    expect(r.document).toEqual(f.document);
    expect(r.assets.get("a1")).toEqual(PNG);
    expect(r.preview).toEqual(f.preview);
  });
  it("not a zip", () => {
    expect(() => readVct(new Uint8Array([1, 2, 3]))).toThrow(expect.objectContaining({ code: "NOT_A_ZIP" }));
    expect(codeOf(() => readVct(new Uint8Array()))).toBe("NOT_A_ZIP");
  });
  it("missing document.json", () => {
    expect(codeOf(() => readVct(zipSync({ "x.txt": strToU8("x") })))).toBe("MISSING_DOCUMENT");
  });
  it("invalid json", () => expect(codeOf(() => readVct(zipOf("{")))).toBe("INVALID_JSON"));
  it("non-object json", () => expect(codeOf(() => readVct(zipOf("[1]")))).toBe("INVALID_DOCUMENT"));
  it("missing asset on read", () => {
    expect(codeOf(() => readVct(zipOf(sample().document)))).toBe("MISSING_ASSET");
  });
  it("missing asset on write", () => {
    const f = sample();
    f.assets.clear();
    expect(codeOf(() => writeVct(f))).toBe("MISSING_ASSET");
  });
  it("write omits bytes without index entry and validates", () => {
    const f = sample();
    f.assets.set("zzz", new Uint8Array([1]));
    expect(Object.keys(unzipSync(writeVct(f)))).toEqual(["document.json", "assets/a1.png", "preview.png"]);
    f.document.page.width = "x" as unknown as number;
    expect(codeOf(() => writeVct(f))).toBe("INVALID_DOCUMENT");
  });
  it("entry order and indentation", () => {
    const f = sample();
    f.document.assets["b0"] = { id: "b0", kind: "font", mime: "font/ttf", path: "assets/b0.ttf", name: "b" };
    f.assets.set("b0", new Uint8Array([5]));
    const z = unzipSync(writeVct(f));
    expect(Object.keys(z)).toEqual(["document.json", "assets/a1.png", "assets/b0.ttf", "preview.png"]);
    expect(strFromU8(z["document.json"]!)).toContain('\n  "formatVersion": 2');
  });
  it("newer version", () => {
    const d = { ...sample().document, formatVersion: 3 };
    expect(codeOf(() => readVct(zipOf(d)))).toBe("UNSUPPORTED_VERSION");
    const { formatVersion: _omit, ...noVer } = sample().document;
    expect(codeOf(() => readVct(zipOf(noVer)))).toBe("UNSUPPORTED_VERSION");
    expect(codeOf(() => readVct(zipOf({ ...noVer, formatVersion: "1" })))).toBe("UNSUPPORTED_VERSION");
  });
  it("invalid document", () => {
    const d = sample().document;
    const bad = { ...d, page: { width: "x", height: 1 } };
    expect(codeOf(() => readVct(zipOf(bad, { "assets/a1.png": PNG })))).toBe("INVALID_DOCUMENT");
  });
  it("strips unknown keys on read", () => {
    const d = JSON.parse(JSON.stringify(sample().document));
    d.layers[0].children[0].junk = 1;
    d.layers[0].children[0].transform.junk = 2;
    const r = readVct(zipOf(d, { "assets/a1.png": PNG }));
    const node = r.document.layers[0]!.children[0]!;
    expect(node).not.toHaveProperty("junk");
    expect(node.transform).not.toHaveProperty("junk");
  });
  it("ignores unreferenced zip entries", () => {
    const r = readVct(zipOf(sample().document, { "assets/a1.png": PNG, "assets/other.png": PNG }));
    expect([...r.assets.keys()]).toEqual(["a1"]);
    expect(r.preview).toBeUndefined();
  });
  it("migrate runs chain", () =>
    expect(
      migrate({ formatVersion: 0, a: 1 }, { 0: (r) => ({ ...r, formatVersion: 1, b: 2 }), 1: (r) => ({ ...r, formatVersion: 2, c: 3 }) }),
    ).toEqual({ formatVersion: 2, a: 1, b: 2, c: 3 }));
  it("migrate missing step", () => {
    expect(CURRENT_FORMAT_VERSION).toBe(2);
    expect(codeOf(() => migrate({ formatVersion: 0 }, {}))).toBe("UNSUPPORTED_VERSION");
  });
  it("newFromTemplate", () => {
    const t = sample();
    const n = newFromTemplate(t);
    expect(n.document.id).not.toBe(t.document.id);
    expect(n.document.isTemplate).toBe(false);
    expect(n.document.name).toBe("Sin título");
    expect(n.document.layers).toEqual(t.document.layers);
    expect(n.preview).toBeUndefined();
    expect(n.assets).not.toBe(t.assets);
    expect(n.assets.get("a1")).toBe(PNG);
    expect(newFromTemplate(t, "Mío").document.name).toBe("Mío");
    n.document.layers[0]!.children[0]!.transform.x = 99;
    n.document.variables.push({ name: "otra", type: "text", value: "x" });
    n.document.metadata["k"] = "v";
    expect(t.document.layers[0]!.children[0]!.transform.x).toBe(0);
    expect(t.document.variables).toHaveLength(1);
    expect(t.document.metadata).toEqual({});
    expect(t.document.isTemplate).toBe(true);
  });
  it("rejects bad asset paths on write and read", () => {
    for (const path of ["document.json", "preview.png", "../x", "assets/a/b.png", "assets/"]) {
      const f = sample();
      f.document.assets["a1"]!.path = path;
      expect(codeOf(() => writeVct(f))).toBe("INVALID_DOCUMENT");
      expect(codeOf(() => readVct(zipOf(f.document, path === "document.json" ? {} : { [path]: PNG })))).toBe("INVALID_DOCUMENT");
    }
    const dup = sample();
    dup.document.assets["a2"] = { ...dup.document.assets["a1"]!, id: "a2" };
    dup.assets.set("a2", PNG);
    expect(codeOf(() => writeVct(dup))).toBe("INVALID_DOCUMENT");
    expect(codeOf(() => readVct(zipOf(dup.document, { "assets/a1.png": PNG })))).toBe("INVALID_DOCUMENT");
  });
  it("truncated zip", () => {
    const z = writeVct(sample());
    expect(codeOf(() => readVct(z.slice(0, Math.floor(z.length / 2))))).toBe("NOT_A_ZIP");
  });
  it("migrate wraps step errors and guards non-advancing steps", () => {
    expect(codeOf(() => migrate({ formatVersion: 0 }, { 0: () => { throw new TypeError("boom"); } }))).toBe("UNSUPPORTED_VERSION");
    expect(codeOf(() => migrate({ formatVersion: 0 }, { 0: (r) => r }))).toBe("UNSUPPORTED_VERSION");
  });
});
