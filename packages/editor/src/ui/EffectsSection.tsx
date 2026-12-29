import {
  cleanEffects,
  convertEffectsColorMode,
  isOutlineActive,
  type EffectKind,
  type EffectPreset,
  type NodeEffects,
  type SceneNode,
} from "@vector/core";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { FileFlows } from "../actions/file";
import { useDocSnapshot, useDocStore } from "../doc/store-context";
import type { Selection } from "../edit/selection";
import { EffectPresetsBar } from "./EffectPresetsBar";

type Props = {
  nodes: SceneNode[];
  selection?: Selection;
  flows?: FileFlows;
  apply(label: string, patchFor: (node: SceneNode) => Record<string, unknown> | null): Promise<void>;
};

const EFFECT_META: { kind: EffectKind; label: string; summary: (fx: NodeEffects) => string }[] = [
  {
    kind: "outline",
    label: "Borde / Contorno",
    summary: (fx) => {
      const o = fx.outline;
      if (!o) return "";
      const dist = o.distance > 0 ? ` · dist. ${o.distance.toFixed(1)}` : "";
      return `${o.width.toFixed(1)} mm${dist}`;
    },
  },
  {
    kind: "blur",
    label: "Desenfoque",
    summary: (fx) => (fx.blur ? `${fx.blur.radius.toFixed(1)} mm` : ""),
  },
  {
    kind: "dropShadow",
    label: "Sombra paralela",
    summary: (fx) => (fx.dropShadow ? `${fx.dropShadow.offsetX.toFixed(1)}, ${fx.dropShadow.offsetY.toFixed(1)} mm` : ""),
  },
  {
    kind: "outerGlow",
    label: "Resplandor exterior",
    summary: (fx) => (fx.outerGlow ? `${fx.outerGlow.blur.toFixed(1)} mm` : ""),
  },
  {
    kind: "colorAdjust",
    label: "Ajustes de color",
    summary: (fx) => {
      const c = fx.colorAdjust;
      if (!c) return "";
      if (c.grayscale > 0) return `grises ${Math.round(c.grayscale)}%`;
      return `B ${Math.round(c.brightness)} · C ${Math.round(c.contrast)}`;
    },
  },
];

/**
 * Properties panel section showing active live effects on the selection, with 1-click toggle,
 * edit (opens EffectsDialog on that tab), remove, and quick "+ Efecto" picker.
 */
