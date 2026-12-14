import type { ReactNode } from "react";

export type ToolId = "select" | "nodes" | "rect" | "ellipse" | "line" | "pen" | "text" | "hand" | "zoom";

type Tool = { id: ToolId; label: string; letter: string; icon: ReactNode; plan3b?: boolean };

const svg = (children: ReactNode) => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
    {children}
  </svg>
);

/** In design order; `null` is a separator. */
const TOOLS: (Tool | null)[] = [
  { id: "select", label: "Seleccionar (V)", letter: "V", icon: svg(<path d="M5 3l14 8-6 2-3 6z" />) },
  { id: "nodes", label: "Nodos (A)", letter: "A", plan3b: true, icon: svg(<path d="M5 3l14 8-6 2-3 6z" fill="currentColor" />) },
  null,
  { id: "rect", label: "Rectángulo (M)", letter: "M", icon: svg(<rect x="4" y="6" width="16" height="12" rx="1" />) },
  { id: "ellipse", label: "Elipse (L)", letter: "L", icon: svg(<ellipse cx="12" cy="12" rx="8" ry="6" />) },
  { id: "line", label: "Línea (\\)", letter: "\\", icon: svg(<path d="M5 19L19 5" />) },
  {
    id: "pen",
    label: "Pluma (P)",
    letter: "P",
    plan3b: true,
    icon: svg(
      <>
        <path d="M12 3l6 9-6 9-6-9z" />
        <circle cx="12" cy="12" r="1.5" />
      </>,
    ),
  },
  { id: "text", label: "Texto (T)", letter: "T", plan3b: true, icon: svg(<path d="M5 6V4h14v2M12 4v16M9 20h6" />) },
  null,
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

type Props = { active: ToolId; onSelect?(id: ToolId): void };

/** The tools column. 3b tools are shown disabled. */
export function Toolbar({ active, onSelect }: Props) {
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
            title={t.plan3b ? `${t.label} · 3b` : t.label}
            aria-pressed={t.id === active}
            disabled={t.plan3b === true}
            onClick={() => onSelect?.(t.id)}
          >
            {t.icon}
            <small>{t.letter}</small>
          </button>
        ),
      )}
      <div className="swatches" aria-label="Relleno y trazo" role="img">
        <span className="fill" />
        <span className="stroke" />
      </div>
    </nav>
  );
}
