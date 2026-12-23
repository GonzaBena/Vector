import { resolve } from "node:path";

export const DEFAULT_DESKTOP_PORT = 7430;
export const APP_BG_COLOR = "#1c1d21";

export type WindowState = {
  x?: number;
  y?: number;
  width: number;
  height: number;
  maximized?: boolean;
};

export type DisplayBounds = { x: number; y: number; width: number; height: number };

const DEFAULT_WIDTH = 1440;
const DEFAULT_HEIGHT = 900;
const MIN_WIDTH = 800;
const MIN_HEIGHT = 560;

/** Extracts `.vct` / `.vctt` file paths from an argv array, resolving relative paths against `cwd`. */
export function extractDocArgs(argv: readonly string[], cwd: string = process.cwd()): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const arg of argv) {
    if (!arg || arg.startsWith("-")) continue;
    if (!/\.vctt?$/i.test(arg)) continue;
    const abs = resolve(cwd, arg);
    if (seen.has(abs)) continue;
    seen.add(abs);
    out.push(abs);
  }
  return out;
}

/** Parses `VECTOR_DESKTOP_PORT` (or falls back to `DEFAULT_DESKTOP_PORT`). */
export function resolveDesktopPort(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.VECTOR_DESKTOP_PORT;
  if (raw === undefined || raw.trim() === "") return DEFAULT_DESKTOP_PORT;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0 || n > 65535) return DEFAULT_DESKTOP_PORT;
  return n;
}

/** Encodes a local document path into the editor's `#/path/to/file.vct` URL hash. */
export function buildInitialUrl(baseUrl: string, initialFile?: string): string {
  const clean = baseUrl.endsWith("/") ? baseUrl.slice(0, -1) : baseUrl;
  if (!initialFile) return `${clean}/`;
  const normalized = initialFile.replace(/\\/g, "/");
  const hash = "#" + normalized.split("/").map(encodeURIComponent).join("/");
  return `${clean}/${hash}`;
}

/** Validates and clamps persisted window bounds so the window always opens on-screen. */
export function clampWindowState(
  raw: unknown,
  displays: readonly DisplayBounds[],
): WindowState {
  const obj = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  const width =
    typeof obj.width === "number" && Number.isFinite(obj.width)
      ? Math.max(MIN_WIDTH, Math.round(obj.width))
      : DEFAULT_WIDTH;
  const height =
    typeof obj.height === "number" && Number.isFinite(obj.height)
      ? Math.max(MIN_HEIGHT, Math.round(obj.height))
      : DEFAULT_HEIGHT;
  const maximized = obj.maximized === true;

  if (typeof obj.x === "number" && Number.isFinite(obj.x) && typeof obj.y === "number" && Number.isFinite(obj.y)) {
    const x = Math.round(obj.x);
    const y = Math.round(obj.y);
    const visible =
      displays.length === 0 ||
      displays.some((d) => x + 80 > d.x && x < d.x + d.width - 80 && y + 40 > d.y && y < d.y + d.height - 40);
    if (visible) return { x, y, width, height, maximized };
  }
  return { width, height, maximized };
}
