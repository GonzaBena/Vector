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
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
    {children}
  </svg>
);

/** In design order; `null` is a separator. */
const TOOLS: (Tool | null)[] = [
  { id: "select", label: "Seleccionar (V)", letter: "V", icon: svg(<path d="M5 3l14 8-6 2-3 6z" />) },
  { id: "nodes", label: "Nodos (A)", letter: "A", icon: svg(<path d="M5 3l14 8-6 2-3 6z" fill="currentColor" />) },
  null,
  { id: "rect", label: "Rectángulo (M)", letter: "M", icon: svg(<rect x="4" y="6" width="16" height="12" rx="1" />) },
  { id: "ellipse", label: "Elipse (L)", letter: "L", icon: svg(<ellipse cx="12" cy="12" rx="8" ry="6" />) },
  { id: "line", label: "Línea (\\)", letter: "\\", icon: svg(<path d="M5 19L19 5" />) },
  {
    id: "pen",
    label: "Pluma (P)",
    letter: "P",
    icon: svg(
      <>
        <path d="M12 3l6 9-6 9-6-9z" />
        <circle cx="12" cy="12" r="1.5" />
      </>,
    ),
  },
  { id: "text", label: "Texto (T)", letter: "T", icon: svg(<path d="M5 6V4h14v2M12 4v16M9 20h6" />) },
  null,
  {
    id: "artboard",
    label: "Mesa de trabajo (Shift+O)",
    letter: "⇧O",
    icon: svg(
      <>
        <rect x="6" y="6" width="12" height="12" />
        <path d="M6 2v4M18 2v4M2 6h4M2 18h4M18 6h4M18 18h4M6 18v4M18 18v4" />
      </>,
    ),
  },
  {
    id: "hand",
    label: "Mano (H o espacio)",
    letter: "H",
    icon: svg(
      <path d="M8 12V6a1.5 1.5 0 013 0v5M11 11V4.5a1.5 1.5 0 013 0V11M14 11V6a1.5 1.5 0 013 0v7a7 7 0 01-7 7 6 6 0 01-5-3l-2.5-4a1.5 1.5 0 012.5-1.6L8 15" />,
    ),
  },
  {
    id: "zoom",
    label: "Zoom (Z)",
    letter: "Z",
    icon: svg(
      <>
        <circle cx="10.5" cy="10.5" r="6" />
        <path d="M15 15l5 5" />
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
