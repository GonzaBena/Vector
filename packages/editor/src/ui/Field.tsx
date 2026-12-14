import { useRef, useState, type CSSProperties, type KeyboardEvent } from "react";

type Props = {
  label: string;
  /** The value as shown; null when the selected objects differ (empty field reading "mixto"). */
  value: string | null;
  /**
   * The user confirmed `text` (Enter or leaving the field) and it differs from `value`. Returns
   * false when the text is invalid: the field shows `value` again and is marked invalid.
   */
  onCommit(text: string): boolean;
  style?: CSSProperties;
  className?: string;
};

/**
 * A text field that commits on Enter or blur and reverts on Esc. While the user types, the field
 * shows the draft and ignores changes of `value` (an MCP edit, an undo); otherwise it shows
 * `value`, so it follows the document.
 */
export function Field({ label, value, onCommit, style, className = "vin" }: Props) {
  // The draft lives in a ref too: Enter/Esc followed by blur must see it already cleared.
  const draft = useRef<string | null>(null);
  const [shown, setShown] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);

  const setDraft = (text: string | null) => {
    draft.current = text;
    setShown(text);
  };

  const commit = () => {
    const text = draft.current;
    setDraft(null);
    if (text === null || text.trim() === (value ?? "")) return;
    setInvalid(!onCommit(text));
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
    }
  };

  return (
    <input
      className={className}
      style={style}
      aria-label={label}
      aria-invalid={invalid}
      placeholder={value === null ? "mixto" : undefined}
      value={shown ?? value ?? ""}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => {
        setDraft(e.target.value);
        setInvalid(false);
      }}
      onKeyDown={onKeyDown}
      onBlur={commit}
    />
  );
}
