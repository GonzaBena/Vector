import { interpolate, VARIABLE_NAME_RE, type Variable } from "@vector/core";

const PLACEHOLDER_RE = /\{\{([^{}]*)\}\}/g;

/**
 * A `{{name}}` of the content that names a text/number variable: one block while a text is edited.
 * `rs`/`re` are its range in the raw content, `ds`/`de` the range of its value in the display text.
 */
export type Chip = { rs: number; re: number; ds: number; de: number };

/** The text as it is shown while edited (variables replaced by their values) and where each one sits. */
export type Display = { text: string; chips: Chip[] };

/** `raw` with every resolvable `{{name}}` replaced by its value; unknown or mistyped ones stay literal and editable. */
export function displayOf(raw: string, variables: readonly Variable[]): Display {
  let text = "";
  let last = 0;
  const chips: Chip[] = [];
  for (const m of raw.matchAll(PLACEHOLDER_RE)) {
    const name = m[1]!.trim();
    if (!VARIABLE_NAME_RE.test(name)) continue;
    const r = interpolate(m[0], variables as Variable[]);
    if (r.missing.length > 0 || r.mismatched.length > 0) continue;
    const rs = m.index!;
    text += raw.slice(last, rs);
    const ds = text.length;
    text += r.text;
    chips.push({ rs, re: rs + m[0].length, ds, de: text.length });
    last = rs + m[0].length;
  }
  return { text: text + raw.slice(last), chips };
}

/** The display offset of raw offset `i` (inside a chip: the start of its value). */
export function rawToDisplay(d: Display, i: number): number {
  let shift = 0;
  for (const c of d.chips) {
    if (i <= c.rs) break;
    if (i < c.re) return c.ds;
    shift = c.de - c.re;
  }
  return i + shift;
}

/** The raw offset of display offset `j` (inside a chip's value: the nearer of its two edges). */
export function displayToRaw(d: Display, j: number): number {
  let shift = 0;
  for (const c of d.chips) {
    if (j <= c.ds) break;
    if (j < c.de) return j - c.ds < c.de - j ? c.rs : c.re;
    shift = c.de - c.re;
  }
  return j - shift;
}

/** `i` moved out of a chip it falls inside: to its end going forward (`dir` > 0), to its start going back. */
export function snapOut(chips: readonly Chip[], i: number, dir: 1 | -1): number {
  for (const c of chips) if (c.rs < i && i < c.re) return dir > 0 ? c.re : c.rs;
  return i;
}

/**
 * What an input event did to `old` (the field's new value is `next`), widened so it never cuts a
 * chip in two: deleting one `}` of `{{name}}`, or typing inside it, replaces the whole chip.
 * Null when the edit leaves every chip whole (use `next` as is).
 */
export function healEdit(old: string, next: string, chips: readonly Chip[]): { content: string; caret: number } | null {
  if (chips.length === 0) return null;
  const max = Math.min(old.length, next.length);
  let p = 0;
  while (p < max && old[p] === next[p]) p++;
  let s = 0;
  while (s < max - p && old[old.length - 1 - s] === next[next.length - 1 - s]) s++;
  let a = p;
  let b = old.length - s;
  for (const c of chips) {
    const cuts = a === b ? c.rs < a && a < c.re : c.rs < b && c.re > a && (c.rs < a || c.re > b);
    if (cuts) {
      a = Math.min(a, c.rs);
      b = Math.max(b, c.re);
    }
  }
  if (a === p && b === old.length - s) return null;
  const inserted = next.slice(p, next.length - s);
  return { content: old.slice(0, a) + inserted + old.slice(b), caret: a + inserted.length };
}
