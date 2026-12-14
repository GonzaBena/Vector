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
