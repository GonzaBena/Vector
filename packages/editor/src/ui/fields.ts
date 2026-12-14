/**
 * Parsing and formatting of the panels' fields. Pure: no DOM. Parsers return null for anything
 * that is not a plain decimal (comma or point) in range; the field then keeps its old value.
 */
import { degrees, mm2 } from "../view/format";

/** Largest magnitude a length or angle field takes. */
const LIMIT = 10000;

const DECIMAL = /^[+-]?(\d+([.,]\d*)?|[.,]\d+)$/;

/** `text` without surrounding spaces and without `suffix` (any case, spaces before it allowed). */
function number(text: string, suffix: RegExp | null): number | null {
  let t = text.trim();
  if (suffix) t = t.replace(suffix, "").trimEnd();
  if (!DECIMAL.test(t)) return null;
  const n = Number(t.replace(",", "."));
  return Number.isFinite(n) && Math.abs(n) <= LIMIT ? n + 0 : null;
}

/** `12,5`, `12.5`, `  7 mm` → mm. Null for empty, text, or |n| > 10000. */
export const parseMm = (text: string): number | null => number(text, /\s*mm$/i);

/** `70,00 mm` */
export const formatMm = (n: number): string => `${mm2(Math.round(n * 100) / 100 + 0)} mm`;

/** `12,5`, `-30 °` → degrees. */
export const parseDeg = (text: string): number | null => number(text, /\s*°$/);

/** `12,5°`, `90°` (at most one decimal, as the canvas labels). */
export const formatDeg = (n: number): string => degrees(n);

/** `50`, `12,5 %` → a percent between 0 and 100. */
export function parsePercent(text: string): number | null {
  const n = number(text, /\s*%$/);
  return n !== null && n >= 0 && n <= 100 ? n : null;
}

/** `100%` (whole percent) */
export const formatPercent = (n: number): string => `${Math.round(n) + 0}%`;

/** A color channel field (`M 80` or just `80`): a percent, its letter optional. */
export function parseChannel(text: string, letter: string): number | null {
  const t = text.trim();
  return parsePercent(t.slice(0, 1).toUpperCase() === letter ? t.slice(1) : t);
}

/** `M 80`, `C 12,5` */
export const formatChannel = (letter: string, n: number): string =>
  `${letter} ${String(Math.round(n * 10) / 10 + 0).replace(".", ",")}`;

/** `#ff8000`, `FF8000` or `#f80` → its channels; null otherwise. */
export function parseHex(text: string): { r: number; g: number; b: number } | null {
  let t = text.trim().replace(/^#/, "");
  if (/^[0-9a-f]{3}$/i.test(t)) t = [...t].map((c) => c + c).join("");
  if (!/^[0-9a-f]{6}$/i.test(t)) return null;
  const n = parseInt(t, 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

/** `#ff8000` */
export function formatHex(c: { r: number; g: number; b: number }): string {
  const h = (v: number) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, "0");
  return `#${h(c.r)}${h(c.g)}${h(c.b)}`;
}
