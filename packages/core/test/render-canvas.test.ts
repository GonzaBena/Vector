import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { cmyk, cmykToRgb, rgb, toCssColor } from "../src/color";
import {
  createDocument,
  createGroup,
  createImage,
  createRect,
  createReference,
  createText,
} from "../src/model/factory";
import type { SceneNode, VectorDocument } from "../src/model/types";
import { FontLibrary } from "../src/text/fonts";
import { ExportError, renderToContext, type RenderOptions } from "../src/index";
import { RecordingContext } from "./helpers/recording-context";

const read = (p: string) => new Uint8Array(readFileSync(fileURLToPath(new URL(`./fixtures/${p}`, import.meta.url))));
const lib = new FontLibrary();
lib.add("f1", read("fonts/NotoSans-Regular.ttf"));

const IMG = { kind: "img-handle" };
const REF = { kind: "ref-handle" };

function docWith(children: SceneNode[], layerVisible = true): VectorDocument {
  const d = createDocument({ name: "Caja" });
  d.layers[0]!.children = children;
  d.layers[0]!.visible = layerVisible;
  d.assets = {
    img: { id: "img", kind: "image", mime: "image/png", path: "assets/img.png", name: "img", width: 4, height: 2 },
    ref: { id: "ref", kind: "pdf", mime: "application/pdf", path: "assets/ref.pdf", name: "ref" },
  };
  return d;
}

function render(children: SceneNode[], extra: Partial<RenderOptions> = {}, layerVisible = true): RecordingContext {
  const rec = new RecordingContext();
  renderToContext(rec.ctx, docWith(children, layerVisible), {
    fonts: lib,
    images: new Map<string, unknown>([["img", IMG]]),
    ...extra,
  });
  expect(rec.balanced()).toBe(true);
  return rec;
}

const red = { fill: rgb(255, 0, 0), stroke: null };

function expectExportError(fn: () => unknown, code: string): void {
  try {
    fn();
    expect.unreachable();
  } catch (e) {
    expect(e).toBeInstanceOf(ExportError);
    expect((e as ExportError).code).toBe(code);
  }
}

