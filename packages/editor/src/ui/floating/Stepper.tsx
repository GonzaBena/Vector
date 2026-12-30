import { Field } from "../Field";
import type { NumberKind } from "../fields";

type Props = {
  /** In lower case: names the buttons `Reducir tamaño`, `Aumentar tamaño` and the field `Tamaño`. */
  label: string;
  number: NumberKind;
  /** As shown; null when the objects differ. */
  value: string | null;
  onCommit(text: string): boolean;
  onPreview?(text: string | null): void;
  /** −1 or 1: each object changes from its own value. */
  onStep(direction: number): void;
};

/** A numeric field between its − and + buttons. */
export function Stepper({ label, number, value, onCommit, onPreview, onStep }: Props) {
  const button = (name: string, direction: number, path: string) => (
    <button type="button" className="bar-btn bar-step-btn" aria-label={`${name} ${label}`} title={`${name} ${label}`} onClick={() => onStep(direction)}>
      <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
        <path d={path} />
      </svg>
    </button>
  );
  return (
    <span className="bar-step">
      {button("Reducir", -1, "M2 6h8")}
      <Field label={label.charAt(0).toUpperCase() + label.slice(1)} number={number} value={value} onCommit={onCommit} onPreview={onPreview} />
      {button("Aumentar", 1, "M2 6h8M6 2v8")}
    </span>
  );
}
