import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { keepAllowed, type NumberKind } from "./fields";
import { useScrub } from "./use-scrub";

type Props = {
  label: string;
  /** The value as shown; null when the selected objects differ (empty field reading "mixto"). */
  value: string | null;
  /**
   * The user confirmed `text` (Enter or leaving the field) and it differs from `value`. Returns
   * false when the text is invalid: the field shows `value` again and is marked invalid.
   */
  onCommit(text: string): boolean;
  /**
   * Shows what committing `text` would do while the value is dragged or typed (invalid text shows
   * nothing); null when it ends without a commit. After a commit the edit itself takes over.
   */
  onPreview?(text: string | null): void;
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
export function Field({ label, value, onCommit, onPreview, number, allowed = number?.allowed, prefix, style, className = "vin" }: Props) {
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

  /** True while `onPreview` has something of this field's on screen. */
  const previewing = useRef(false);
  const live = useRef(onPreview);
  live.current = onPreview;
  const preview = (text: string | null) => {
    if (text === null && !previewing.current) return;
    previewing.current = text !== null;
    live.current?.(text);
  };
  // The field went away half way (another selection): nothing of it stays on screen.
  useEffect(
    () => () => {
      if (previewing.current) live.current?.(null);
    },
    [],
  );

  const send = (text: string) => {
    if (text.trim() === (value ?? "")) return preview(null);
    const ok = onCommit(text);
    setInvalid(!ok);
    if (ok) previewing.current = false;
    else preview(null);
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
      preview(null);
    } else if (number && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      e.preventDefault();
      stepBy((e.key === "ArrowUp" ? 1 : -1) * (e.shiftKey ? 10 : 1));
    }
  };

  /** Sends the value `n` steps from the current one (the draft, an earlier step still in flight, or `value`). */
  const stepBy = (n: number) => {
    if (!number) return;
    const base = number.parse(draft.current ?? stepped.current?.text ?? value ?? "");
    if (base === null) return;
    const step = number.step ?? 1;
    const raw = Math.round((base + n * step) * 1e6) / 1e6;
    const next = Math.min(number.max, Math.max(number.min, raw));
    setDraft(null);
    sendStepped(number.format(next));
  };

  /** Sends `text` and remembers it as the last step, so a quick next step starts from it. */
  const sendStepped = (text: string) => {
    const was = stepped.current;
    if (text !== (was?.text ?? value)) stepped.current = { text, on: was ? [...was.on, was.text] : [value] };
    send(text);
  };

  // The wheel steps a focused numeric field; an unfocused one lets the panel scroll.
  const wheel = useRef<(e: WheelEvent) => void>(() => {});
  wheel.current = (e) => {
    if (!number || document.activeElement !== ref.current || e.deltaY === 0) return;
    e.preventDefault();
    stepBy((e.deltaY < 0 ? 1 : -1) * (e.shiftKey ? 10 : 1));
  };
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fn = (e: WheelEvent) => wheel.current(e);
    el.addEventListener("wheel", fn, { passive: false });
    return () => el.removeEventListener("wheel", fn);
  }, []);

  const scrub = useScrub({
    enabled: number !== undefined,
    start: () => (number ? number.parse(draft.current ?? stepped.current?.text ?? value ?? "") : null),
    min: number?.min ?? 0,
    max: number?.max ?? 0,
    step: number?.step ?? 1,
    format: number?.format ?? String,
    preview: (text) => {
      // Dropped: back to what was typed and not committed yet, if anything.
      setShown(text ?? draft.current);
      preview(text ?? draft.current);
    },
    // The release replaces whatever was typed and not yet committed: blur must not send it again.
    commit: (text) => {
      setDraft(null);
      sendStepped(text);
    },
  });

  return (
    <Affix unit={number?.unit} prefix={prefix} style={style} scrub={scrub}>
      <input
        ref={ref}
        className={className}
        aria-label={label}
        aria-invalid={invalid}
        placeholder={value === null ? "mixto" : undefined}
        value={shown ?? value ?? ""}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => {
          const text = filtered(e.currentTarget, allowed);
          setDraft(text);
          preview(text);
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
export function Affix({
  unit,
  prefix,
  style,
  scrub,
  children,
}: {
  unit?: string;
  prefix?: string;
  style?: CSSProperties;
  /** The handlers that make the unit and the prefix a drag handle for the value (see `useScrub`). */
  scrub?: object;
  children: ReactNode;
}) {
  if (unit === undefined && prefix === undefined) return <span className="affix" style={style}>{children}</span>;
  const dragHandle = scrub !== undefined && "onPointerDown" in scrub ? "" : undefined;
  return (
    <span
      className="affix"
      style={{ ...style, "--unit-w": `${unit?.length ?? 0}ch`, "--prefix-w": `${prefix?.length ?? 0}ch` } as CSSProperties}
      data-unit={unit !== undefined || undefined}
      data-prefix={prefix !== undefined || undefined}
    >
      {prefix !== undefined && <span className="prefix" data-scrub={dragHandle} {...scrub}>{prefix}</span>}
      {children}
      {unit !== undefined && <span className="unit" data-scrub={dragHandle} {...scrub}>{unit}</span>}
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
