import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { cmykToRgb, defaultStyle, findNode, gradientToCss, toCssColor, type Color, type Gradient, type VectorDocument } from "@vector/core";
import type { ToolId } from "../tools/types";
import type { ActivePaint, DrawMode, PaintTarget } from "../view/view-state";
import { common } from "./ColorField";

type Tool = { id: ToolId; label: string; letter: string; icon: ReactNode; later?: boolean };
type ToolGroup = { groupId: string; tools: Tool[] };
type ToolEntry = Tool | ToolGroup | null;

const isGroup = (entry: ToolEntry): entry is ToolGroup => entry !== null && "tools" in entry;
const HOLD_MS = 260;

export type SwatchValue = { kind: "color"; css: string; gradient?: boolean } | { kind: "none" } | { kind: "mixed" };

const cssOf = (c: Color): string => toCssColor(c.space === "cmyk" ? cmykToRgb(c) : c);

/** Common fill & stroke swatches for the selection, or active/default style when none is selected. */
export function selectionSwatches(
  doc: VectorDocument | null,
  ids: readonly string[],
  activePaint?: ActivePaint | null,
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
    const def = activePaint ?? defaultStyle("shape", doc?.colorMode ?? "rgb");
    const fill: SwatchValue = def.fillGradient
      ? { kind: "color", css: gradientToCss(def.fillGradient), gradient: true }
      : def.fill
        ? { kind: "color", css: cssOf(def.fill) }
        : { kind: "none" };
    return {
      fill,
      stroke: def.stroke ? { kind: "color", css: cssOf(def.stroke.color) } : { kind: "none" },
    };
  }
  const commonFill = common(
    styled.map((n) => (n.style.fillGradient ? gradientToCss(n.style.fillGradient) : n.style.fill ? cssOf(n.style.fill) : null)),
  );
  const allGrad = styled.every((n) => Boolean(n.style.fillGradient));
  const commonStroke = common(styled.map((n) => (n.style.stroke ? cssOf(n.style.stroke.color) : null)));
  const toSwatch = (v: string | null | undefined, gradient = false): SwatchValue =>
    v === undefined ? { kind: "mixed" } : v === null ? { kind: "none" } : { kind: "color", css: v, ...(gradient ? { gradient: true } : {}) };
  return { fill: toSwatch(commonFill, allGrad), stroke: toSwatch(commonStroke) };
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

