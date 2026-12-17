import { describe, expect, it } from "vitest";
import {
  applyRefinedAlphaMask,
  computeOpaqueBounds,
  detectBackgroundColor,
  removeBackgroundByColor,
} from "../src/index";

function makeSolidImage(w: number, h: number, bg: [number, number, number]): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    rgba[i * 4] = bg[0];
    rgba[i * 4 + 1] = bg[1];
    rgba[i * 4 + 2] = bg[2];
    rgba[i * 4 + 3] = 255;
  }
  return rgba;
}

function paintRect(
  rgba: Uint8ClampedArray,
  w: number,
  x0: number,
  y0: number,
  rw: number,
  rh: number,
  color: [number, number, number],
) {
  for (let y = y0; y < y0 + rh; y++) {
    for (let x = x0; x < x0 + rw; x++) {
      const i = (y * w + x) * 4;
      rgba[i] = color[0];
      rgba[i + 1] = color[1];
      rgba[i + 2] = color[2];
      rgba[i + 3] = 255;
    }
  }
}

describe("Background removal algorithms (@vector/core)", () => {
  it("detects corner background color and removes contiguous background while keeping enclosed white", () => {
    const w = 30;
    const h = 30;
    const img = makeSolidImage(w, h, [255, 255, 255]);
    // Draw a hollow red frame (10..20, 10..20) with a white interior (13..17, 13..17)
    paintRect(img, w, 10, 10, 10, 10, [220, 20, 20]);
    paintRect(img, w, 13, 13, 4, 4, [255, 255, 255]);

    const detected = detectBackgroundColor(img, w, h);
    expect(detected).toEqual({ r: 255, g: 255, b: 255 });

    const contiguous = removeBackgroundByColor(img, w, h, {
      targetColor: detected,
      mode: "contiguous",
      tolerance: 10,
    });
    // Outer corner removed
    expect(contiguous[0]).toBe(0);
    // Red frame kept
    expect(contiguous[11 * w + 11]).toBe(255);
    // Enclosed white interior preserved in contiguous mode!
    expect(contiguous[15 * w + 15]).toBe(255);

    const global = removeBackgroundByColor(img, w, h, {
      targetColor: detected,
      mode: "global",
      tolerance: 10,
    });
    // Enclosed white removed in global mode
    expect(global[15 * w + 15]).toBe(0);
    expect(global[11 * w + 11]).toBe(255);
  });

  it("refines alpha with choke (negative trims border) and computes tight opaque bounds", () => {
    const w = 40;
    const h = 40;
    const img = makeSolidImage(w, h, [255, 255, 255]);
    paintRect(img, w, 10, 10, 20, 20, [20, 80, 200]);

    const mask = removeBackgroundByColor(img, w, h, {
      targetColor: { r: 255, g: 255, b: 255 },
      mode: "contiguous",
      tolerance: 10,
    });

    const plain = applyRefinedAlphaMask(img, mask, w, h, { feather: 0, choke: 0, decontaminate: false });
    expect(computeOpaqueBounds(plain, w, h)).toEqual({ x: 10, y: 10, width: 20, height: 20 });

    // Contract mask by 2 px -> tight bounds shrink by ~2px on each side
    const choked = applyRefinedAlphaMask(img, mask, w, h, { feather: 0, choke: -2, decontaminate: true });
    const bounds = computeOpaqueBounds(choked, w, h)!;
    expect(bounds.x).toBeGreaterThanOrEqual(11);
    expect(bounds.width).toBeLessThan(20);
  });
});
