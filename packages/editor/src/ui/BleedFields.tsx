import { useRef, useState } from "react";
import type { Bleed } from "@vector/core";
import { Affix, filtered, useRefuse } from "./Field";
import { formatLength, size } from "./fields";

export const NO_BLEED: Bleed = { top: 0, right: 0, bottom: 0, left: 0 };

export const hasBleed = (b: Bleed | undefined): b is Bleed => b !== undefined && (b.top > 0 || b.right > 0 || b.bottom > 0 || b.left > 0);
export const sameBleed = (a: Bleed | undefined, b: Bleed | undefined): boolean => {
  const x = a ?? NO_BLEED;
  const y = b ?? NO_BLEED;
  return x.top === y.top && x.right === y.right && x.bottom === y.bottom && x.left === y.left;
};

type Side = keyof Bleed;
const SIDES: readonly { side: Side; label: string }[] = [
  { side: "top", label: "Arriba" },
  { side: "right", label: "Derecha" },
  { side: "bottom", label: "Abajo" },
  { side: "left", label: "Izquierda" },
];

/** Text → mm: empty is 0, an unparseable or negative text is `null` (the field is marked invalid). */
const toMm = (text: string): number | null => (text.trim() === "" ? 0 : size.parse(text));

function SideInput({ label, text, onText, ok }: { label: string; text: string; onText(t: string): void; ok: boolean }) {
  const ref = useRef<HTMLInputElement>(null);
  useRefuse(ref, size.allowed);
  return (
    <label className="lbl">
      {label}
      <Affix unit={size.unit}>
        <input
          ref={ref}
          className="vin"
          aria-label={`Sangrado ${label.toLowerCase()}`}
          value={text}
          aria-invalid={!ok}
          inputMode="decimal"
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => onText(filtered(e.currentTarget, size.allowed))}
          onBlur={() => {
            const n = toMm(text);
            if (n !== null) onText(formatLength(n));
          }}
        />
      </Affix>
    </label>
  );
}

/**
 * Bleed in mm for each side, with a lock that keeps the four equal (on at the start when they
 * already are). `onChange` receives the valid bleed on every edit; while any field is invalid
 * (`onValidity(false)`) the caller should hold off applying.
 */
export function BleedFields({
  value,
  onChange,
  onValidity,
  disabled = false,
}: {
  value: Bleed;
  onChange(b: Bleed): void;
  onValidity?(ok: boolean): void;
  disabled?: boolean;
}) {
  const [texts, setTexts] = useState<Record<Side, string>>(() => ({
    top: formatLength(value.top),
    right: formatLength(value.right),
    bottom: formatLength(value.bottom),
    left: formatLength(value.left),
  }));
  const [locked, setLocked] = useState(() => sameBleed({ ...value, right: value.top, bottom: value.top, left: value.top }, value));

  const publish = (next: Record<Side, string>) => {
    setTexts(next);
    const parsed = SIDES.map(({ side }) => toMm(next[side]));
    const ok = parsed.every((n) => n !== null);
    onValidity?.(ok);
    if (ok) onChange({ top: parsed[0]!, right: parsed[1]!, bottom: parsed[2]!, left: parsed[3]! });
  };

  const edit = (side: Side, text: string) =>
    publish(locked ? { top: text, right: text, bottom: text, left: text } : { ...texts, [side]: text });

  const toggleLock = () => {
    const next = !locked;
    setLocked(next);
    // Locking evens the sides out to the top value.
    if (next) publish({ top: texts.top, right: texts.top, bottom: texts.top, left: texts.top });
  };

  return (
    <div className="bleed-fields" role="group" aria-label="Sangrado" aria-disabled={disabled || undefined}>
      <div className="bleed-grid">
        {SIDES.map(({ side, label }) => (
          <fieldset key={side} className="bleed-cell" disabled={disabled}>
            <SideInput label={label} text={texts[side]} onText={(t) => edit(side, t)} ok={toMm(texts[side]) !== null} />
          </fieldset>
        ))}
        <button
          type="button"
          className={locked ? "btn bleed-lock on" : "btn bleed-lock"}
          aria-pressed={locked}
          aria-label="Sangrado uniforme"
          title={locked ? "Los cuatro lados iguales (clic para editarlos por separado)" : "Hacer los cuatro lados iguales"}
          disabled={disabled}
          onClick={toggleLock}
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="3.5" y="7.5" width="9" height="6" rx="1.2" />
            {locked ? <path d="M5.5 7.5V5.5a2.5 2.5 0 0 1 5 0v2" /> : <path d="M5.5 7.5V5.5a2.5 2.5 0 0 1 4.6-1.3" />}
          </svg>
        </button>
      </div>
    </div>
  );
}