export function EffectsSection({ nodes, selection, flows, apply }: Props) {
  const store = useDocStore();
  const { document: doc } = useDocSnapshot();
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{ top: number; left: number } | null>(null);
  const addBtnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [expanding, setExpanding] = useState(false);

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (addBtnRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setMenuOpen(false);
      }
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  const toggleMenu = () => {
    if (menuOpen) {
      setMenuOpen(false);
      return;
    }
    const r = addBtnRef.current?.getBoundingClientRect();
    if (r) {
      const menuW = 200;
      const left = Math.max(8, Math.min(window.innerWidth - menuW - 8, r.right - menuW));
      const top = Math.min(window.innerHeight - 190, r.bottom + 4);
      setMenuPos({ top: Math.max(8, top), left });
    } else {
      setMenuPos({ top: 80, left: 80 });
    }
    setMenuOpen(true);
  };
  const targets = nodes.filter((n) => n.type !== "reference");
  if (targets.length === 0) return null;

  const first = targets[0]!;
  const mode = doc?.colorMode ?? "rgb";
  const present = EFFECT_META.filter((m) => targets.some((n) => n.effects?.[m.kind] !== undefined));
  const canExpand = targets.length === 1 && isOutlineActive(first.effects?.outline);
  const currentEffects = cleanEffects(first.effects);

  const applyPreset = (preset: EffectPreset) => {
    const converted = cleanEffects(convertEffectsColorMode(preset.effects, mode));
    if (!converted) return;
    void apply(`Aplicar estilo: ${preset.name}`, () => ({ effects: converted }));
  };

  const expandOutline = async () => {
    if (!canExpand || expanding) return;
    setExpanding(true);
    try {
      const res = await store.op<{ pathId: string }>({ op: "expandOutline", nodeId: first.id });
      if (res.pathId) selection?.set([res.pathId]);
    } catch (e: unknown) {
      store.reportError(e);
    } finally {
      setExpanding(false);
    }
  };

  const toggle = (kind: EffectKind, enabled: boolean) => {
    void apply("Alternar efecto", (node) => {
      const cur = node.effects?.[kind];
      if (!cur) return null;
      const next: NodeEffects = { ...node.effects, [kind]: { ...cur, enabled } };
      return { effects: next };
    });
  };

  const remove = (kind: EffectKind) => {
    void apply("Quitar efecto", (node) => {
      if (!node.effects || node.effects[kind] === undefined) return null;
      const next: NodeEffects = { ...node.effects };
      delete next[kind];
      return { effects: cleanEffects(next) };
    });
  };

  return (
    <div className="prop-group" role="group" aria-label="Efectos">
      <div className="fx-sec-head">
        <div className="prop-title">Efectos</div>
        {flows && (
          <div className="fx-add-wrap">
            <button
              ref={addBtnRef}
              type="button"
              className="btn fx-add-btn"
              aria-label="Agregar efecto"
              aria-expanded={menuOpen}
              onClick={toggleMenu}
            >
              + Efecto
            </button>
            {menuOpen &&
              menuPos !== null &&
              createPortal(
                <div
                  ref={menuRef}
                  className="menu fx-add-menu"
                  role="menu"
                  aria-label="Agregar efecto"
                  style={{ top: menuPos.top, left: menuPos.left }}
                >
                  {EFFECT_META.map((m) => (
                    <button
                      key={m.kind}
                      type="button"
                      role="menuitem"
                      className="mi"
                      onClick={() => {
                        setMenuOpen(false);
                        flows.show({ kind: "effects", tab: m.kind });
                      }}
                    >
                      <span />
                      <span>{m.label}…</span>
                      <kbd />
                    </button>
                  ))}
                </div>,
                document.body,
              )}
          </div>
        )}
      </div>

      {present.length === 0 ? (
        <div className="fx-empty-note">Sin efectos aplicados</div>
      ) : (
        <div className="fx-list">
          {present.map((m) => {
            const enabled = targets.some((n) => n.effects?.[m.kind]?.enabled === true);
            const summary = first.effects?.[m.kind] ? m.summary(first.effects) : "";
            return (
              <div key={m.kind} className={`fx-row${enabled ? "" : " is-off"}`}>
                <input
                  type="checkbox"
                  aria-label={`Activar ${m.label}`}
                  checked={enabled}
                  onChange={(e) => toggle(m.kind, e.currentTarget.checked)}
                />
                <button
                  type="button"
                  className="fx-row-main"
                  title={`Editar ${m.label}`}
                  onClick={() => flows?.show({ kind: "effects", tab: m.kind })}
                >
                  <span className="fx-row-name">{m.label}</span>
                  {summary && <span className="fx-row-val">{summary}</span>}
                </button>
                <button
                  type="button"
                  className="fx-row-del"
                  aria-label={`Quitar ${m.label}`}
                  title={`Quitar ${m.label}`}
                  onClick={() => remove(m.kind)}
                >
                  ×
                </button>
              </div>
            );
          })}
          {canExpand && (
            <button
              type="button"
              className="btn prop-full-btn fx-expand-btn"
              disabled={expanding}
              onClick={() => void expandOutline()}
            >
              {expanding ? "Expandiendo…" : "Expandir contorno a trazado"}
            </button>
          )}
        </div>
      )}

      <EffectPresetsBar currentEffects={currentEffects} onApply={applyPreset} compact />
    </div>
  );
}
