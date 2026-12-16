import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { cmyk, rgb } from "../src/color";
import {
  createDocument,
  createEllipse,
  createGroup,
  createImage,
  createRect,
  createReference,
  createText,
} from "../src/model/factory";
import type { SceneNode, VectorDocument } from "../src/model/types";
import { FontLibrary } from "../src/text/fonts";
import { ExportError, exportSvg } from "../src/index";

const read = (p: string) => new Uint8Array(readFileSync(fileURLToPath(new URL(`./fixtures/${p}`, import.meta.url))));
const lib = new FontLibrary();
lib.add("f1", read("fonts/NotoSans-Regular.ttf"));
const png = read("images/red-4x2.png");

function docWith(children: SceneNode[]): VectorDocument {
  const d = createDocument();
  d.layers[0]!.children = children;
  d.assets = {
    img: { id: "img", kind: "image", mime: "image/png", path: "assets/img.png", name: "img", width: 4, height: 2 },
    ref: { id: "ref", kind: "pdf", mime: "application/pdf", path: "assets/ref.pdf", name: "ref" },
  };
  return d;
}
const assets = () => new Map([["img", png], ["ref", new Uint8Array([1, 2, 3])]]);
const red = { fill: rgb(255, 0, 0), stroke: null };

describe("exportSvg", () => {
  it("page size in mm", () => {
    const svg = exportSvg(docWith([]), { assets: assets() });
    expect(svg).toContain('width="210mm" height="297mm" viewBox="0 0 210 297"');
    expect(svg.startsWith("<svg ")).toBe(true);
    expect(svg).not.toContain("<defs>");
  });
  it("rect path and fill", () => {
    const svg = exportSvg(docWith([createRect({ width: 10, height: 5, style: red })]), { assets: assets() });
    expect(svg).toMatch(/<path d="M0 0L10 0L10 5L0 5Z" fill="rgba\(255,0,0,1\)"/);
    expect(svg).not.toContain("transform=");
    expect(svg).not.toContain("opacity=");
  });
  it("transform and opacity emitted when non-identity", () => {
    const n = createRect({ opacity: 0.5, style: red });
    n.transform = { x: 3, y: 4, rotation: 0, scaleX: 1, scaleY: 1 };
    const svg = exportSvg(docWith([n]), { assets: assets() });
    expect(svg).toContain('transform="matrix(1 0 0 1 3 4)"');
    expect(svg).toContain('opacity="0.5"');
  });
  it("cmyk fill converted", () => {
    const svg = exportSvg(docWith([createRect({ style: { fill: cmyk(0, 0, 0, 100), stroke: null } })]), { assets: assets() });
    expect(svg).toContain('fill="rgba(0,0,0,1)"');
  });
  it("null fill is none; stroke attributes", () => {
    const svg = exportSvg(
      docWith([
        createRect({
          style: { fill: null, stroke: { color: rgb(0, 0, 255), width: 0.5, cap: "round", join: "bevel", dash: [1, 2] } },
        }),
        createRect({ style: { fill: null, stroke: { color: rgb(0, 0, 255), width: 0.5, cap: "butt", join: "miter", dash: [] } } }),
      ]),
      { assets: assets() },
    );
    expect(svg).toContain(
      'fill="none" stroke="rgba(0,0,255,1)" stroke-width="0.5" stroke-linecap="round" stroke-linejoin="bevel" stroke-dasharray="1 2"',
    );
    expect(svg.match(/stroke-dasharray/g)).toHaveLength(1);
  });
  it("clip group", () => {
    const g = createGroup(
      [createEllipse({ width: 8, height: 8 }), createImage("img", { width: 20, height: 10, fit: "keep" })],
      { clip: true },
    );
    const svg = exportSvg(docWith([g]), { assets: assets() });
    expect(svg).toContain("<defs>");
    expect(svg).toContain(`<clipPath id="clip-${g.id}">`);
    expect(svg).toContain(`clip-path="url(#clip-${g.id})"`);
    expect(svg).toContain("<image ");
    // mask is drawn only inside the clipPath
    expect(svg.match(/<path /g)).toHaveLength(1);
  });
  it("group mask: no clipping, mask not drawn", () => {
    const mask = createGroup([createRect({ name: "inner", style: red })]);
    const g = createGroup([mask, createRect({ width: 3, height: 3, style: { fill: rgb(0, 9, 0), stroke: null } })], { clip: true });
    const svg = exportSvg(docWith([g]), { assets: assets() });
    expect(svg).not.toContain("clipPath");
    expect(svg).not.toContain("clip-path");
    expect(svg).toContain("rgba(0,9,0,1)");
    expect(svg).not.toContain("rgba(255,0,0,1)");
  });
  it("image embedded", () => {
    const svg = exportSvg(docWith([createImage("img", { width: 4, height: 2 })]), { assets: assets() });
    expect(svg).toContain('href="data:image/png;base64,iVBOR');
    expect(svg).toContain('width="4" height="2" preserveAspectRatio="none"');
  });
  it("missing image bytes throws ExportError", () => {
    try {
      exportSvg(docWith([createImage("img")]), { assets: new Map() });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(ExportError);
      expect((e as ExportError).code).toBe("MISSING_ASSET");
      expect((e as Error).message).toContain("MISSING_ASSET");
    }
  });
  it("hidden omitted", () => {
    const hidden = createRect({ name: "u", width: 77, height: 33, visible: false });
    const doc = docWith([hidden, createRect({ width: 5, height: 5 })]);
    expect(exportSvg(doc, { assets: assets() })).not.toContain("77");
    const doc2 = docWith([createRect({ width: 77, height: 33 })]);
    doc2.layers[0]!.visible = false;
    expect(exportSvg(doc2, { assets: assets() })).not.toContain("<path");
  });
  it("reference excluded by default, placeholder when included", () => {
    const doc = docWith([createReference("ref", { width: 20, height: 10 })]);
    const off = exportSvg(doc, { assets: assets() });
    expect(off).not.toContain("<image");
    expect(off).not.toContain("<path");
    const on = exportSvg(doc, { assets: assets(), includeReferences: true });
    expect(on).not.toContain("<image");
    expect(on).toContain(
      '<path d="M0 0L20 0L20 10L0 10Z" fill="none" stroke="rgba(128,128,128,1)" stroke-width="0.25" stroke-dasharray="2 2"',
    );
  });
  it("text as outline", () => {
    const doc = docWith([createText({ content: "Hi", style: { fill: rgb(1, 2, 3), stroke: null } })]);
    const svg = exportSvg(doc, { assets: assets(), fonts: lib });
    expect(svg).not.toContain("<text");
    expect(svg).toMatch(/<path d="M[^"]+" fill="rgba\(1,2,3,1\)"/);
  });
  it("text mask clips with its outline", () => {
    const g = createGroup([createText({ content: "Hi" }), createRect({ width: 30, height: 30, style: red })], { clip: true });
    const svg = exportSvg(docWith([g]), { assets: assets(), fonts: lib });
    expect(svg).toContain(`<clipPath id="clip-${g.id}"><path d="M`);
  });
  it("variables applied", () => {
    const doc = docWith([createRect({ bindings: [{ property: "style.fill", variable: "fondo" }] })]);
    doc.variables = [{ name: "fondo", type: "color", value: rgb(10, 20, 30) }];
    expect(exportSvg(doc, { assets: assets() })).toContain('fill="rgba(10,20,30,1)"');
  });
  it("escapes attribute values", () => {
    const g = createGroup([createRect()], { clip: false });
    g.id = 'a"<&>';
    const k = createGroup([createEllipse(), createRect()], { clip: true });
    k.id = 'x"<&>';
    const svg = exportSvg(docWith([g, k]), { assets: assets() });
    expect(svg).toContain('id="clip-x&quot;&lt;&amp;&gt;"');
    expect(svg).not.toContain('x"<');
  });

  describe("final review fixes", () => {
    const stroked = (dash: number[], join: "miter" | "round" | "bevel" = "miter") =>
      createRect({ style: { fill: null, stroke: { color: rgb(0, 0, 0), width: 1, cap: "butt", join, dash } } });

    it("I1: all-zero dash renders solid (no stroke-dasharray)", () => {
      const svg = exportSvg(docWith([stroked([0, 0]), stroked([0])]), { assets: assets() });
      expect(svg).not.toContain("stroke-dasharray");
      expect(exportSvg(docWith([stroked([0, 2])]), { assets: assets() })).toContain('stroke-dasharray="0 2"');
    });

    it("M1: miter joins carry stroke-miterlimit 10 (PDF default); other joins don't", () => {
      expect(exportSvg(docWith([stroked([])]), { assets: assets() })).toContain(
        'stroke-linejoin="miter" stroke-miterlimit="10"',
      );
      expect(exportSvg(docWith([stroked([], "round"), stroked([], "bevel")]), { assets: assets() })).not.toContain(
        "stroke-miterlimit",
      );
    });

    const missingFont = (fn: () => unknown, nodeId: string) => {
      try {
        fn();
        expect.unreachable();
      } catch (e) {
        expect(e).toBeInstanceOf(ExportError);
        expect((e as ExportError).code).toBe("MISSING_FONT");
        expect((e as Error).message).toContain(nodeId);
        expect((e as Error).message).toContain("Noto Sans 400 normal");
      }
    };

    it("I2: visible text without fonts throws MISSING_FONT", () => {
      const t = createText({ content: "Hi" });
      missingFont(() => exportSvg(docWith([t]), { assets: assets() }), t.id);
    });

    it("I2: unmatched family throws MISSING_FONT naming family/weight/style", () => {
      const t = createText({ content: "Hi", font: { family: "Nope", weight: 700, style: "italic", size: 12 } });
      try {
        exportSvg(docWith([t]), { assets: assets(), fonts: lib });
        expect.unreachable();
      } catch (e) {
        expect(e).toBeInstanceOf(ExportError);
        expect((e as ExportError).code).toBe("MISSING_FONT");
        expect((e as Error).message).toContain("Nope 700 italic");
        expect((e as Error).message).toContain(t.id);
      }
    });

    it("I2: text inside a visible group and text used as a clip mask are checked", () => {
      const nested = createText({ content: "Hi" });
      missingFont(() => exportSvg(docWith([createGroup([nested])]), { assets: assets() }), nested.id);
      const mask = createText({ content: "Hi", visible: false });
      const g = createGroup([mask, createRect({ style: red })], { clip: true });
      missingFont(() => exportSvg(docWith([g]), { assets: assets() }), mask.id);
    });

    it("I2: variables are resolved before the emptiness check", () => {
      const t = createText({ content: "{{n}}" });
      const d = docWith([t]);
      d.variables = [{ name: "n", type: "text", value: "07" }];
      missingFont(() => exportSvg(d, { assets: assets() }), t.id);
      d.variables = [{ name: "n", type: "text", value: "" }];
      expect(() => exportSvg(d, { assets: assets() })).not.toThrow();
    });

    it("I2: empty, hidden, hidden-group and hidden-layer text stay silently omitted", () => {
      const ok = (d: VectorDocument) => expect(exportSvg(d, { assets: assets() })).not.toContain("<path");
      ok(docWith([createText({ content: "" })]));
      ok(docWith([createText({ content: "Hi", visible: false })]));
      ok(docWith([createGroup([createText({ content: "Hi" })], { visible: false })]));
      const d = docWith([createText({ content: "Hi" })]);
      d.layers[0]!.visible = false;
      ok(d);
    });

    it("box text is clipped to its container width/height in SVG", () => {
      const t = createText({ id: "tb1", mode: "box", width: 15, height: 8, overflow: "visible", content: "10" });
      const svg = exportSvg(docWith([t]), { assets: assets(), fonts: lib });
      expect(svg).toContain('<clipPath id="clip-text-tb1"><rect width="15" height="8"/></clipPath>');
      expect(svg).toContain('clip-path="url(#clip-text-tb1)"');
    });
  });
});
