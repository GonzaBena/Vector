import { useState } from "react";
import { convertColor, toCssColor, type Color, type ColorMode } from "@vector/core";
import { ColorPicker, NONE_BG } from "./ColorPicker";
import { Field } from "./Field";
import { channel, formatHex, HEX_CHARS, parseHex } from "./fields";

/** Turns an object's current color (null: none) into its new one. */
export type ColorUpdate = (current: Color | null) => Color | null;

type Props = {
  /** The document's color mode: CMYK shows C, M, Y, K; RGB shows a hex field. */
  mode: ColorMode;
  /** The current color of each target object (null: none). */
  colors: (Color | null)[];
  /** `relleno`, `trazo`: names the swatch (`Elegir color de relleno`) and the picker. */
  what: string;
  /** `Sin relleno`, `Sin trazo`. */
  noneLabel: string;
  /** One user action: becomes one exec. */
  onChange(update: ColorUpdate): void;
  /** While the picker is open: shows `update` without sending it (null clears). */
  onPreview(update: ColorUpdate | null): void;
  /** Without the "none" button (a variable's color is never none). Default: with it. */
  allowNone?: boolean;
};

const CHANNELS = ["c", "m", "y", "k"] as const;
const MIXED_BG = "repeating-linear-gradient(45deg,#555 0 3px,#1a1b1f 3px 6px)";

/** Every object gets `color`, keeping its own opacity. */
export const recolor = (color: Color): ColorUpdate => (c) => ({ ...color, a: c?.a ?? color.a });

/** The one value all of `values` share; undefined if they differ (or there are none). */
export function common<T>(values: T[]): T | undefined {
  const first = values[0];
  return values.length > 0 && values.every((v) => v === first) ? first : undefined;
}

/**
 * A fill or stroke color: swatch, a "none" button and fields in the document's color mode. With
 * several objects, a channel they do not share reads "mixto"; editing it sets it on all of them.
 * The swatch opens the color picker, starting from the first object's color.
 */
export function ColorField({ mode, colors, what, noneLabel, onChange, onPreview, allowNone = true }: Props) {
  const [picking, setPicking] = useState(false);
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
      <button type="button" className="chip swatch" aria-label={`Elegir color de ${what}`} title={`Elegir color de ${what}`}
        style={{ background }} onClick={() => setPicking(true)} />
      {allowNone && (
        <button type="button" className="btn none-btn" aria-label={noneLabel} title={noneLabel} aria-pressed={allNone}
          onClick={() => onChange(() => null)}>
          ⌀
        </button>
      )}
      {mode === "cmyk" ? (
        <div className="cmyk">
          {CHANNELS.map((ch) => {
            const letter = ch.toUpperCase();
            return (
              <Field
                key={ch}
                label={letter}
                prefix={letter}
                number={channel}
                value={shared((c) => channel.format((convertColor(c, "cmyk") as Record<typeof ch, number>)[ch]))}
                onCommit={(text) => {
                  const v = channel.parse(text);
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
        <Field
          label="Hexadecimal"
          allowed={HEX_CHARS}
          value={shared(hex)}
          style={{ flex: 1 }}
          onCommit={(text) => {
            const rgb = parseHex(text);
            if (rgb === null) return false;
            onChange((c) => ({ space: "rgb", ...rgb, a: c?.a ?? 1 }));
            return true;
          }}
        />
      )}
      {picking && (
        <ColorPicker
          title={`Color de ${what}`}
          mode={mode}
          initial={set[0] ?? null}
          onPreview={(color) => onPreview(color && recolor(color))}
          onApply={(color) => onChange(recolor(color))}
          onClose={() => setPicking(false)}
        />
      )}
    </div>
  );
}
