/**
 * The subset of CanvasRenderingContext2D the renderer uses, declared without DOM types so core
 * stays DOM-free. A browser `CanvasRenderingContext2D` and `@napi-rs/canvas`'s `SKRSContext2D`
 * are both assignable to it:
 * - `fillStyle`/`strokeStyle` are `unknown` because the real ones are `string | CanvasGradient |
 *   CanvasPattern`; the renderer only ever writes CSS color strings.
 * - `lineCap`/`lineJoin` are `string` (the real literal unions are assignable to it).
 * - Members are declared as methods so parameters compare bivariantly (e.g. `drawImage`'s
 *   `unknown` image vs. the real `CanvasImageSource` / `Image | Canvas`).
 */
export interface Render2DContext {
  save(): void;
  restore(): void;
  transform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  getTransform(): { a: number; b: number; c: number; d: number; e: number; f: number };

  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number): void;
  closePath(): void;
  fill(fillRule?: "nonzero"): void;
  stroke(): void;
  clip(): void;

  fillStyle: unknown;
  strokeStyle: unknown;
  lineWidth: number;
  lineCap: string;
  lineJoin: string;
  miterLimit: number;
  lineDashOffset?: number;
  setLineDash(segments: number[]): void;
  globalAlpha: number;
  globalCompositeOperation?: string;
  filter?: string;

  createLinearGradient?(x0: number, y0: number, x1: number, y1: number): { addColorStop(offset: number, color: string): void };
  createRadialGradient?(
    x0: number,
    y0: number,
    r0: number,
    x1: number,
    y1: number,
    r1: number,
  ): { addColorStop(offset: number, color: string): void };

  drawImage(image: unknown, dx: number, dy: number, dw: number, dh: number): void;
  getImageData?(sx: number, sy: number, sw: number, sh: number): { data: Uint8ClampedArray; width: number; height: number };
  putImageData?(imageData: unknown, dx: number, dy: number): void;
  createImageData?(sw: number, sh: number): { data: Uint8ClampedArray; width: number; height: number };
}
