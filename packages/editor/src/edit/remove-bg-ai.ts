export type AiBgQuality = "fast" | "precise";

export type AiBgProgress = {
  key: string;
  current: number;
  total: number;
  pct: number;
  label: string;
};

function describeProgress(key: string): string {
  if (key.includes("fetch") || key.includes("download")) return "Descargando modelo IA…";
  if (key.includes("compute") || key.includes("inference")) return "Segmentando imagen…";
  return "Preparando IA…";
}

/**
 * Runs local ONNX/WASM foreground segmentation in the browser using `@imgly/background-removal`
 * (lazily imported so the main bundle stays lean) and returns a per-pixel alpha mask matching
 * `width × height`. Model weights are cached automatically by the browser for offline reuse.
 */
export async function runAiBackgroundMask(
  sourceBlob: Blob,
  width: number,
  height: number,
  opts: { quality: AiBgQuality; onProgress?: (p: AiBgProgress) => void },
): Promise<Uint8ClampedArray> {
  const { removeBackground } = await import("@imgly/background-removal");
  const model = opts.quality === "precise" ? "isnet_fp16" : "isnet_quint8";

  const outBlob = await removeBackground(sourceBlob, {
    model,
    output: { format: "image/png", quality: 1 },
    progress: (key, current, total) => {
      if (!opts.onProgress) return;
      const pct = total > 0 ? Math.max(0, Math.min(100, Math.round((current / total) * 100))) : 0;
      opts.onProgress({ key, current, total, pct, label: describeProgress(key) });
    },
  });

  const bitmap = await createImageBitmap(outBlob);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("No se pudo crear contexto 2D para leer la máscara IA");
    ctx.drawImage(bitmap, 0, 0, width, height);
    const data = ctx.getImageData(0, 0, width, height).data;
    const alpha = new Uint8ClampedArray(width * height);
    for (let i = 0; i < alpha.length; i++) alpha[i] = data[i * 4 + 3]!;
    return alpha;
  } finally {
    bitmap.close();
  }
}
