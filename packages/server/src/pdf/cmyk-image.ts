/// <reference path="./lcms-wasm.d.ts" />
import { createCanvas, loadImage } from "@napi-rs/canvas";
import {
  cmsFLAGS_BLACKPOINTCOMPENSATION,
  instantiate,
  INTENT_RELATIVE_COLORIMETRIC,
  TYPE_CMYK_8,
  TYPE_RGB_8,
  type LcmsModule,
} from "lcms-wasm";
import type { CmykImageData, PdfIccProfile, PdfImageCmykConverter } from "@vector/core";

/** Pixels converted per LittleCMS WASM call to bound temporary heap allocations. */
const CHUNK_PIXELS = 262_144;

let lcmsPromise: Promise<LcmsModule> | undefined;
const transformCache = new Map<string, Promise<number>>();

function getLcms(): Promise<LcmsModule> {
  if (!lcmsPromise) lcmsPromise = instantiate();
  return lcmsPromise;
}

/**
 * Detects whether a JPEG byte stream is already 4-channel (CMYK / YCCK) by inspecting its SOF
 * frame header. Those images are already CMYK and must not be re-converted through sRGB.
 */
export function isCmykJpeg(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return false;
  let offset = 2;
  while (offset + 4 < bytes.byteLength) {
    if (bytes[offset] !== 0xff) break;
    while (offset < bytes.byteLength && bytes[offset] === 0xff) offset++;
    if (offset >= bytes.byteLength) break;
    const marker = bytes[offset++]!;
    if (marker === 0xd9 || marker === 0xda) break; // EOI or SOS
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue; // standalone
    if (offset + 2 > bytes.byteLength) break;
    const segLen = (bytes[offset]! << 8) | bytes[offset + 1]!;
    if (segLen < 2 || offset + segLen > bytes.byteLength) break;
    // SOF markers (excluding DHT=C4, JPG=C8, DAC=CC)
    const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof && segLen >= 8) {
      const components = bytes[offset + 7]!;
      return components === 4;
    }
    offset += segLen;
  }
  return false;
}

function getSrgbToCmykTransform(srgb: PdfIccProfile, cmyk: PdfIccProfile): Promise<number> {
  const key = `${srgb.info}::${cmyk.info}`;
  let pending = transformCache.get(key);
  if (!pending) {
    pending = (async () => {
      const lcms = await getLcms();
      const inProfile = lcms.cmsOpenProfileFromMem(srgb.bytes, srgb.bytes.byteLength);
      if (!inProfile) throw new Error(`lcms: failed to open input ICC profile "${srgb.info}"`);
      const outProfile = lcms.cmsOpenProfileFromMem(cmyk.bytes, cmyk.bytes.byteLength);
      if (!outProfile) {
        lcms.cmsCloseProfile(inProfile);
        throw new Error(`lcms: failed to open output ICC profile "${cmyk.info}"`);
      }
      const xform = lcms.cmsCreateTransform(
        inProfile,
        TYPE_RGB_8,
        outProfile,
        TYPE_CMYK_8,
        INTENT_RELATIVE_COLORIMETRIC,
        cmsFLAGS_BLACKPOINTCOMPENSATION,
      );
      // LittleCMS retains any data it needs inside the transform; profiles can be closed now.
      lcms.cmsCloseProfile(inProfile);
      lcms.cmsCloseProfile(outProfile);
      if (!xform) {
        throw new Error(`lcms: failed to build transform "${srgb.info}" -> "${cmyk.info}"`);
      }
      return xform;
    })().catch((err) => {
      transformCache.delete(key);
      throw err;
    });
    transformCache.set(key, pending);
  }
  return pending;
}

/**
 * Converts a straight RGBA pixel buffer to packed 8-bit CMYK using LittleCMS2 + ICC profiles.
 * Fully transparent pixels (`a === 0`) are mapped to white (`0, 0, 0, 0` ink) so bilinear viewer
 * filtering near alpha boundaries never introduces dark halos and streams compress cleanly.
 */
export async function convertRgbaToCmyk(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  srgb: PdfIccProfile,
  cmykProfile: PdfIccProfile,
): Promise<CmykImageData> {
  const pixelCount = width * height;
  const [lcms, xform] = await Promise.all([getLcms(), getSrgbToCmykTransform(srgb, cmykProfile)]);

  const cmyk = new Uint8Array(pixelCount * 4);
  const alpha = new Uint8Array(pixelCount);
  let hasTransparency = false;

  const chunkPixels = Math.min(pixelCount, CHUNK_PIXELS);
  const rgbChunk = new Uint8Array(chunkPixels * 3);

  for (let start = 0; start < pixelCount; start += CHUNK_PIXELS) {
    const count = Math.min(CHUNK_PIXELS, pixelCount - start);
    for (let i = 0; i < count; i++) {
      const p = start + i;
      const src = p * 4;
      const a = rgba[src + 3]!;
      alpha[p] = a;
      const dst = i * 3;
      if (a === 0) {
        hasTransparency = true;
        rgbChunk[dst] = 255;
        rgbChunk[dst + 1] = 255;
        rgbChunk[dst + 2] = 255;
      } else {
        if (a < 255) hasTransparency = true;
        rgbChunk[dst] = rgba[src]!;
        rgbChunk[dst + 1] = rgba[src + 1]!;
        rgbChunk[dst + 2] = rgba[src + 2]!;
      }
    }
    const view = count === chunkPixels ? rgbChunk : rgbChunk.subarray(0, count * 3);
    const out = lcms.cmsDoTransform(xform, view, count);
    cmyk.set(out, start * 4);
  }

  return {
    width,
    height,
    cmyk,
    ...(hasTransparency ? { alpha } : {}),
  };
}

/** Creates an ICC-backed `PdfImageCmykConverter` for `@vector/core`'s `exportPdf`. */
export function createCmykImageConverter(srgb: PdfIccProfile, cmykProfile: PdfIccProfile): PdfImageCmykConverter {
  return async (bytes: Uint8Array, mime: string): Promise<CmykImageData | null> => {
    if (mime !== "image/png" && mime !== "image/jpeg" && mime !== "image/webp") return null;
    if (mime === "image/jpeg" && isCmykJpeg(bytes)) return null;
    const img = await loadImage(Buffer.from(bytes));
    const width = img.width;
    const height = img.height;
    if (width <= 0 || height <= 0) return null;
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext("2d");
    ctx.drawImage(img, 0, 0, width, height);
    const { data } = ctx.getImageData(0, 0, width, height);
    return convertRgbaToCmyk(data, width, height, srgb, cmykProfile);
  };
}
