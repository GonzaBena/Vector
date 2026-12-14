import { useEffect, useRef, useState } from "react";
import { convertColor, toCssColor, type Color, type ColorMode } from "@vector/core";
import { Field } from "./Field";
import { formatChannel, formatHex, parseChannel, parseHex } from "./fields";

/** Turns an object's current color (null: none) into its new one. */
export type ColorUpdate = (current: Color | null) => Color | null;

type Props = {
  /** The document's color mode: CMYK shows C, M, Y, K; RGB shows a hex field and the picker. */
  mode: ColorMode;
  /** The current color of each target object (null: none). */
  colors: (Color | null)[];
  /** `Sin relleno`, `Sin trazo`. */
  noneLabel: string;
  /** One user action: becomes one exec. */
  onChange(update: ColorUpdate): void;
  /** While the native picker is open: shows `update` without sending it (null clears). */
  onPreview(update: ColorUpdate | null): void;
};

const CHANNELS = ["c", "m", "y", "k"] as const;
const NONE_BG = "linear-gradient(135deg,#1a1b1f 46%,#e05555 48%,#e05555 52%,#1a1b1f 54%)";
const MIXED_BG = "repeating-linear-gradient(45deg,#555 0 3px,#1a1b1f 3px 6px)";

/** The one value all of `values` share; undefined if they differ (or there are none). */
export function common<T>(values: T[]): T | undefined {
  const first = values[0];
  return values.length > 0 && values.every((v) => v === first) ? first : undefined;
}

/**
 * A fill or stroke color: swatch, a "none" button and fields in the document's color mode. With
 * several objects, a channel they do not share reads "mixto"; editing it sets it on all of them.
 */
export function ColorField({ mode, colors, noneLabel, onChange, onPreview }: Props) {
  const allNone = colors.every((c) => c === null);
  const someNone = colors.some((c) => c === null);
  const set = colors.filter((c): c is Color => c !== null);
  /** A field's value: shared by every object, empty when none has a color, else mixed. */
  const shared = (text: (c: Color) => string): string | null => {
    if (allNone) return "";
    return someNone ? null : (common(set.map(text)) ?? null);
  };

  const hex = (c: Color) => formatHex(convertColor(c, "rgb") as { r: number; g: number; b: number });
  const swatch = shared((c) => toCssColor(c));
  const background = allNone ? NONE_BG : swatch === null ? MIXED_BG : swatch;

  return (
    <div className="color-row">
      <span className="chip" style={{ background }} />
      <button type="button" className="btn none-btn" aria-label={noneLabel} title={noneLabel} aria-pressed={allNone}
        onClick={() => onChange(() => null)}>
        ⌀
      </button>
      {mode === "cmyk" ? (
        <div className="cmyk">
          {CHANNELS.map((ch) => {
            const letter = ch.toUpperCase();
            return (
              <Field
                key={ch}
                label={letter}
                value={shared((c) => formatChannel(letter, (convertColor(c, "cmyk") as Record<typeof ch, number>)[ch]))}
                onCommit={(text) => {
                  const v = parseChannel(text, letter);
                  if (v === null) return false;
                  onChange((c) => {
                    const base = c === null ? { space: "cmyk" as const, c: 0, m: 0, y: 0, k: 0, a: 1 } : convertColor(c, "cmyk");
                    return { ...base, [ch]: v } as Color;
                  });
                  return true;
                }}
              />
            );
          })}
        </div>
      ) : (
        <>
          <Field
            label="Hexadecimal"
            value={shared(hex)}
            style={{ flex: 1 }}
            onCommit={(text) => {
              const rgb = parseHex(text);
              if (rgb === null) return false;
              onChange((c) => ({ space: "rgb", ...rgb, a: c?.a ?? 1 }));
              return true;
            }}
          />
          <Picker value={set[0] ? hex(set[0]) : "#000000"} onChange={onChange} onPreview={onPreview} />
        </>
      )}
    </div>
  );
}

/** The native color picker: previews while it is open and sends one change when it closes. */
function Picker({ value, onChange, onPreview }: { value: string } & Pick<Props, "onChange" | "onPreview">) {
  const ref = useRef<HTMLInputElement>(null);
  const [picking, setPicking] = useState<string | null>(null);
  const toRgb = (text: string): ColorUpdate | null => {
    const rgb = parseHex(text);
    return rgb && ((c) => ({ space: "rgb", ...rgb, a: c?.a ?? 1 }));
  };
  // The native `change` fires once, when the picker closes (React's onChange fires on each input).
  const commit = useRef<(text: string) => void>(() => {});
  commit.current = (text) => {
    setPicking(null);
    const update = toRgb(text);
    if (update) onChange(update);
  };
  useEffect(() => {
    const el = ref.current!;
    const fn = () => commit.current(el.value);
    el.addEventListener("change", fn);
    return () => el.removeEventListener("change", fn);
  }, []);
  return (
    <input
      ref={ref}
      type="color"
      className="picker"
      aria-label="Elegir color"
      value={picking ?? value}
      onChange={(e) => {
        setPicking(e.target.value);
        onPreview(toRgb(e.target.value));
      }}
      onBlur={() => {
        // Cancelled (no `change` came): drop the preview and show the document's color again.
        if (picking === null) return;
        setPicking(null);
        onPreview(null);
      }}
    />
  );
}
