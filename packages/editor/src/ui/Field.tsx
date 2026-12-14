import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { keepAllowed, type NumberKind } from "./fields";

type Props = {
  label: string;
  /** The value as shown; null when the selected objects differ (empty field reading "mixto"). */
  value: string | null;
  /**
   * The user confirmed `text` (Enter or leaving the field) and it differs from `value`. Returns
   * false when the text is invalid: the field shows `value` again and is marked invalid.
   */
  onCommit(text: string): boolean;
  /** A numeric field: only its characters can be typed, its unit shows outside, arrows step it. */
  number?: NumberKind;
  /** The characters that can be typed, for a field that is not a `number` (the hex field). */
  allowed?: RegExp;
  /** A label before the value, inside the field's box (a CMYK channel's letter). */
  prefix?: string;
  style?: CSSProperties;
  className?: string;
};

/**
 * A text field that commits on Enter or blur and reverts on Esc. While the user types, the field
 * shows the draft and ignores changes of `value` (an MCP edit, an undo); otherwise it shows
 * `value`, so it follows the document. A numeric field's Up and Down keys step it by 1 (Shift: 10)
 * and commit each step.
 */
export function Field({ label, value, onCommit, number, allowed = number?.allowed, prefix, style, className = "vin" }: Props) {
  // The draft lives in a ref too: Enter/Esc followed by blur must see it already cleared.
  const draft = useRef<string | null>(null);
  /**
   * The last arrow step sent while `value` has not caught up with it: the next step starts from it,
   * so presses faster than the edits add up. `on` holds the values `value` may show meanwhile (the
   * one before the first step, then each earlier step); any other value is someone else's change.
   */
  const stepped = useRef<{ text: string; on: (string | null)[] } | null>(null);
  if (stepped.current !== null && (value === stepped.current.text || !stepped.current.on.includes(value))) {
    stepped.current = null;
  }
  const [shown, setShown] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  useRefuse(ref, allowed);

  const setDraft = (text: string | null) => {
    draft.current = text;
    setShown(text);
  };

  const send = (text: string) => {
    if (text.trim() === (value ?? "")) return;
    setInvalid(!onCommit(text));
  };

  const commit = () => {
    const text = draft.current;
    setDraft(null);
    if (text !== null) send(text);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      commit();
    } else if (e.key === "Escape") {
      // Prevented: Esc reverts the field and does not also deselect.
      e.preventDefault();
      setDraft(null);
      setInvalid(false);
    } else if (number && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      e.preventDefault();
      const base = number.parse(draft.current ?? stepped.current?.text ?? value ?? "");
      if (base === null) return;
      const step = (e.key === "ArrowUp" ? 1 : -1) * (e.shiftKey ? 10 : 1);
      const next = Math.min(number.max, Math.max(number.min, base + step));
      setDraft(null);
      const text = number.format(next);
      const was = stepped.current;
      if (text !== (was?.text ?? value)) stepped.current = { text, on: was ? [...was.on, was.text] : [value] };
      send(text);
    }
  };

  return (
    <Affix unit={number?.unit} prefix={prefix} style={style}>
      <input
        ref={ref}
        className={className}
        aria-label={label}
        aria-invalid={invalid}
        placeholder={value === null ? "mixto" : undefined}
        value={shown ?? value ?? ""}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => {
          setDraft(filtered(e.currentTarget, allowed));
          setInvalid(false);
        }}
        onKeyDown={onKeyDown}
        onBlur={commit}
      />
    </Affix>
  );
}

/**
 * A field with its unit after the value and an optional label before it, both inside the field's
 * box, grey and outside the input's text. Without either, just the field.
 */
export function Affix({ unit, prefix, style, children }: { unit?: string; prefix?: string; style?: CSSProperties; children: ReactNode }) {
  if (unit === undefined && prefix === undefined) return <span className="affix" style={style}>{children}</span>;
  return (
    <span
      className="affix"
      style={{ ...style, "--unit-w": `${unit?.length ?? 0}ch`, "--prefix-w": `${prefix?.length ?? 0}ch` } as CSSProperties}
      data-unit={unit !== undefined || undefined}
      data-prefix={prefix !== undefined || undefined}
    >
      {prefix !== undefined && <span className="prefix">{prefix}</span>}
      {children}
      {unit !== undefined && <span className="unit">{unit}</span>}
    </span>
  );
}

/**
 * The input's text with only the `allowed` characters (a paste or a drop may bring others). When
 * some were dropped, the DOM gets the filtered text and the caret stays where the user had it.
 */
export function filtered(input: HTMLInputElement, allowed: RegExp | undefined): string {
  const raw = input.value;
  if (!allowed) return raw;
  const text = keepAllowed(raw, allowed);
  if (text !== raw) {
    const caret = keepAllowed(raw.slice(0, input.selectionStart ?? raw.length), allowed).length;
    input.value = text;
    input.setSelectionRange(caret, caret);
  }
  return text;
}

/**
 * Refuses typing (or pasting) text with no `allowed` character: the key does nothing, so a typed
 * letter never replaces the selected value. Text with some allowed characters goes in and
 * `filtered` drops the rest.
 */
export function useRefuse(ref: { current: HTMLInputElement | null }, allowed: RegExp | undefined): void {
  useEffect(() => {
    const el = ref.current;
    if (!el || !allowed) return;
    const fn = (e: InputEvent) => {
      if (!e.inputType.startsWith("insert")) return;
      const text = e.data ?? e.dataTransfer?.getData("text/plain") ?? null;
      if (text !== null && text !== "" && keepAllowed(text, allowed) === "") e.preventDefault();
    };
    el.addEventListener("beforeinput", fn);
    return () => el.removeEventListener("beforeinput", fn);
  }, [ref, allowed]);
}
