import { loadImage } from "@napi-rs/canvas";
import { VectorError } from "../protocol";

/** Pixel size of an encoded raster image. */
export async function imageSize(bytes: Uint8Array): Promise<{ width: number; height: number }> {
  try {
    const img = await loadImage(Buffer.from(bytes));
    return { width: img.width, height: img.height };
  } catch {
    throw new VectorError("INVALID_IMAGE");
  }
}

/** Type of an encoded image from its magic bytes (PNG or JPEG only). */
export function sniffImage(bytes: Uint8Array): { mime: string; ext: string } {
  const b = (i: number) => bytes[i];
  if (b(0) === 0x89 && b(1) === 0x50 && b(2) === 0x4e && b(3) === 0x47) return { mime: "image/png", ext: "png" };
  if (b(0) === 0xff && b(1) === 0xd8 && b(2) === 0xff) return { mime: "image/jpeg", ext: "jpg" };
  throw new VectorError("INVALID_IMAGE", "not a PNG or JPEG");
}
