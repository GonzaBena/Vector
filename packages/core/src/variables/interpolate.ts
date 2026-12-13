import { VARIABLE_NAME_RE } from "../model/schema";
import type { Variable } from "../model/types";

export type InterpolateResult = { text: string; missing: string[]; mismatched: string[] };

const PLACEHOLDER_RE = /\{\{([^{}]*)\}\}/g;

/**
 * Replaces `{{name}}` (spaces inside the braces allowed) with text/number variable values.
 * Unknown names stay literal and are listed in `missing`; color/image variables stay literal
 * and are listed in `mismatched`. Placeholders whose name is not a valid variable name are
 * left untouched and not reported. Each name is listed once, in order of first appearance.
 */
export function interpolate(template: string, variables: Variable[]): InterpolateResult {
  const missing: string[] = [];
  const mismatched: string[] = [];
  const text = template.replace(PLACEHOLDER_RE, (whole, raw: string) => {
    const name = raw.trim();
    if (!VARIABLE_NAME_RE.test(name)) return whole;
    const v = variables.find((x) => x.name === name);
    if (!v) {
      if (!missing.includes(name)) missing.push(name);
      return whole;
    }
    if (v.type === "text") return v.value;
    if (v.type === "number") return String(v.value);
    if (!mismatched.includes(name)) mismatched.push(name);
    return whole;
  });
  return { text, missing, mismatched };
}
