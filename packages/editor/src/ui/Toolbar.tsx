import type { ReactNode } from "react";
import { cmykToRgb, defaultStyle, findNode, gradientToCss, toCssColor, type Color, type Gradient, type VectorDocument } from "@vector/core";
import type { ToolId } from "../tools/types";
import { common } from "./ColorField";

type Tool = { id: ToolId; label: string; letter: string; icon: ReactNode; later?: boolean };

export type SwatchValue = { kind: "color"; css: string } | { kind: "none" } | { kind: "mixed" };

const cssOf = (c: Color): string => toCssColor(c.space === "cmyk" ? cmykToRgb(c) : c);

/** Common fill & stroke swatches for the selection, or the document color mode's default style when none is selected. */
export function selectionSwatches(
  doc: VectorDocument | null,
  ids: readonly string[],
): { fill: SwatchValue; stroke: SwatchValue } {
  const styled =
    doc === null
      ? []
      : ids
          .map((id) => findNode(doc, id)?.node)
          .filter(
            (n): n is NonNullable<typeof n> & { style: { fill: Color | null; fillGradient?: Gradient | null; stroke: { color: Color } | null } } =>
              n !== undefined && "style" in n,
          );
  if (styled.length === 0) {
    const def = defaultStyle("shape", doc?.colorMode ?? "rgb");
    return {
      fill: def.fill ? { kind: "color", css: cssOf(def.fill) } : { kind: "none" },
      stroke: def.stroke ? { kind: "color", css: cssOf(def.stroke.color) } : { kind: "none" },
    };
  }
  const commonFill = common(
    styled.map((n) => (n.style.fillGradient ? gradientToCss(n.style.fillGradient) : n.style.fill ? cssOf(n.style.fill) : null)),
  );
  const commonStroke = common(styled.map((n) => (n.style.stroke ? cssOf(n.style.stroke.color) : null)));
  const toSwatch = (v: string | null | undefined): SwatchValue =>
    v === undefined ? { kind: "mixed" } : v === null ? { kind: "none" } : { kind: "color", css: v };
  return { fill: toSwatch(commonFill), stroke: toSwatch(commonStroke) };
}

const swatchClass = (base: string, v: SwatchValue | undefined): string =>
  [base, v?.kind === "none" && "none", v?.kind === "mixed" && "mixed"].filter(Boolean).join(" ");

const svg = (children: ReactNode) => (
  <svg
    width="18"
    height="18"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.75"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    {children}
  </svg>
);

/** In design order; `null` is a separator. */
const TOOLS: (Tool | null)[] = [
  {
    id: "select",
    label: "Seleccionar (V)",
    letter: "V",
    icon: svg(<path d="M5.5 3.5l12 8.2-5.4 1.3-2.5 5.3z" fill="currentColor" strokeWidth="1.4" />),
  },
  {
    id: "nodes",
    label: "Nodos (A)",
    letter: "A",
    icon: svg(
      <>
        <path d="M5.5 3.5l11 7.6-4.9 1.2-2.3 4.8z" />
        <rect x="15.5" y="15.5" width="4.5" height="4.5" rx="0.6" />
      </>,
    ),
  },
  null,
  { id: "rect", label: "Rectángulo (M)", letter: "M", icon: svg(<rect x="3.75" y="5.5" width="16.5" height="13" rx="1.5" />) },
  { id: "ellipse", label: "Elipse (L)", letter: "L", icon: svg(<ellipse cx="12" cy="12" rx="8.5" ry="6.5" />) },
  {
    id: "line",
    label: "Línea (\\)",
    letter: "\\",
    icon: svg(
      <>
        <path d="M5.5 18.5L18.5 5.5" />
        <circle cx="5.5" cy="18.5" r="1.6" fill="currentColor" stroke="none" />
        <circle cx="18.5" cy="5.5" r="1.6" fill="currentColor" stroke="none" />
      </>,
    ),
  },
  {
    id: "pen",
    label: "Pluma (P)",
    letter: "P",
    icon: svg(
      <>
        <path d="M15.7 2.8l5.5 5.5-2.3 2.3-5.5-5.5z" />
        <path d="M18 10.5l-1.5 6.8L3.5 20.5l3.2-13 6.8-1.5" />
        <path d="M3.5 20.5l6.8-6.8" />
        <circle cx="11.5" cy="12.5" r="1.6" />
      </>,
    ),
  },
  {
    id: "text",
    label: "Texto (T)",
    letter: "T",
    icon: svg(<path d="M5 6.5V4.5h14v2M12 4.5v15M8.5 19.5h7" />),
  },
  null,
  {
    id: "artboard",
    label: "Mesa de trabajo (Shift+O)",
    letter: "⇧O",
    icon: svg(
      <>
        <rect x="6" y="6" width="12" height="12" rx="0.6" />
        <path d="M6 2.5v1.8M18 2.5v1.8M6 19.7v1.8M18 19.7v1.8M2.5 6h1.8M19.7 6h1.8M2.5 18h1.8M19.7 18h1.8" />
      </>,
    ),
  },
  {
    id: "hand",
    label: "Mano (H o espacio)",
    letter: "H",
    icon: svg(
      <path d="M18 11V6.5a1.5 1.5 0 0 0-3 0V10M15 10V4.5a1.5 1.5 0 0 0-3 0V10M12 10V5.5a1.5 1.5 0 0 0-3 0v6.2l-1.7-1.7a1.5 1.5 0 0 0-2.1 2.1l3.6 4.7A5.5 5.5 0 0 0 13.2 20H14a6 6 0 0 0 6-6v-3a1.5 1.5 0 0 0-2 0z" />,
    ),
  },
  {
    id: "zoom",
    label: "Zoom (Z)",
    letter: "Z",
    icon: svg(
      <>
        <circle cx="10.5" cy="10.5" r="6.5" />
        <path d="M15.3 15.3L20.5 20.5" />
      </>,
    ),
  },
];

type Props = { active: ToolId; onSelect?(id: ToolId): void; fill?: SwatchValue; stroke?: SwatchValue };

/** The tools column with fill & stroke swatches synced to the current selection. */
export function Toolbar({ active, onSelect, fill, stroke }: Props) {
  return (
    <nav aria-label="Herramientas" className="toolbar">
      {TOOLS.map((t, i) =>
        t === null ? (
          <div className="tool-sep" key={`sep${i}`} />
        ) : (
          <button
            type="button"
            key={t.id}
            className="tb"
            aria-label={t.label}
            title={t.later ? `${t.label} · 3c` : t.label}
            aria-pressed={t.id === active}
            disabled={t.later === true}
            onClick={() => onSelect?.(t.id)}
          >
            {t.icon}
            <small>{t.letter}</small>
          </button>
        ),
      )}
      <div className="swatches" aria-label="Relleno y trazo" role="img">
        <span className={swatchClass("fill", fill)} style={fill?.kind === "color" ? { background: fill.css } : undefined} />
        <span className={swatchClass("stroke", stroke)} style={stroke?.kind === "color" ? { borderColor: stroke.css } : undefined} />
      </div>
    </nav>
  );
}
