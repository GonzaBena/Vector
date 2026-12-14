import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { cmyk, convertColor, rgb, toCssColor, type CmykColor, type Color, type ColorMode, type RgbColor } from "@vector/core";
import { Dialog } from "./dialogs/Dialog";
import { Field } from "./Field";
import { byte, channel, formatHex, HEX_CHARS, parseHex } from "./fields";

type Rgb = { r: number; g: number; b: number };
/** Hue in degrees (0–360), saturation and value 0–1. */
type Hsv = { h: number; s: number; v: number };

export function hsvToRgb({ h, s, v }: Hsv): Rgb {
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    return v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
  };
  const to255 = (x: number) => Math.round(x * 255) + 0;
  return { r: to255(f(5)), g: to255(f(3)), b: to255(f(1)) };
}

export function rgbToHsv({ r, g, b }: Rgb): Hsv {
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  let h = 0;
  if (d > 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h = (h * 60 + 360) % 360;
  }
  return { h: h + 0, s: max === 0 ? 0 : d / max, v: max / 255 };
}

const rgbOf = (c: Color): RgbColor => convertColor(c, "rgb") as RgbColor;
const clamp01 = (n: number) => Math.min(1, Math.max(0, n));
/** Rounded to hundredths: keyboard steps don't pile up float noise. */
const r2 = (n: number) => Math.round(n * 100) / 100;

/** The none and mixed swatch backgrounds. */
export const NONE_BG = "linear-gradient(135deg,#1a1b1f 46%,#e05555 48%,#e05555 52%,#1a1b1f 54%)";

type Props = {
  /** `Color de relleno`, `Color de trazo`. */
  title: string;
  /** The document's color mode: what the fields show and what is applied. */
  mode: ColorMode;
  /** The color it starts from (the first object's); null: none. */
  initial: Color | null;
  /** Shows `color` on the canvas without sending it; null clears. */
  onPreview(color: Color | null): void;
  /** Aplicar: one exec. */
  onApply(color: Color): void;
  /** The dialog goes away (after Aplicar, Cancelar or Esc). */
  onClose(): void;
};

type State = { color: Color; hsv: Hsv };

/**
 * The color picker, a modal dialog centered on the screen: a saturation/brightness square and a hue
 * slider (HSV, for display only), the old and new colors, and fields in the document's mode (C, M,
 * Y, K or hex and R, G, B). What it applies is the color the fields show, in the document's mode:
 * typed values exactly, picked ones converted with `convertColor` (as the color-mode switch does).
 * Every change previews on the canvas (at most once a frame); closing without Aplicar, or going
 * away (the selection changed), drops the preview.
 */