/** In design order; `null` is a separator; `{ groupId, tools }` renders an Illustrator-style stacked tool flyout. */
const TOOLS: ToolEntry[] = [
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
  {
    id: "lasso",
    label: "Lazo (Q)",
    letter: "Q",
    icon: svg(
      <>
        <path d="M7.5 14.2C4.6 12.8 3.5 9.8 5 7.2c1.6-2.7 6-3.7 9.9-2.2 3.8 1.5 5.4 5 3.7 7.8-1.5 2.5-5.6 3.5-9.4 2.1" />
        <circle cx="8.5" cy="14.7" r="1.7" />
        <path d="M7.5 16.2c-.8 1.3-.6 3.1.8 4.1 1.1.8 2.6.5 3.4-.5" />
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
    id: "brush",
    label: "Pincel (B)",
    letter: "B",
    icon: svg(
      <>
        <path d="M18.4 3.6a2.1 2.1 0 0 1 2 2c0 .6-.2 1.1-.6 1.5l-8.4 8.4-2.9-2.9 8.4-8.4c.4-.4.9-.6 1.5-.6z" />
        <path d="M8.5 12.6c-1.8.2-3 1.4-3.3 3.2-.2 1.3-.9 2.3-2.2 2.7 1.3 1.4 3.8 1.9 5.9 1.1 1.7-.6 2.7-2.1 2.5-4.1" />
      </>,
    ),
  },
  {
    id: "eraser",
    label: "Goma (Shift+E)",
    letter: "⇧E",
    icon: svg(
      <>
        <path d="M14.3 4.3a2 2 0 0 1 2.8 0l3.6 3.6a2 2 0 0 1 0 2.8l-8.1 8.1a2 2 0 0 1-1.4.6H7.4a2 2 0 0 1-1.4-.6l-2.7-2.7a2 2 0 0 1 0-2.8z" />
        <path d="M9.6 9l6.4 6.4" />
        <path d="M12.5 19.4h7.5" />
      </>,
    ),
  },
  {
    id: "shapeBuilder",
    label: "Creador de formas (Shift+M)",
    letter: "⇧M",
    icon: svg(
      <>
        <circle cx="9.5" cy="10.5" r="5.5" />
        <circle cx="15" cy="14" r="5" />
        <path d="M11.8 11.2l4.8 4.8" strokeDasharray="1.8 1.8" />
      </>,
    ),
  },
  {
    id: "freeTransform",
    label: "Transformación libre (E)",
    letter: "E",
    icon: svg(
      <>
        <path d="M6.5 6.5l11-2.5-1.5 15-11.5-3z" />
        <rect x="4.8" y="4.8" width="3.2" height="3.2" fill="currentColor" stroke="none" />
        <rect x="16" y="2.4" width="3.2" height="3.2" fill="currentColor" stroke="none" />
        <rect x="14.4" y="17.4" width="3.2" height="3.2" fill="currentColor" stroke="none" />
        <rect x="3" y="14.4" width="3.2" height="3.2" fill="currentColor" stroke="none" />
      </>,
    ),
  },
  {
    id: "blend",
    label: "Fusión (W)",
    letter: "W",
    icon: svg(
      <>
        <rect x="3.5" y="4.5" width="7" height="7" rx="0.8" />
        <rect x="8.5" y="8.5" width="7" height="7" rx="2.2" opacity="0.7" />
        <circle cx="17" cy="16.5" r="3.8" />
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
    groupId: "measure-group",
    tools: [
      {
        id: "measure",
        label: "Medidas (K)",
        letter: "K",
        icon: svg(
          <>
            <path d="M16.2 3.3l4.5 4.5L7.8 20.7l-4.5-4.5z" />
            <path d="M13.5 6l2 2M10.5 9l1.4 1.4M7.5 12l2 2" />
          </>,
        ),
      },
      {
        id: "dimension",
        label: "Cota (Shift+K)",
        letter: "⇧K",
        icon: svg(
          <>
            <path d="M4.5 5v14M19.5 5v14" />
            <path d="M5 12h14" />
            <path d="M8 9.5L4.8 12 8 14.5M16 9.5L19.2 12 16 14.5" />
          </>,
        ),
      },
    ],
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

type Props = {
  active: ToolId;
  onSelect?(id: ToolId): void;
  fill?: SwatchValue;
  stroke?: SwatchValue;
  paintTarget?: PaintTarget;
  onSelectPaintTarget?(target: PaintTarget, alreadyActive: boolean): void;
  onSwapPaint?(): void;
  onResetPaint?(): void;
  onPaintKind?(kind: "solid" | "gradient" | "none"): void;
  drawMode?: DrawMode;
  canDrawInside?: boolean;
  onDrawMode?(mode: DrawMode): void;
  /** When true, tools render in 2 columns with roomy Paint Kind & Draw Mode rows; when false, 1 column with Fill/Stroke only. */
  expanded?: boolean;
  onToggleExpanded?(): void;
};

/** The tools column with Illustrator-style 1/2-column toggle, Fill/Stroke, Paint Type & Drawing Mode controls. */
export function Toolbar({
  active,
  onSelect,
  fill,
  stroke,
  paintTarget = "fill",
  onSelectPaintTarget,
  onSwapPaint,
  onResetPaint,
  onPaintKind,
  drawMode = "normal",
  canDrawInside = false,
  onDrawMode,
  expanded = true,
  onToggleExpanded,
}: Props) {
  /** Remembers the most recently selected tool for each stacked tool group. */
  const [groupChoice, setGroupChoice] = useState<Record<string, ToolId>>({});
  const [flyout, setFlyout] = useState<{ group: ToolGroup; left: number; top: number } | null>(null);
  const holdTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const openedByHoldRef = useRef(false);
  const flyoutRef = useRef<HTMLDivElement>(null);

  const clearHold = () => {
    if (holdTimerRef.current !== null) {
      clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
  };

  useEffect(() => clearHold, []);

  // Keep each tool group's visible face synced when a subtool is chosen via keyboard shortcut.
  useEffect(() => {
    for (const entry of TOOLS) {
      if (!isGroup(entry)) continue;
      if (entry.tools.some((t) => t.id === active)) {
        setGroupChoice((prev) => (prev[entry.groupId] === active ? prev : { ...prev, [entry.groupId]: active }));
      }
    }
  }, [active]);

  // Dismiss the subtool flyout on outside click or Escape.
  useEffect(() => {
    if (!flyout) return;
    const onPointerDown = (e: PointerEvent) => {
      if (flyoutRef.current?.contains(e.target as Node)) return;
      setFlyout(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setFlyout(null);
      }
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [flyout]);

  const openGroupFlyout = (group: ToolGroup, el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    setFlyout({ group, left: Math.round(r.right + 6), top: Math.round(r.top) });
  };

  const pickFromGroup = (group: ToolGroup, toolId: ToolId) => {
    setGroupChoice((prev) => ({ ...prev, [group.groupId]: toolId }));
    onSelect?.(toolId);
    setFlyout(null);
  };

  const activeSwatch = paintTarget === "fill" ? fill : stroke;
  const activeKind: "solid" | "gradient" | "none" | null =
    activeSwatch?.kind === "none"
      ? "none"
      : activeSwatch?.kind === "color"
        ? activeSwatch.gradient
          ? "gradient"
          : "solid"
        : null;

  return (
    <nav
      aria-label="Herramientas"
      className={expanded ? "toolbar is-wide" : "toolbar is-compact"}
      data-columns={expanded ? "2" : "1"}
    >
      <div className="toolbar-head">
        <button
          type="button"
          className="toolbar-col-toggle"
          aria-label={expanded ? "Colapsar herramientas a 1 columna" : "Expandir herramientas a 2 columnas"}
          aria-expanded={expanded}
          title={expanded ? "Cambiar a 1 columna" : "Cambiar a 2 columnas"}
          onClick={() => onToggleExpanded?.()}
        >
          {expanded ? "«" : "»"}
        </button>
      </div>
      <div className="toolbar-tools">
        {TOOLS.map((entry, i) => {
          if (entry === null) return <div className="tool-sep" key={`sep${i}`} />;
          if (!isGroup(entry)) {
            const t = entry;
            return (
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
            );
          }
          const currentId = entry.tools.some((t) => t.id === active)
            ? active
            : (groupChoice[entry.groupId] ?? entry.tools[0]!.id);
          const shown = entry.tools.find((t) => t.id === currentId) ?? entry.tools[0]!;
          const isPressed = entry.tools.some((t) => t.id === active);
          const isOpen = flyout?.group.groupId === entry.groupId;
          return (
            <button
              type="button"
              key={entry.groupId}
              className={`tb has-subtools${isOpen ? " is-open" : ""}`}
              aria-label={shown.label}
              aria-haspopup="menu"
              aria-expanded={isOpen}
              aria-pressed={isPressed}
              title={`${shown.label} · Mantené clic o clic derecho para ver herramientas relacionadas`}
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                clearHold();
                openedByHoldRef.current = false;
                const el = e.currentTarget;
                holdTimerRef.current = setTimeout(() => {
                  holdTimerRef.current = null;
                  openedByHoldRef.current = true;
                  openGroupFlyout(entry, el);
                }, HOLD_MS);
              }}
              onPointerUp={() => clearHold()}
              onPointerLeave={() => clearHold()}
              onPointerCancel={() => clearHold()}
              onContextMenu={(e) => {
                e.preventDefault();
                clearHold();
                openGroupFlyout(entry, e.currentTarget);
              }}
              onClick={() => {
                if (openedByHoldRef.current) {
                  openedByHoldRef.current = false;
                  return;
                }
                setFlyout(null);
                onSelect?.(shown.id);
              }}
            >
              {shown.icon}
              <small>{shown.letter}</small>
              <span className="tb-corner" aria-hidden="true" />
            </button>
          );
        })}
      </div>

      {flyout &&
        createPortal(
          <div
            ref={flyoutRef}
            className="tool-flyout"
            role="menu"
            aria-label="Herramientas relacionadas"
            style={{ left: flyout.left, top: flyout.top }}
          >
            {flyout.group.tools.map((t) => {
              const selected = t.id === active;
              return (
                <button
                  type="button"
                  key={t.id}
                  role="menuitemradio"
                  aria-checked={selected}
                  className={`tool-flyout-item${selected ? " is-active" : ""}`}
                  onClick={() => pickFromGroup(flyout.group, t.id)}
                  onPointerUp={() => {
                    if (openedByHoldRef.current) {
                      openedByHoldRef.current = false;
                      pickFromGroup(flyout.group, t.id);
                    }
                  }}
                >
                  <span className="tool-flyout-icon">{t.icon}</span>
                  <span className="tool-flyout-label">{t.label.replace(/\s*\([^)]*\)$/, "")}</span>
                  <kbd className="tool-flyout-key">{t.letter}</kbd>
                </button>
              );
            })}
          </div>,
          document.body,
        )}

      <div className="toolbar-paint" role="group" aria-label="Relleno, trazo y modo de dibujo">
        <div className="swatches" role="group" aria-label="Relleno y trazo">
          <button
            type="button"
            className={swatchClass("swatch-btn stroke", stroke) + (paintTarget === "stroke" ? " is-front" : "")}
            aria-label="Trazo (X)"
            aria-pressed={paintTarget === "stroke"}
            title="Trazo activo (X para alternar · clic de nuevo abre Color)"
            style={stroke?.kind === "color" ? { borderColor: stroke.css } : undefined}
            onClick={() => onSelectPaintTarget?.("stroke", paintTarget === "stroke")}
          />
          <button
            type="button"
            className={swatchClass("swatch-btn fill", fill) + (paintTarget === "fill" ? " is-front" : "")}
            aria-label="Relleno (X)"
            aria-pressed={paintTarget === "fill"}
            title="Relleno activo (X para alternar · clic de nuevo abre Color)"
            style={fill?.kind === "color" ? { background: fill.css } : undefined}
            onClick={() => onSelectPaintTarget?.("fill", paintTarget === "fill")}
          />
          <button
            type="button"
            className="swatch-mini swap"
            aria-label="Intercambiar relleno y trazo"
            title="Intercambiar relleno y trazo (Shift+X)"
            onClick={() => onSwapPaint?.()}
          >
            <svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M2.5 3.5h5a2 2 0 0 1 2 2v4" />
              <path d="M4.3 1.7 2.5 3.5l1.8 1.8" />
              <path d="M7.7 7.7 9.5 9.5l1.8-1.8" />
            </svg>
          </button>
          <button
            type="button"
            className="swatch-mini reset"
            aria-label="Relleno y trazo por defecto"
            title="Relleno blanco y trazo negro (D)"
            onClick={() => onResetPaint?.()}
          >
            <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
              <rect x="4.5" y="4.5" width="6.5" height="6.5" fill="none" stroke="#e8eaf0" strokeWidth="1.4" />
              <rect x="5.5" y="5.5" width="4.5" height="4.5" fill="none" stroke="#111" strokeWidth="1.2" />
              <rect x="1" y="1" width="6" height="6" fill="#fff" stroke="#111" strokeWidth="1" />
            </svg>
          </button>
        </div>

        {expanded && (
          <>
            <div className="paint-kind-row" role="group" aria-label="Tipo de pintura">
              <button
                type="button"
                className={`paint-mini${activeKind === "solid" ? " active" : ""}`}
                aria-label="Color sólido"
                aria-pressed={activeKind === "solid"}
                title="Color sólido (,)"
                onClick={() => onPaintKind?.("solid")}
              >
                <span className="pk-swatch pk-solid" />
              </button>
              <button
                type="button"
                className={`paint-mini${activeKind === "gradient" ? " active" : ""}`}
                aria-label="Degradado"
                aria-pressed={activeKind === "gradient"}
                title="Degradado (.)"
                onClick={() => onPaintKind?.("gradient")}
              >
                <span className="pk-swatch pk-grad" />
              </button>
              <button
                type="button"
                className={`paint-mini${activeKind === "none" ? " active" : ""}`}
                aria-label="Sin relleno ni trazo"
                aria-pressed={activeKind === "none"}
                title="Ninguno (/)"
                onClick={() => onPaintKind?.("none")}
              >
                <span className="pk-swatch pk-none" />
              </button>
            </div>

            <div className="draw-mode-row" role="group" aria-label="Modo de dibujo">
              <button
                type="button"
                className={`paint-mini${drawMode === "normal" ? " active" : ""}`}
                aria-label="Dibujar normal"
                aria-pressed={drawMode === "normal"}
                title="Dibujar normal (adelante · Shift+D)"
                onClick={() => onDrawMode?.("normal")}
              >
                <svg width="13" height="13" viewBox="0 0 12 12" aria-hidden="true">
                  <circle cx="4.6" cy="4.6" r="3" fill="none" stroke="currentColor" strokeWidth="1.2" />
                  <rect x="5" y="5" width="5.5" height="5.5" rx="0.6" fill="currentColor" />
                </svg>
              </button>
              <button
                type="button"
                className={`paint-mini${drawMode === "behind" ? " active" : ""}`}
                aria-label="Dibujar detrás"
                aria-pressed={drawMode === "behind"}
                title="Dibujar detrás (atrás · Shift+D)"
                onClick={() => onDrawMode?.("behind")}
              >
                <svg width="13" height="13" viewBox="0 0 12 12" aria-hidden="true">
                  <rect x="5" y="5" width="5.5" height="5.5" rx="0.6" fill="currentColor" opacity="0.7" />
                  <circle cx="4.6" cy="4.6" r="3" fill="var(--bar-bg)" stroke="currentColor" strokeWidth="1.2" />
                </svg>
              </button>
              <button
                type="button"
                className={`paint-mini${drawMode === "inside" ? " active" : ""}`}
                aria-label="Dibujar dentro"
                aria-pressed={drawMode === "inside"}
                disabled={!canDrawInside && drawMode !== "inside"}
                title={
                  canDrawInside || drawMode === "inside"
                    ? "Dibujar dentro de la figura seleccionada (Shift+D)"
                    : "Seleccioná una figura para dibujar dentro"
                }
                onClick={() => onDrawMode?.("inside")}
              >
                <svg width="13" height="13" viewBox="0 0 12 12" aria-hidden="true">
                  <circle cx="6" cy="6" r="4.2" fill="none" stroke="currentColor" strokeWidth="1.2" />
                  <path d="M6 6h4.2A4.2 4.2 0 0 1 6 10.2Z" fill="currentColor" />
                </svg>
              </button>
            </div>
          </>
        )}
      </div>
    </nav>
  );
}
