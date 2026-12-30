/**
 * Parsing and formatting of the panels' fields. Pure: no DOM. A field shows only the number (es-AR,
 * decimal comma); its unit is a label outside. Parsers return null for anything that is not one
 * plain decimal (comma or point) in range, with an optional unit; the field then keeps its old value.
 */

/** Largest magnitude a length (mm) or angle field takes. */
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

/** `n` with at most `decimals` decimals, no trailing zeros, decimal comma: `12,5`, `200`. */
const plain = (n: number, decimals: number): string => {
  const f = 10 ** decimals;
  return String(Math.round(n * f) / f + 0).replace(".", ",");
};

/** mm per unit; the keys are lowercase. */
const UNITS: Record<string, number> = {
  mm: 1,
  cm: 10,
  m: 1000,
  in: 25.4,
  '"': 25.4,
  pulg: 25.4,
  pt: 25.4 / 72,
  px: 25.4 / 96,
};

const LENGTH = /^\s*([+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+))\s*(mm|cm|m|in|"|pulg|pt|px)?\s*$/i;

/**
 * `200`, `12,5`, `20 cm`, `1in`, `1"`, `10 pt`, `96px` → mm. A bare number is mm. Null for empty,
 * text, an unknown unit, two numbers, below `min` or beyond 10000 mm.
 */
export function parseLength(text: string, min = -LIMIT): number | null {
  const m = LENGTH.exec(text);
  if (!m) return null;
  const n = Number(m[1]!.replace(",", ".")) * UNITS[(m[2] ?? "mm").toLowerCase()]!;
  return Number.isFinite(n) && Math.abs(n) <= LIMIT && n >= min ? n + 0 : null;
}

/** `200`, `12,5`, `3,53` (mm, at most two decimals). */
export const formatLength = (n: number): string => plain(n, 2);

/** `12,5`, `-30 °` → degrees. */
export const parseDeg = (text: string): number | null => number(text, /\s*°$/);

/** `12,5`, `90` (at most one decimal, as the canvas labels). */
export const formatDeg = (n: number): string => plain(n, 1);

/** `50`, `12,5 %` → a percent between 0 and 100. */
export function parsePercent(text: string): number | null {
  const n = number(text, /\s*%$/);
  return n !== null && n >= 0 && n <= 100 ? n : null;
}

/** `12`, `10,5`, `12 pt` → a font size in pt, from 1 to 1000. */
export function parsePt(text: string): number | null {
  const n = number(text, /\s*pt$/i);
  return n !== null && n >= 1 && n <= 1000 ? n : null;
}

/** `12 pt`, `10,5 pt` (at most two decimals). */
export const formatPt = (n: number): string => `${plain(n, 2)} pt`;

/** `1,2`, `1.5` → a line height factor from 0,5 to 5. */
export function parseLineHeight(text: string): number | null {
  const n = number(text, /\s*×$/);
  return n !== null && n >= 0.5 && n <= 5 ? n : null;
}

/** `5`, `-2,5`, `10 %` → a character/word spacing percentage from -100 to 500. */
export function parseSpacingPercent(text: string): number | null {
  const n = number(text, /\s*%$/);
  return n !== null && n >= -100 && n <= 500 ? n : null;
}

/** `0`, `0,5`, `1,2 ×` → a paragraph spacing factor from 0 to 10. */
export function parseParagraphSpacing(text: string): number | null {
  const n = number(text, /\s*×$/);
  return n !== null && n >= 0 && n <= 10 ? n : null;
}

/** `100` (whole percent) */
export const formatPercent = (n: number): string => plain(n, 0);

/**
 * A color channel field: a plain number from 0 to 100, no sign, no letter; rounded to one decimal
 * as `formatChannel` shows it, so what is applied is what the field reads.
 */
export function parseChannel(text: string): number | null {
  const t = text.trim();
  const n = /[+\-%]/.test(t) ? null : parsePercent(t);
  return n === null ? null : Math.round(n * 10) / 10 + 0;
}

/** `80`, `12,5` */
export const formatChannel = (n: number): string => plain(n, 1);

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

/** What may be typed in the hex field. */
export const HEX_CHARS = /[0-9a-f#]/i;

/** `text` with only the characters `allowed` accepts (one character at a time). */
export const keepAllowed = (text: string, allowed: RegExp): string =>
  [...text].filter((c) => allowed.test(c)).join("");

/**
 * A numeric field: what may be typed, how it parses and shows, its unit (a label outside the
 * field) and its range, which the arrow keys' steps stay within.
 */
export type NumberKind = {
  /** One character that may be typed. */
  allowed: RegExp;
  parse(text: string): number | null;
  format(n: number): string;
  unit?: string;
  min: number;
  max: number;
  /** Increment for arrow keys, wheel and scrubbing (default 1). */
  step?: number;
};

/** Digits, separators, space, and the letters and quote of the units. */
const LENGTH_CHARS = /[0-9., "mcinpulgtx]/i;

/** A position (X, Y): may be negative. */
export const length: NumberKind = {
  allowed: /[-0-9., "mcinpulgtx]/i,
  parse: (t) => parseLength(t),
  format: formatLength,
  unit: "mm",
  min: -LIMIT,
  max: LIMIT,
};

/** A size (width, height, radius, stroke width): no sign. */
export const size: NumberKind = {
  allowed: LENGTH_CHARS,
  parse: (t) => parseLength(t, 0),
  format: formatLength,
  unit: "mm",
  min: 0,
  max: LIMIT,
};

export const angle: NumberKind = {
  allowed: /[-0-9., °]/,
  parse: parseDeg,
  format: formatDeg,
  unit: "°",
  min: -LIMIT,
  max: LIMIT,
};

export const percent: NumberKind = {
  allowed: /[0-9., %]/,
  parse: parsePercent,
  format: formatPercent,
  unit: "%",
  min: 0,
  max: 100,
};

/** The size of an isometric view, in percent: 100 = real lengths along its axes. */
export const viewScale: NumberKind = {
  allowed: /[0-9., %]/,
  parse: (t) => {
    const n = number(t, /\s*%$/);
    return n !== null && n >= 1 && n <= 1000 ? n : null;
  },
  format: (n) => plain(n, 2),
  unit: "%",
  min: 1,
  max: 1000,
};

/** A C, M, Y or K channel (its letter is a label outside the field). */
export const channel: NumberKind = {
  allowed: /[0-9.,]/,
  parse: parseChannel,
  format: formatChannel,
  min: 0,
  max: 100,
};

/** An R, G or B channel: a whole number from 0 to 255. */
export const byte: NumberKind = {
  allowed: /[0-9]/,
  parse: (t) => (/^\s*\d{1,3}\s*$/.test(t) && Number(t) <= 255 ? Number(t) : null),
  format: (n) => String(Math.round(n)),
  min: 0,
  max: 255,
};

/** A number variable's value: any decimal (no unit), so it can feed an opacity or a length alike. */
export const variableNumber: NumberKind = {
  allowed: /[-0-9.,]/,
  parse: (t) => number(t, null),
  format: (n) => plain(n, 4),
  min: -LIMIT,
  max: LIMIT,
};

/** A font size (the unit pt is a label outside the field). */
export const fontSize: NumberKind = {
  allowed: /[0-9., pt]/i,
  parse: parsePt,
  format: (n) => plain(n, 2),
  unit: "pt",
  min: 1,
  max: 1000,
};

/** A line height, as a factor of the font size. */
export const lineHeight: NumberKind = {
  allowed: /[0-9., ×]/,
  parse: parseLineHeight,
  format: (n) => plain(n, 2),
  unit: "×",
  min: 0.5,
  max: 5,
  step: 0.1,
};

/** Character or word spacing, as a percentage of the font size (-100 % to 500 %). */
export const spacingPercent: NumberKind = {
  allowed: /[-0-9., %]/,
  parse: parseSpacingPercent,
  format: (n) => plain(n, 1),
  unit: "%",
  min: -100,
  max: 500,
  step: 1,
};

/** Paragraph spacing, as a factor of the font size (0 × to 10 ×). */
export const paragraphSpacing: NumberKind = {
  allowed: /[0-9., ×]/,
  parse: parseParagraphSpacing,
  format: (n) => plain(n, 2),
  unit: "×",
  min: 0,
  max: 10,
  step: 0.1,
};