describe("renderToContext", () => {
  it("empty document draws nothing", () => {
    expect(render([]).calls()).toEqual([]);
  });

  it("CMYK fill → opaque CSS color of the RGB conversion, then fill", () => {
    const color = cmyk(0, 0, 0, 100);
    const rec = render([createRect({ style: { fill: color, stroke: null } })]);
    expect(rec.valueAt("fill", "fillStyle")).toBe(toCssColor(cmykToRgb(color)));
    expect(rec.callsOf("fill")).toEqual([["nonzero"]]);
    expect(rec.callsOf("stroke")).toEqual([]);
  });

  it("rect path: save, transform, path, fill, restore", () => {
    const rec = render([createRect({ width: 4, height: 2, transform: { x: 3, y: 5, rotation: 0, scaleX: 1, scaleY: 1 }, style: red })]);
    const c = rec.calls();
    expect(c[0]).toBe("save");
    expect(c[1]).toBe("transform");
    expect(rec.callsOf("transform")[0]!.map((v) => (v as number) + 0)).toEqual([1, 0, 0, 1, 3, 5]);
    expect(c).toContain("beginPath");
    expect(rec.callsOf("moveTo")[0]).toEqual([0, 0]);
    expect(rec.callsOf("lineTo")).toContainEqual([4, 2]);
    expect(c).toContain("closePath");
    expect(c.indexOf("fill")).toBeGreaterThan(c.indexOf("closePath"));
    expect(c.at(-1)).toBe("restore");
  });

  it("color alpha goes to globalAlpha; style colors are opaque", () => {
    const rec = render([createRect({ style: { fill: rgb(10, 20, 30, 0.4), stroke: null } })]);
    expect(rec.valueAt("fill", "fillStyle")).toBe("rgba(10,20,30,1)");
    expect(rec.valueAt("fill", "globalAlpha")).toBeCloseTo(0.4);
  });

  it("fill then stroke, each with its own alpha; stroke state set", () => {
    const rec = render([
      createRect({
        opacity: 0.5,
        style: {
          fill: rgb(255, 0, 0, 0.5),
          stroke: { color: cmyk(100, 0, 0, 0, 0.8), width: 0.7, cap: "round", join: "bevel", dash: [1, 2] },
        },
      }),
    ]);
    const c = rec.calls();
    expect(c.indexOf("fill")).toBeLessThan(c.indexOf("stroke"));
    expect(rec.valueAt("fill", "globalAlpha")).toBeCloseTo(0.25);
    expect(rec.valueAt("stroke", "globalAlpha")).toBeCloseTo(0.4);
    expect(rec.valueAt("stroke", "strokeStyle")).toBe(toCssColor(cmykToRgb(cmyk(100, 0, 0, 0))));
    expect(rec.valueAt("stroke", "lineWidth")).toBe(0.7);
    expect(rec.valueAt("stroke", "lineCap")).toBe("round");
    expect(rec.valueAt("stroke", "lineJoin")).toBe("bevel");
    expect(rec.valueAt("stroke", "miterLimit")).toBe(10);
    expect(rec.callsOf("setLineDash")).toEqual([[[1, 2]]]);
  });

  it("all-zero dash draws solid", () => {
    const rec = render([
      createRect({ style: { fill: null, stroke: { color: rgb(0, 0, 0), width: 1, cap: "butt", join: "miter", dash: [0, 0] } } }),
    ]);
    expect(rec.callsOf("setLineDash")).toEqual([[[]]]);
    expect(rec.callsOf("stroke")).toHaveLength(1);
  });

  it("zero-width stroke is not drawn", () => {
    const rec = render([
      createRect({ style: { fill: null, stroke: { color: rgb(0, 0, 0), width: 0, cap: "butt", join: "miter", dash: [] } } }),
    ]);
    expect(rec.calls()).not.toContain("stroke");
    expect(rec.calls()).not.toContain("fill");
  });

  it("node opacity 0.5 inside a 0.5 group → globalAlpha 0.25", () => {
    const rec = render([createGroup([createRect({ opacity: 0.5, style: red })], { opacity: 0.5 })]);
    expect(rec.valueAt("fill", "globalAlpha")).toBeCloseTo(0.25);
  });

  describe("opacity as one piece (layer factory)", () => {
    const black = rgb(0, 0, 0);
    const framed = (opacity: number) =>
      createRect({
        opacity,
        width: 10,
        height: 10,
        style: { fill: black, stroke: { color: rgb(0, 0, 0, 0.8), width: 4, cap: "butt", join: "miter", dash: [] } },
      });

    /** A target context scaled like a caller would, plus a factory of recording layers. */
    function renderLayered(children: SceneNode[], size = { width: 300, height: 200 }) {
      const target = new RecordingContext();
      target.ctx.transform(2, 0, 0, 2, 5, 7);
      const layers: { rec: RecordingContext; image: object; clears: number }[] = [];
      const layer = () => {
        const l = { rec: new RecordingContext(), image: { layer: layers.length }, clears: 0 };
        layers.push(l);
        return { ctx: l.rec.ctx, image: l.image, ...size, clear: () => void l.clears++ };
      };
      renderToContext(target.ctx, docWith(children), { fonts: lib, images: new Map([["img", IMG]]), layer });
      expect(target.balanced()).toBe(true);
      for (const l of layers) expect(l.rec.balanced()).toBe(true);
      return { target, layers };
    }

    it("a filled and stroked leaf at 0.5 is drawn opaque into a layer and composited at 0.5", () => {
      const { target, layers } = renderLayered([framed(0.5)]);
      expect(layers).toHaveLength(1);
      const l = layers[0]!;
      expect(l.clears).toBe(1);
      // The layer gets the target's transform, then the paints at their color alphas only.
      expect(l.rec.callsOf("setTransform")[0]).toEqual([2, 0, 0, 2, 5, 7]);
      expect(l.rec.valueAt("fill", "globalAlpha")).toBe(1);
      expect(l.rec.valueAt("stroke", "globalAlpha")).toBeCloseTo(0.8);
      // The target paints nothing itself: it draws the layer 1:1 at the node's opacity.
      expect(target.calls()).not.toContain("fill");
      expect(target.calls()).not.toContain("stroke");
      expect(target.callsOf("drawImage")).toEqual([[l.image, 0, 0, 300, 200]]);
      expect(target.valueAt("drawImage", "globalAlpha")).toBeCloseTo(0.5);
      const c = target.calls();
      expect(c.lastIndexOf("setTransform", c.indexOf("drawImage"))).toBeGreaterThan(-1);
      expect(target.callsOf("setTransform").at(-1)).toEqual([1, 0, 0, 1, 0, 0]);
    });

    it("a fill-only leaf at 0.5 keeps the fast path: no layer is requested", () => {
      const { target, layers } = renderLayered([createRect({ opacity: 0.5, style: red })]);
      expect(layers).toHaveLength(0);
      expect(target.valueAt("fill", "globalAlpha")).toBeCloseTo(0.5);
    });

    it("stroke-only leaves, images and opaque nodes need no layer", () => {
      const strokeOnly = createRect({
        opacity: 0.5,
        style: { fill: null, stroke: { color: black, width: 1, cap: "butt", join: "miter", dash: [] } },
      });
      const img = createImage("img", { width: 8, height: 4, opacity: 0.5 });
      expect(renderLayered([strokeOnly, img, framed(1)]).layers).toHaveLength(0);
    });

    it("a group at 0.5 with two children renders them opaque in one layer", () => {
      const g = createGroup([createRect({ style: red }), createRect({ style: red })], { opacity: 0.5 });
      const { target, layers } = renderLayered([g]);
      expect(layers).toHaveLength(1);
      expect(layers[0]!.rec.callsOf("fill")).toHaveLength(2);
      expect(layers[0]!.rec.valueAt("fill", "globalAlpha", 1)).toBe(1);
      expect(target.valueAt("drawImage", "globalAlpha")).toBeCloseTo(0.5);
    });

    it("a group at 0.5 with one plain child keeps multiplying opacity down", () => {
      const g = createGroup([createRect({ opacity: 0.5, style: red })], { opacity: 0.5 });
      const { target, layers } = renderLayered([g]);
      expect(layers).toHaveLength(0);
      expect(target.valueAt("fill", "globalAlpha")).toBeCloseTo(0.25);
    });

    it("a group at 0.5 whose only child is filled and stroked needs a layer", () => {
      expect(renderLayered([createGroup([framed(1)], { opacity: 0.5 })]).layers).toHaveLength(1);
    });

    it("nested isolation uses one layer per depth, reused across siblings", () => {
      const inner = createGroup([framed(0.5), framed(0.5)], { opacity: 0.5 });
      const { target, layers } = renderLayered([inner, framed(0.5), framed(0.5)]);
      expect(layers).toHaveLength(2);
      // depth 0: the group, then the two top-level rects; depth 1: the two rects in the group.
      expect(layers[0]!.clears).toBe(3);
      expect(layers[1]!.clears).toBe(2);
      expect(target.callsOf("drawImage")).toHaveLength(3);
      expect(layers[0]!.rec.callsOf("drawImage")).toEqual([
        [layers[1]!.image, 0, 0, 300, 200],
        [layers[1]!.image, 0, 0, 300, 200],
      ]);
    });

    it("a 0×0 layer draws nothing and composites nothing (drawImage would throw)", () => {
      const { target, layers } = renderLayered([framed(0.5)], { width: 0, height: 0 });
      expect(layers).toHaveLength(1);
      expect(layers[0]!.rec.callsOf("fill")).toHaveLength(0);
      expect(target.callsOf("drawImage")).toHaveLength(0);
    });

    it("a clipping group still clips inside its layer", () => {
      const g = createGroup([createRect(), createRect({ style: red }), createRect({ style: red })], {
        clip: true,
        opacity: 0.5,
      });
      const { target, layers } = renderLayered([g]);
      expect(layers).toHaveLength(1);
      expect(layers[0]!.rec.calls()).toContain("clip");
      expect(target.calls()).not.toContain("clip");
    });

    it("without a layer factory a filled and stroked leaf still renders (per-paint alpha)", () => {
      const rec = render([framed(0.5)]);
      expect(rec.valueAt("fill", "globalAlpha")).toBeCloseTo(0.5);
      expect(rec.valueAt("stroke", "globalAlpha")).toBeCloseTo(0.4);
      expect(rec.calls()).not.toContain("drawImage");
    });
  });

  it("globalAlpha does not leak to siblings", () => {
    const rec = render([createRect({ opacity: 0.3, style: red }), createRect({ style: red })]);
    expect(rec.valueAt("fill", "globalAlpha", 0)).toBeCloseTo(0.3);
    expect(rec.valueAt("fill", "globalAlpha", 1)).toBe(1);
  });

  it("clip group: clip before children, mask not painted, balanced", () => {
    const mask = createRect({ width: 5, height: 5, transform: { x: 2, y: 0, rotation: 0, scaleX: 1, scaleY: 1 } });
    const child = createRect({ style: red });
    const rec = render([createGroup([mask, child], { clip: true })]);
    const c = rec.calls();
    expect(c.indexOf("clip")).toBeGreaterThan(-1);
    expect(c.indexOf("transform")).toBeLessThan(c.indexOf("clip")); // group transform first
    expect(c.indexOf("clip")).toBeLessThan(c.indexOf("fill"));
    // the mask path is in group space (mask matrix baked in)
    expect(rec.callsOf("moveTo")[0]).toEqual([2, 0]);
    expect(rec.callsOf("fill")).toHaveLength(1);
    expect(rec.callsOf("stroke")).toHaveLength(0);
  });

  it("empty clip mask clips everything", () => {
    const mask = createText({ content: "" });
    const rec = render([createGroup([mask, createRect({ style: red })], { clip: true })]);
    const c = rec.calls();
    const at = c.indexOf("clip");
    // zero-area path right before clip
    expect(c.slice(at - 3, at + 1)).toEqual(["beginPath", "moveTo", "closePath", "clip"]);
    expect(rec.callsOf("moveTo")[0]).toEqual([0, 0]);
    expect(at).toBeLessThan(c.indexOf("fill"));
  });

  it("group mask does not clip", () => {
    const rec = render([createGroup([createGroup([]), createRect({ style: red })], { clip: true })]);
    expect(rec.calls()).not.toContain("clip");
    expect(rec.callsOf("fill")).toHaveLength(1);
  });

  it("text fills its outline (no fillText)", () => {
    const rec = render([createText({ content: "Hi", style: { fill: rgb(0, 0, 0), stroke: null } })]);
    expect(rec.calls()).not.toContain("fillText");
    expect(rec.callsOf("fill")).toHaveLength(1);
    expect(rec.callsOf("clip")).toHaveLength(0);
    expect(rec.callsOf("bezierCurveTo").length + rec.callsOf("lineTo").length).toBeGreaterThan(0);
  });

  it("box text clips its outline to its container (0, 0, width, height)", () => {
    const rec = render([createText({ mode: "box", width: 12, height: 6, overflow: "visible", content: "10", style: { fill: rgb(0, 0, 0), stroke: null } })]);
    const c = rec.calls();
    expect(c).toContain("clip");
    expect(c.indexOf("clip")).toBeLessThan(c.indexOf("fill"));
    expect(rec.callsOf("lineTo").slice(0, 3)).toEqual([[12, 0], [12, 6], [0, 6]]);
  });

  it("text without font → MISSING_FONT", () => {
    const t = createText({ content: "Hi", font: { family: "Nope", weight: 700, style: "italic", size: 12 } });
    expectExportError(() => render([t]), "MISSING_FONT");
  });

  it("image → drawImage(handle, 0, 0, w, h) after transform", () => {
    const rec = render([createImage("img", { width: 8, height: 4, opacity: 0.5, transform: { x: 1, y: 2, rotation: 0, scaleX: 1, scaleY: 1 } })]);
    const c = rec.calls();
    expect(rec.callsOf("drawImage")).toEqual([[IMG, 0, 0, 8, 4]]);
    expect(c.indexOf("transform")).toBeLessThan(c.indexOf("drawImage"));
    expect(rec.valueAt("drawImage", "globalAlpha")).toBeCloseTo(0.5);
  });

  it("missing image handle → MISSING_ASSET; zero-size image still checked but not drawn", () => {
    expectExportError(() => render([createImage("other")]), "MISSING_ASSET");
    expectExportError(() => render([createImage("other", { width: 0 })]), "MISSING_ASSET");
    expect(render([createImage("img", { width: 0 })]).calls()).toEqual([]);
  });

  it("missing image inside a clip group throws before any drawing call", () => {
    const rec = new RecordingContext();
    const tree = createGroup(
      [createRect(), createRect({ style: red }), createGroup([createImage("other")])],
      { clip: true },
    );
    expectExportError(
      () =>
        renderToContext(rec.ctx, docWith([createRect({ style: red }), tree]), {
          fonts: lib,
          images: new Map(),
          background: rgb(255, 255, 255),
        }),
      "MISSING_ASSET",
    );
    expect(rec.log).toEqual([]);
    expect(rec.balanced()).toBe(true);
  });

  it("an image used as a clip mask needs no handle (it is never drawn)", () => {
    const rec = render([createGroup([createImage("other"), createRect({ style: red })], { clip: true })]);
    expect(rec.calls()).toContain("clip");
  });

  it("an unexpected throw mid-render unwinds open saves", () => {
    const rec = new RecordingContext();
    let n = 0;
    const throwing = new Proxy(rec.ctx, {
      get(t, k) {
        if (k === "fill" && ++n === 1) return () => { throw new Error("boom"); };
        const v = Reflect.get(t, k);
        return typeof v === "function" ? v.bind(t) : v;
      },
      set: (t, k, v) => Reflect.set(t, k, v),
    });
    const tree = createGroup([createRect(), createGroup([createRect({ style: red })])], { clip: true });
    expect(() => renderToContext(throwing, docWith([tree]), { fonts: lib, images: new Map() })).toThrow("boom");
    expect(rec.calls()).toContain("clip");
    expect(rec.balanced()).toBe(true);
  });

  it("hidden image with missing handle is fine", () => {
    expect(render([createImage("other", { visible: false })]).calls()).toEqual([]);
  });

  it("reference without includeReferences → nothing", () => {
    expect(render([createReference("ref")]).calls()).toEqual([]);
  });

  it("reference with includeReferences and raster → drawImage", () => {
    const rec = render([createReference("ref", { page: 2, width: 6, height: 3 })], {
      includeReferences: true,
      references: new Map([["ref#2", REF]]),
    });
    expect(rec.callsOf("drawImage")).toEqual([[REF, 0, 0, 6, 3]]);
  });

  it("reference with includeReferences, no raster → grey dashed placeholder", () => {
    const rec = render([createReference("ref")], { includeReferences: true });
    expect(rec.calls()).not.toContain("drawImage");
    expect(rec.callsOf("stroke")).toHaveLength(1);
    expect(rec.calls()).not.toContain("fill");
    expect(rec.valueAt("stroke", "strokeStyle")).toBe("rgba(128,128,128,1)");
    expect(rec.valueAt("stroke", "lineWidth")).toBe(0.25);
    expect(rec.callsOf("setLineDash")).toEqual([[[2, 2]]]);
  });

  it("hidden node and hidden layer → nothing", () => {
    expect(render([createRect({ visible: false, style: red })]).calls()).toEqual([]);
    expect(render([createRect({ style: red })], {}, false).calls()).toEqual([]);
    expect(render([createGroup([createRect({ style: red })], { visible: false })]).calls()).toEqual([]);
  });

  it("background fills the page first", () => {
    const rec = render([createRect({ style: red })], { background: rgb(255, 255, 255, 0.5) });
    expect(rec.valueAt("fill", "fillStyle", 0)).toBe("rgba(255,255,255,1)");
    expect(rec.valueAt("fill", "globalAlpha", 0)).toBeCloseTo(0.5);
    expect(rec.callsOf("lineTo")).toContainEqual([210, 297]);
    expect(rec.valueAt("fill", "fillStyle", 1)).toBe("rgba(255,0,0,1)");
    expect(rec.valueAt("fill", "globalAlpha", 1)).toBe(1);
  });

  it("null background draws nothing", () => {
    expect(render([], { background: null }).calls()).toEqual([]);
  });

  it("hidden text with an unknown font is not an error (same as exporters)", () => {
    const t = createText({ content: "Hi", visible: false, font: { family: "Nope", weight: 400, style: "normal", size: 12 } });
    expect(render([t]).calls()).toEqual([]);
  });

  it("allowMissingFonts draws text using fallbackFont without throwing", () => {
    const t = createText({ content: "Hi", font: { family: "Nope", weight: 400, style: "normal", size: 12 }, style: { fill: rgb(0, 0, 0), stroke: null } });
    const rec = new RecordingContext();
    renderToContext(rec.ctx, docWith([t]), {
      fonts: new FontLibrary(),
      fallbackFont: lib,
      allowMissingFonts: true,
      images: new Map(),
    });
    expect(rec.callsOf("fill")).toHaveLength(1);
    expect(rec.callsOf("bezierCurveTo").length + rec.callsOf("lineTo").length).toBeGreaterThan(0);
  });

  it("allowMissingFonts without fallbackFont draws a dashed placeholder instead of throwing", () => {
    const t = createText({ content: "Hi", width: 20, height: 8, font: { family: "Nope", weight: 400, style: "normal", size: 12 } });
    const rec = new RecordingContext();
    renderToContext(rec.ctx, docWith([t]), {
      fonts: new FontLibrary(),
      allowMissingFonts: true,
      images: new Map(),
    });
    expect(rec.callsOf("stroke")).toHaveLength(1);
    expect(rec.callsOf("setLineDash")).toEqual([[[2, 2]]]);
  });
});
