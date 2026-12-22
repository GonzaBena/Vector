import { describe, expect, it } from "vitest";
import {
  applyCommand,
  cleanEffects,
  colorModeCommands,
  computeSquaredDistanceField,
  convertEffectsColorMode,
  createDocument,
  createRect,
  defaultBlurEffect,
  defaultDropShadowEffect,
  defaultOuterGlowEffect,
  defaultOutlineEffect,
  effectPresetSummary,
  exportPdf,
  exportSvg,
  findNode,
  hasActiveEffects,
  History,
  maxEffectMarginMm,
  mergeEffectPresetLibraries,
  paintContourBuffer,
  readVct,
  rgb,
  writeVct,
} from "../src/index";

describe("NodeEffects model, commands, and colorMode", () => {
  it("validates, persists in .vct, and supports undo/redo cleanly", () => {
    const doc = createDocument({ name: "Fx", width: 100, height: 100 });
    const rect = createRect({ width: 20, height: 20 });
    doc.layers[0]!.children.push(rect);

    const history = new History(doc);
    const fx = {
      outline: defaultOutlineEffect("rgb"),
      blur: defaultBlurEffect(),
      dropShadow: defaultDropShadowEffect("rgb"),
      outerGlow: defaultOuterGlowEffect("rgb"),
      colorAdjust: { enabled: true, brightness: 15, contrast: -10, saturation: 20, grayscale: 0 },
    };

    history.execute({ type: "updateNode", id: rect.id, patch: { effects: fx } });
    const updated = findNode(history.doc, rect.id)!.node;
    expect(updated.effects?.outline?.width).toBe(1.5);
    expect(hasActiveEffects(updated)).toBe(true);
    expect(maxEffectMarginMm(updated)).toBeGreaterThan(10);

    // Round-trip .vct
    const bytes = writeVct({ document: history.doc, assets: new Map() });
    const loaded = readVct(bytes);
    expect(findNode(loaded.document, rect.id)!.node.effects).toEqual(fx);

    // Clear with null + undo
    history.execute({ type: "updateNode", id: rect.id, patch: { effects: null } });
    expect(findNode(history.doc, rect.id)!.node.effects).toBeUndefined();
    history.undo();
    expect(findNode(history.doc, rect.id)!.node.effects?.outline?.width).toBe(1.5);
    history.undo();
    expect(findNode(history.doc, rect.id)!.node.effects).toBeUndefined();
  });

  it("converts colors inside effects when switching document colorMode (RGB <-> CMYK)", () => {
    const doc = createDocument({ name: "Mode", width: 100, height: 100, colorMode: "rgb" });
    const rect = createRect({
      width: 20,
      height: 20,
      effects: {
        outline: { enabled: true, width: 2, color: rgb(255, 0, 0), distance: 1, fill: rgb(255, 255, 255) },
        dropShadow: { enabled: true, offsetX: 1, offsetY: 1, blur: 2, color: { space: "rgb", r: 0, g: 0, b: 0, a: 0.5 } },
      },
    });
    doc.layers[0]!.children.push(rect);

    const { doc: cmykDoc } = applyCommand(doc, colorModeCommands(doc, "cmyk"));
    const node = findNode(cmykDoc, rect.id)!.node;
    expect(node.effects?.outline?.color.space).toBe("cmyk");
    expect(node.effects?.outline?.fill?.space).toBe("cmyk");
    expect(node.effects?.dropShadow?.color.space).toBe("cmyk");
  });

  it("cleanEffects returns null when empty", () => {
    expect(cleanEffects({})).toBeNull();
    expect(cleanEffects(undefined)).toBeNull();
  });

  it("converts preset colors between RGB and CMYK and formats summaries", () => {
    const fx = {
      outline: { enabled: true, width: 2.5, color: rgb(255, 255, 255), distance: 1.2, fill: rgb(0, 0, 0) },
      dropShadow: { enabled: true, offsetX: 2, offsetY: 2, blur: 3, color: { space: "rgb" as const, r: 0, g: 0, b: 0, a: 0.4 } },
    };
    const cmykFx = convertEffectsColorMode(fx, "cmyk");
    expect(cmykFx.outline?.color.space).toBe("cmyk");
    expect(cmykFx.outline?.fill?.space).toBe("cmyk");
    expect(cmykFx.dropShadow?.color.space).toBe("cmyk");
    expect(cmykFx.dropShadow?.color.a).toBe(0.4);
    expect(effectPresetSummary(fx)).toBe("Borde 2.5+1.2 mm · Sombra");
  });

  it("merges effect preset libraries using LWW timestamps and deletion tombstones", () => {
    const base = {
      outline: defaultOutlineEffect("rgb"),
    };
    const local = {
      version: 1 as const,
      presets: [
        { id: "p1", name: "Local newer", effects: base, createdAt: 100, updatedAt: 300 },
        { id: "p2", name: "Only local", effects: base, createdAt: 100, updatedAt: 150 },
      ],
      deleted: { p3: 400 },
    };
    const remote = {
      version: 1 as const,
      presets: [
        { id: "p1", name: "Remote older", effects: base, createdAt: 100, updatedAt: 200 },
        { id: "p3", name: "Deleted locally", effects: base, createdAt: 100, updatedAt: 250 },
        { id: "p4", name: "Only remote", effects: base, createdAt: 100, updatedAt: 260 },
      ],
    };
    const { merged, changedLocal, changedRemote } = mergeEffectPresetLibraries(local, remote);
    expect(changedLocal).toBe(true);
    expect(changedRemote).toBe(true);
    expect(merged.presets.map((p) => p.id)).toEqual(["p1", "p4", "p2"]);
    expect(merged.presets.find((p) => p.id === "p1")?.name).toBe("Local newer");
    expect(merged.deleted?.p3).toBe(400);
  });
});