export function ColorPicker({ title, mode, initial, onPreview, onApply, onClose }: Props) {
  const [state, setState] = useState<State>(() => {
    const color = initial ? convertColor(initial, mode) : mode === "cmyk" ? cmyk(0, 0, 0, 100) : rgb(0, 0, 0);
    return { color, hsv: rgbToHsv(rgbOf(color)) };
  });
  // Mirrors `state` synchronously: Enter in a field commits it and then applies, in one event.
  const current = useRef(state);
  // The document's mode may change while the dialog is open (the mode switch, Claude): what is
  // previewed and applied is always in the current one.
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const previewRef = useRef(onPreview);
  previewRef.current = onPreview;
  const frame = useRef(0);
  const previewed = useRef(false);
  const applied = useRef(false);

  useEffect(
    () => () => {
      cancelAnimationFrame(frame.current);
      frame.current = 0;
      if (previewed.current && !applied.current) previewRef.current(null);
    },
    [],
  );

  const update = (next: State) => {
    current.current = next;
    setState(next);
    frame.current ||= requestAnimationFrame(() => {
      frame.current = 0;
      previewed.current = true;
      previewRef.current(convertColor(current.current.color, modeRef.current));
    });
  };
  /** From the square or the slider. */
  const setHsv = (hsv: Hsv) => update({ hsv, color: convertColor({ space: "rgb", ...hsvToRgb(hsv), a: current.current.color.a }, mode) });
  /** From the fields: kept exactly; the square follows (a grey keeps the hue it had). */
  const setColor = (color: Color) => {
    const hsv = rgbToHsv(rgbOf(color));
    const was = current.current.hsv;
    if (hsv.s === 0 || hsv.v === 0) hsv.h = was.h;
    if (hsv.v === 0) hsv.s = was.s;
    update({ color, hsv });
  };

  const apply = () => {
    applied.current = true;
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    onApply(convertColor(current.current.color, modeRef.current));
    onClose();
  };

  const { color, hsv } = state;
  const shown = rgbOf(color);

  return (
    <Dialog
      title={title}
      className="color-dlg"
      onCancel={onClose}
      onDefault={apply}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancelar
          </button>
          <button type="button" className="btn pri" onClick={apply}>
            Aplicar
          </button>
        </>
      }
    >
      <Area
        className="cp-sv"
        label="Saturación y brillo"
        now={Math.round(hsv.s * 100)}
        text={`Saturación ${Math.round(hsv.s * 100)} %, brillo ${Math.round(hsv.v * 100)} %`}
        style={{ background: `linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, hsl(${hsv.h} 100% 50%))` }}
        onAt={(fx, fy) => setHsv({ ...current.current.hsv, s: fx, v: 1 - fy })}
        onStep={(dx, dy) => {
          const h = current.current.hsv;
          setHsv({ ...h, s: clamp01(r2(h.s + dx / 100)), v: clamp01(r2(h.v - dy / 100)) });
        }}
        autoFocus
      >
        <span className="cp-knob" style={{ left: `${hsv.s * 100}%`, top: `${(1 - hsv.v) * 100}%`, background: toCssColor({ ...shown, a: 1 }) }} />
      </Area>
      <Area
        className="cp-hue"
        label="Tono"
        now={Math.round(hsv.h)}
        max={360}
        onAt={(fx) => setHsv({ ...current.current.hsv, h: fx * 360 })}
        onStep={(dx, dy) => {
          const h = current.current.hsv;
          setHsv({ ...h, h: Math.min(360, Math.max(0, Math.round(h.h) + dx - dy)) });
        }}
      >
        <span className="cp-thumb" style={{ left: `${(hsv.h / 360) * 100}%` }} />
      </Area>
      <div className="cp-row">
        <div className="cp-compare" aria-hidden="true">
          <span style={{ background: initial ? toCssColor(initial) : NONE_BG }} title="Antes" />
          <span style={{ background: toCssColor(color) }} title="Ahora" />
        </div>
        {color.space === "cmyk" ? (
          <div className="cp-fields cmyk">
            {(["c", "m", "y", "k"] as const).map((ch) => (
              <Field
                key={ch}
                label={ch.toUpperCase()}
                prefix={ch.toUpperCase()}
                number={channel}
                value={channel.format(color[ch])}
                onCommit={(text) => {
                  const v = channel.parse(text);
                  if (v === null) return false;
                  setColor({ ...(current.current.color as CmykColor), [ch]: v });
                  return true;
                }}
              />
            ))}
          </div>
        ) : (
          <div className="cp-fields rgb">
            <Field
              label="Hexadecimal"
              allowed={HEX_CHARS}
              value={formatHex(shown)}
              onCommit={(text) => {
                const c = parseHex(text);
                if (c === null) return false;
                setColor({ space: "rgb", ...c, a: current.current.color.a });
                return true;
              }}
            />
            {(["r", "g", "b"] as const).map((ch) => (
              <Field
                key={ch}
                label={ch.toUpperCase()}
                prefix={ch.toUpperCase()}
                number={byte}
                value={byte.format(shown[ch])}
                onCommit={(text) => {
                  const v = byte.parse(text);
                  if (v === null) return false;
                  setColor({ ...(current.current.color as RgbColor), [ch]: v });
                  return true;
                }}
              />
            ))}
          </div>
        )}
      </div>
    </Dialog>
  );
}

type AreaProps = {
  className: string;
  label: string;
  now: number;
  max?: number;
  text?: string;
  style?: CSSProperties;
  /** The pointer at fractions (0–1) of the area's width and height. */
  onAt(fx: number, fy: number): void;
  /** An arrow key: ±1 (Shift: ±10) along x (right) or y (down). */
  onStep(dx: number, dy: number): void;
  autoFocus?: boolean;
  children: ReactNode;
};

/** A slider area: drag it (the pointer is captured) or step it with the arrow keys. */
function Area({ className, label, now, max = 100, text, style, onAt, onStep, autoFocus, children }: AreaProps) {
  const dragging = useRef(false);
  const at = (e: PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return;
    onAt(clamp01((e.clientX - r.left) / r.width), clamp01((e.clientY - r.top) / r.height));
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const d = e.shiftKey ? 10 : 1;
    const step = { ArrowLeft: [-d, 0], ArrowRight: [d, 0], ArrowUp: [0, -d], ArrowDown: [0, d] }[e.key];
    if (!step) return;
    e.preventDefault();
    onStep(step[0]!, step[1]!);
  };
  const stop = () => {
    dragging.current = false;
  };
  return (
    <div
      className={className}
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={now}
      aria-valuetext={text}
      data-autofocus={autoFocus || undefined}
      style={style}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.focus();
        e.currentTarget.setPointerCapture?.(e.pointerId);
        dragging.current = true;
        at(e);
      }}
      onPointerMove={(e) => dragging.current && at(e)}
      onPointerUp={stop}
      onPointerCancel={stop}
      onLostPointerCapture={stop}
      onKeyDown={onKeyDown}
    >
      {children}
    </div>
  );
}
