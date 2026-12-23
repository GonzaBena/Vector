import { VectorError } from "../protocol";

/** Pixel size of an encoded raster image. */
export async function imageSize(bytes: Uint8Array): Promise<{ width: number; height: number }> {
  try {
    const { loadImage } = await import("@napi-rs/canvas");
    const img = await loadImage(Buffer.from(bytes));
    return { width: img.width, height: img.height };
  } catch {
    throw new VectorError("INVALID_IMAGE");
  }
}

/** Type of an encoded image from its magic bytes (PNG, JPEG, or WebP). */
export function sniffImage(bytes: Uint8Array): { mime: string; ext: string } {
  const b = (i: number) => bytes[i];
  if (b(0) === 0x89 && b(1) === 0x50 && b(2) === 0x4e && b(3) === 0x47) return { mime: "image/png", ext: "png" };
  if (b(0) === 0xff && b(1) === 0xd8 && b(2) === 0xff) return { mime: "image/jpeg", ext: "jpg" };
  if (
    bytes.length >= 12 &&
    b(0) === 0x52 && b(1) === 0x49 && b(2) === 0x46 && b(3) === 0x46 &&
    b(8) === 0x57 && b(9) === 0x45 && b(10) === 0x42 && b(11) === 0x50
  ) {
    return { mime: "image/webp", ext: "webp" };
  }
  throw new VectorError("INVALID_IMAGE", "not a PNG, JPEG, or WebP");
}

/** Transcodes a WebP image to PNG so pdf-lib can embed it when not converting to CMYK. */
export async function transcodeImageToPng(bytes: Uint8Array, mime: string): Promise<Uint8Array | null> {
  if (mime !== "image/webp") return null;
  const { createCanvas, loadImage } = await import("@napi-rs/canvas");
  const img = await loadImage(Buffer.from(bytes));
  if (img.width <= 0 || img.height <= 0) return null;
  const canvas = createCanvas(img.width, img.height);
  canvas.getContext("2d").drawImage(img, 0, 0);
  return new Uint8Array(await canvas.encode("png"));
}