describe("EDT contour border geometry", () => {
  it("computes exact distance, transparent gap when fill=null, colored gap when fill is set, and border ring", () => {
    const w = 61;
    const h = 61;
    const cx = 30;
    const cy = 30;
    const mask = new Uint8Array(w * h);
    // Single foreground pixel at center (30, 30)
    mask[cy * w + cx] = 255;

    const distSq = computeSquaredDistanceField(mask, w, h);
    expect(distSq[cy * w + cx]).toBe(0);
    expect(distSq[cy * w + (cx + 10)]).toBe(100);
    expect(distSq[(cy + 6) * w + (cx + 8)]).toBe(100); // 6^2 + 8^2 = 10^2

    // Distance = 5 px, width = 4 px, fill = null (transparent gap)
    const floating = paintContourBuffer(distSq, w, h, {
      distancePx: 5,
      widthPx: 4,
      color: rgb(255, 0, 0),
      fill: null,
    });
    const px = (buf: Uint8ClampedArray, x: number, y: number) => {
      const i = (y * w + x) * 4;
      return [buf[i]!, buf[i + 1]!, buf[i + 2]!, buf[i + 3]!] as const;
    };
    // At d = 3 (inside gap < 5): transparent
    expect(px(floating, cx + 3, cy)[3]).toBe(0);
    // At d = 7 (inside ring 5..9): opaque red
    expect(px(floating, cx + 7, cy)).toEqual([255, 0, 0, 255]);
    // At d = 12 (outside > 9): transparent
    expect(px(floating, cx + 12, cy)[3]).toBe(0);

    // Same distance + width, but with white interior fill
    const sticker = paintContourBuffer(distSq, w, h, {
      distancePx: 5,
      widthPx: 4,
      color: rgb(0, 0, 0),
      fill: rgb(255, 255, 255),
    });
    // At d = 3: opaque white fill
    expect(px(sticker, cx + 3, cy)).toEqual([255, 255, 255, 255]);
    // At d = 5 (seam between fill and border): fully opaque (zero translucent seam!)
    expect(px(sticker, cx + 5, cy)[3]).toBe(255);
    // At d = 7: opaque black border
    expect(px(sticker, cx + 7, cy)).toEqual([0, 0, 0, 255]);
    // At d = 12: transparent
    expect(px(sticker, cx + 12, cy)[3]).toBe(0);
  });
});

describe("SVG and PDF export with effects", () => {
  it("emits native SVG filters when no effectRasters are passed", () => {
    const doc = createDocument({ name: "SvgFx", width: 100, height: 100 });
    const rect = createRect({
      width: 20,
      height: 20,
      effects: {
        outline: { enabled: true, width: 1.5, color: rgb(0, 0, 0), distance: 1, fill: rgb(255, 255, 255) },
        blur: { enabled: true, radius: 2 },
        dropShadow: { enabled: true, offsetX: 2, offsetY: 2, blur: 3, color: { space: "rgb", r: 0, g: 0, b: 0, a: 0.5 } },
      },
    });
    doc.layers[0]!.children.push(rect);

    const svg = exportSvg(doc, { assets: new Map() });
    expect(svg).toContain(`filter="url(#fx-${rect.id})"`);
    expect(svg).toContain("<feMorphology");
    expect(svg).toContain("<feGaussianBlur");
    expect(svg).toContain("<feOffset");
  });

  it("embeds pre-rasterized effect PNG in exportPdf when effectRasters is supplied", async () => {
    const doc = createDocument({ name: "PdfFx", width: 100, height: 100 });
    const rect = createRect({
      width: 20,
      height: 20,
      effects: { blur: { enabled: true, radius: 2 } },
    });
    doc.layers[0]!.children.push(rect);

    // Valid 1x1 transparent PNG
    const tinyPng = Uint8Array.from(
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
        "base64",
      ),
    );
    const effectRasters = new Map([[rect.id, { png: tinyPng, bounds: { x: -6, y: -6, width: 32, height: 32 } }]]);
    const pdfBytes = await exportPdf(doc, { assets: new Map(), effectRasters });
    expect(pdfBytes.byteLength).toBeGreaterThan(200);
    // Header starts with %PDF-
    expect(new TextDecoder().decode(pdfBytes.slice(0, 5))).toBe("%PDF-");
  });
});
