import {
  cleanEffects,
  convertColor,
  convertEffectsColorMode,
  defaultBlurEffect,
  defaultColorAdjustEffect,
  defaultDropShadowEffect,
  defaultOuterGlowEffect,
  defaultOutlineEffect,
  findNode,
  isEditable,
  isOutlineActive,
  rgb,
  type BlurEffect,
  type Color,
  type ColorAdjustEffect,
  type ColorMode,
  type Command,
  type DropShadowEffect,
  type EffectKind,
  type EffectPreset,
  type NodeEffects,
  type OuterGlowEffect,
  type OutlineEffect,
  type VectorDocument,
} from "@vector/core";
import { useEffect, useMemo, useState } from "react";
import type { FileFlows } from "../../actions/file";
import { useDocSnapshot, useDocStore } from "../../doc/store-context";
import { execGuardedEdit } from "../../edit/run-edit";
import type { Selection } from "../../edit/selection";
import { ColorField, type ColorUpdate } from "../ColorField";
import { EffectPresetsBar } from "../EffectPresetsBar";
import { Dialog } from "./Dialog";

type Props = {
  flows: FileFlows;
  selection: Selection;
  initialTab: EffectKind;
};

type Draft = {
  outline: OutlineEffect;
  blur: BlurEffect;
  dropShadow: DropShadowEffect;
  outerGlow: OuterGlowEffect;
  colorAdjust: ColorAdjustEffect;
  /** Tracks which effect slots were already present or touched so untouched disabled defaults aren't saved. */
  present: Record<EffectKind, boolean>;
};

const TABS: { id: EffectKind; label: string; title: string }[] = [
  { id: "outline", label: "Borde", title: "Borde / Contorno" },
  { id: "blur", label: "Desenfoque", title: "Desenfoque gaussiano" },
  { id: "dropShadow", label: "Sombra", title: "Sombra paralela" },
  { id: "outerGlow", label: "Resplandor", title: "Resplandor exterior" },
  { id: "colorAdjust", label: "Color", title: "Ajustes de color" },
];

function buildInitialDraft(doc: VectorDocument | null, ids: readonly string[], initialTab: EffectKind): Draft {
  const mode: ColorMode = doc?.colorMode ?? "rgb";
  const firstNode = doc ? ids.map((id) => findNode(doc, id)?.node).find((n) => n && n.type !== "reference") : undefined;
  const fx = firstNode?.effects;

  const present: Record<EffectKind, boolean> = {
    outline: fx?.outline !== undefined,
    blur: fx?.blur !== undefined,
    dropShadow: fx?.dropShadow !== undefined,
    outerGlow: fx?.outerGlow !== undefined,
    colorAdjust: fx?.colorAdjust !== undefined,
  };

  const outline: OutlineEffect = fx?.outline
    ? { ...fx.outline }
    : { ...defaultOutlineEffect(mode), enabled: initialTab === "outline" };
  const blur: BlurEffect = fx?.blur ? { ...fx.blur } : { ...defaultBlurEffect(), enabled: initialTab === "blur" };
  const dropShadow: DropShadowEffect = fx?.dropShadow
    ? { ...fx.dropShadow }
    : { ...defaultDropShadowEffect(mode), enabled: initialTab === "dropShadow" };
  const outerGlow: OuterGlowEffect = fx?.outerGlow
    ? { ...fx.outerGlow }
    : { ...defaultOuterGlowEffect(mode), enabled: initialTab === "outerGlow" };
  const colorAdjust: ColorAdjustEffect = fx?.colorAdjust
    ? { ...fx.colorAdjust }
    : { ...defaultColorAdjustEffect(), enabled: initialTab === "colorAdjust" };

  // Opening a specific effect from the menu enables it immediately for instant live preview.
  if (!present[initialTab]) {
    present[initialTab] = true;
  } else if (initialTab === "outline" && !outline.enabled) {
    outline.enabled = true;
  } else if (initialTab === "blur" && !blur.enabled) {
    blur.enabled = true;
  } else if (initialTab === "dropShadow" && !dropShadow.enabled) {
    dropShadow.enabled = true;
  } else if (initialTab === "outerGlow" && !outerGlow.enabled) {
    outerGlow.enabled = true;
  } else if (initialTab === "colorAdjust" && !colorAdjust.enabled) {
    colorAdjust.enabled = true;
  }

  return { outline, blur, dropShadow, outerGlow, colorAdjust, present };
}

function draftToEffects(d: Draft): NodeEffects | null {
  const raw: NodeEffects = {};
  if (d.present.outline) raw.outline = d.outline;
  if (d.present.blur) raw.blur = d.blur;
  if (d.present.dropShadow) raw.dropShadow = d.dropShadow;
  if (d.present.outerGlow) raw.outerGlow = d.outerGlow;
  if (d.present.colorAdjust) raw.colorAdjust = d.colorAdjust;
  return cleanEffects(raw);
}

function buildEffectCommands(doc: VectorDocument, ids: readonly string[], draft: Draft): Command[] {
  const next = draftToEffects(draft);
  const out: Command[] = [];
  for (const id of ids) {
    if (!isEditable(doc, id)) continue;
    const node = findNode(doc, id)?.node;
    if (!node || node.type === "reference") continue;
    out.push({ type: "updateNode", id, patch: { effects: next } });
  }
  return out;
}

type RangeFieldProps = {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  disabled?: boolean;
  onChange(v: number): void;
};

function RangeField({ label, value, min, max, step = 0.1, unit = " mm", disabled, onChange }: RangeFieldProps) {
  const decimals = step < 1 ? 1 : 0;
  return (
    <label className="fx-slider">
      <div className="fx-slider-head">
        <span>{label}</span>
        <span className="fx-slider-input-wrap">
          <input
            type="number"
            className="fx-num-in"
            aria-label={label}
            min={min}
            max={max}
            step={step}
            disabled={disabled}
            value={Number(value.toFixed(decimals))}
            onChange={(e) => {
              const n = Number(e.currentTarget.value);
              if (Number.isFinite(n)) onChange(Math.max(min, Math.min(max, n)));
            }}
          />
          {unit && <span className="fx-unit">{unit.trim()}</span>}
        </span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        value={Math.max(min, Math.min(max, value))}
        onChange={(e) => onChange(Number(e.currentTarget.value))}
      />
    </label>
  );
}

function withAlpha(c: Color, alpha: number): Color {
  const a = Math.max(0, Math.min(1, Math.round(alpha * 100) / 100));
  return { ...c, a };
}

/**
 * Efectos › …: non-destructive live effects dialog positioned to keep the canvas visible while
 * dragging sliders. Uses `store.setPreview` for instant feedback and commits as one undo step.
 */
export function EffectsDialog({ flows, selection, initialTab }: Props) {
  const store = useDocStore();
  const { document: doc } = useDocSnapshot();
  const [targetIds] = useState<string[]>(() => [...selection.ids]);
  const [tab, setTab] = useState<EffectKind>(initialTab);
  const [draft, setDraft] = useState<Draft>(() => buildInitialDraft(doc, targetIds, initialTab));
  const [applying, setApplying] = useState(false);
  const [expanding, setExpanding] = useState(false);
  const [expandError, setExpandError] = useState<string | null>(null);

  const mode: ColorMode = doc?.colorMode ?? "rgb";
  const hasTargets = useMemo(() => {
    if (!doc) return false;
    return targetIds.some((id) => {
      if (!isEditable(doc, id)) return false;
      const n = findNode(doc, id)?.node;
      return n !== undefined && n.type !== "reference";
    });
  }, [doc, targetIds]);

  // Live canvas preview whenever draft changes.
  useEffect(() => {
    const cur = store.getSnapshot().document;
    if (!cur || !hasTargets) {
      store.setPreview(null);
      return;
    }
    const cmds = buildEffectCommands(cur, targetIds, draft);
    store.setPreview(cmds.length > 0 ? cmds : null);
  }, [store, targetIds, draft, hasTargets]);

  // Clear preview on unmount.
  useEffect(() => () => store.setPreview(null), [store]);

  const setOutline = (patch: Partial<OutlineEffect>) =>
    setDraft((d) => ({ ...d, outline: { ...d.outline, ...patch }, present: { ...d.present, outline: true } }));
  const setBlur = (patch: Partial<BlurEffect>) =>
    setDraft((d) => ({ ...d, blur: { ...d.blur, ...patch }, present: { ...d.present, blur: true } }));
  const setShadow = (patch: Partial<DropShadowEffect>) =>
    setDraft((d) => ({ ...d, dropShadow: { ...d.dropShadow, ...patch }, present: { ...d.present, dropShadow: true } }));
  const setGlow = (patch: Partial<OuterGlowEffect>) =>
    setDraft((d) => ({ ...d, outerGlow: { ...d.outerGlow, ...patch }, present: { ...d.present, outerGlow: true } }));
  const setColorAdj = (patch: Partial<ColorAdjustEffect>) =>
    setDraft((d) => ({
      ...d,
      colorAdjust: { ...d.colorAdjust, ...patch },
      present: { ...d.present, colorAdjust: true },
    }));

  const applyColorUpdate = (current: Color | null, update: ColorUpdate): Color | null => {
    const next = update(current);
    return next ? convertColor(next, mode) : null;
  };

  const apply = async () => {
    if (applying || !hasTargets) return;
    setApplying(true);
    const label = `Efecto: ${TABS.find((t) => t.id === tab)?.title ?? "Efectos"}`;
    try {
      store.setPreview(null);
      await execGuardedEdit(store, (d) => buildEffectCommands(d, targetIds, draft), label);
      flows.dismiss();
    } finally {
      setApplying(false);
    }
  };

  const cancel = () => {
    store.setPreview(null);
    flows.dismiss();
  };

  const canExpandOutline =
    targetIds.length === 1 && hasTargets && isOutlineActive(draft.outline) && !applying && !expanding;

  const expandOutline = async () => {
    const nodeId = targetIds[0];
    if (!nodeId || !canExpandOutline) return;
    setExpanding(true);
    setExpandError(null);
    try {
      store.setPreview(null);
      const res = await store.op<{ pathId: string }>({
        op: "expandOutline",
        nodeId,
        outline: draft.outline,
        label: "Expandir contorno a trazado",
      });
      if (res.pathId) selection.set([res.pathId]);
      flows.dismiss();
    } catch (e: unknown) {
      setExpanding(false);
      setExpandError(e instanceof Error ? e.message : String(e));
    }
  };

  const resetTab = () => {
    if (tab === "outline") setOutline(defaultOutlineEffect(mode));
    else if (tab === "blur") setBlur(defaultBlurEffect());
    else if (tab === "dropShadow") setShadow(defaultDropShadowEffect(mode));
    else if (tab === "outerGlow") setGlow(defaultOuterGlowEffect(mode));
    else setColorAdj(defaultColorAdjustEffect());
  };

  const applySavedPreset = (preset: EffectPreset) => {
    const fx = convertEffectsColorMode(preset.effects, mode);
    const present: Record<EffectKind, boolean> = {
      outline: fx.outline !== undefined,
      blur: fx.blur !== undefined,
      dropShadow: fx.dropShadow !== undefined,
      outerGlow: fx.outerGlow !== undefined,
      colorAdjust: fx.colorAdjust !== undefined,
    };
    setDraft({
      outline: fx.outline ? { ...fx.outline } : { ...defaultOutlineEffect(mode), enabled: false },
      blur: fx.blur ? { ...fx.blur } : { ...defaultBlurEffect(), enabled: false },
      dropShadow: fx.dropShadow ? { ...fx.dropShadow } : { ...defaultDropShadowEffect(mode), enabled: false },
      outerGlow: fx.outerGlow ? { ...fx.outerGlow } : { ...defaultOuterGlowEffect(mode), enabled: false },
      colorAdjust: fx.colorAdjust ? { ...fx.colorAdjust } : { ...defaultColorAdjustEffect(), enabled: false },
      present,
    });
    const firstActive = TABS.find((t) => fx[t.id]?.enabled)?.id ?? TABS.find((t) => present[t.id])?.id;
    if (firstActive) setTab(firstActive);
  };

  const currentEffects = useMemo(() => draftToEffects(draft), [draft]);
  const tabActive = (k: EffectKind) => draft.present[k] && draft[k].enabled;

  return (
    <Dialog
      title="Efectos"
      subtitle="Vista previa en vivo"
      className="fx-dlg"
      onCancel={cancel}
      onDefault={() => void apply()}
      canDefault={!applying && hasTargets}
      footer={
        <div className="trace-footer">
          <button type="button" className="btn" onClick={resetTab} disabled={applying}>
            Restablecer
          </button>
          <div className="trace-footer-right">
            <button type="button" className="btn" onClick={cancel} disabled={applying}>
              Cancelar
            </button>
            <button type="button" className="btn pri" onClick={() => void apply()} disabled={applying || !hasTargets}>
              Aplicar
            </button>
          </div>
        </div>
      }
    >
      {!hasTargets ? (
        <div className="trace-empty">Seleccioná un objeto para aplicar efectos.</div>
      ) : (
        <div className="fx-body">
          <EffectPresetsBar currentEffects={currentEffects} onApply={applySavedPreset} />
          <div className="fx-tabs" role="tablist" aria-label="Tipo de efecto">
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                className={`fx-tab${tab === t.id ? " is-active" : ""}`}
                aria-selected={tab === t.id}
                onClick={() => setTab(t.id)}
              >
                <span>{t.label}</span>
                {tabActive(t.id) && <span className="fx-tab-dot" aria-hidden="true" />}
              </button>
            ))}
          </div>

          {tab === "outline" && (
            <div className="fx-pane" role="tabpanel" aria-label="Borde / Contorno">
              <label className="fx-toggle">
                <input
                  type="checkbox"
                  checked={draft.outline.enabled}
                  onChange={(e) => setOutline({ enabled: e.currentTarget.checked })}
                />
                <span>Activar borde / contorno</span>
              </label>

              <div className="fx-presets" aria-label="Preajustes de borde">
                <button
                  type="button"
                  className="btn fx-preset-btn"
                  onClick={() =>
                    setOutline({
                      enabled: true,
                      width: 2.5,
                      color: convertColor(rgb(255, 255, 255), mode),
                      distance: 0,
                      fill: convertColor(rgb(255, 255, 255), mode),
                    })
                  }
                >
                  Sticker blanco
                </button>
                <button
                  type="button"
                  className="btn fx-preset-btn"
                  onClick={() =>
                    setOutline({
                      enabled: true,
                      width: 1.5,
                      color: convertColor(rgb(0, 0, 0), mode),
                      distance: 2,
                      fill: convertColor(rgb(255, 255, 255), mode),
                    })
                  }
                >
                  Doble contorno
                </button>
                <button
                  type="button"
                  className="btn fx-preset-btn"
                  onClick={() =>
                    setOutline({
                      enabled: true,
                      width: 1.5,
                      color: convertColor(rgb(76, 141, 255), mode),
                      distance: 2,
                      fill: null,
                    })
                  }
                >
                  Flotante
                </button>
                <button
                  type="button"
                  className="btn fx-preset-btn"
                  onClick={() =>
                    setOutline({
                      enabled: true,
                      width: 0.3,
                      color: convertColor(rgb(230, 0, 126), mode),
                      distance: 2,
                      fill: null,
                    })
                  }
                >
                  Línea de corte
                </button>
                <button
                  type="button"
                  className="btn fx-preset-btn"
                  onClick={() =>
                    setOutline({
                      enabled: true,
                      width: 1.5,
                      color: convertColor(rgb(255, 255, 255), mode),
                      distance: 1.5,
                      fill: convertColor(rgb(20, 20, 24), mode),
                    })
                  }
                >
                  Sticker oscuro
                </button>
                <button
                  type="button"
                  className="btn fx-preset-btn"
                  onClick={() =>
                    setOutline({
                      enabled: true,
                      width: 3,
                      color: convertColor(rgb(229, 57, 53), mode),
                      distance: 1,
                      fill: convertColor(rgb(255, 248, 225), mode),
                    })
                  }
                >
                  Sello grueso
                </button>
              </div>

              <RangeField
                label="Grosor del borde"
                value={draft.outline.width}
                min={0}
                max={25}
                step={0.1}
                disabled={!draft.outline.enabled}
                onChange={(width) => setOutline({ width })}
              />

              <div className="fx-color-group">
                <div className="fx-field-label">Color del borde</div>
                <ColorField
                  mode={mode}
                  colors={[draft.outline.color]}
                  what="borde"
                  noneLabel="Sin borde"
                  allowNone={false}
                  onChange={(upd) => {
                    const next = applyColorUpdate(draft.outline.color, upd);
                    if (next) setOutline({ color: next });
                  }}
                  onPreview={(upd) => {
                    if (!upd) return;
                    const next = applyColorUpdate(draft.outline.color, upd);
                    if (next) setOutline({ color: next });
                  }}
                />
              </div>

              <RangeField
                label="Distancia"
                value={draft.outline.distance}
                min={0}
                max={25}
                step={0.1}
                disabled={!draft.outline.enabled}
                onChange={(distance) => setOutline({ distance })}
              />

              <div className="fx-color-group">
                <div className="fx-field-label">Relleno interior</div>
                <ColorField
                  mode={mode}
                  colors={[draft.outline.fill]}
                  what="relleno del borde"
                  noneLabel="Sin relleno"
                  allowNone={true}
                  onChange={(upd) => setOutline({ fill: applyColorUpdate(draft.outline.fill, upd) })}
                  onPreview={(upd) => {
                    if (!upd) return;
                    setOutline({ fill: applyColorUpdate(draft.outline.fill, upd) });
                  }}
                />
              </div>

              <div className="hint">
                Distancia separa el borde de la silueta. Con Relleno se pinta el espacio interior; sin relleno queda transparente.
              </div>

              {targetIds.length === 1 && (
                <div className="fx-expand-row">
                  <button
                    type="button"
                    className="btn prop-full-btn"
                    disabled={!canExpandOutline}
                    title="Convierte este borde en un trazado Bézier editable detrás del objeto (útil para líneas de corte)"
                    onClick={() => void expandOutline()}
                  >
                    {expanding ? "Expandiendo a trazado…" : "Expandir contorno a trazado vectorial"}
                  </button>
                  {expandError && (
                    <div className="trace-error" role="alert">
                      {expandError}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {tab === "blur" && (
            <div className="fx-pane" role="tabpanel" aria-label="Desenfoque">
              <label className="fx-toggle">
                <input
                  type="checkbox"
                  checked={draft.blur.enabled}
                  onChange={(e) => setBlur({ enabled: e.currentTarget.checked })}
                />
                <span>Activar desenfoque gaussiano</span>
              </label>
              <RangeField
                label="Radio"
                value={draft.blur.radius}
                min={0}
                max={30}
                step={0.1}
                disabled={!draft.blur.enabled}
                onChange={(radius) => setBlur({ radius })}
              />
            </div>
          )}

          {tab === "dropShadow" && (
            <div className="fx-pane" role="tabpanel" aria-label="Sombra paralela">
              <label className="fx-toggle">
                <input
                  type="checkbox"
                  checked={draft.dropShadow.enabled}
                  onChange={(e) => setShadow({ enabled: e.currentTarget.checked })}
                />
                <span>Activar sombra paralela</span>
              </label>
              <RangeField
                label="Desplazamiento X"
                value={draft.dropShadow.offsetX}
                min={-30}
                max={30}
                step={0.1}
                disabled={!draft.dropShadow.enabled}
                onChange={(offsetX) => setShadow({ offsetX })}
              />
              <RangeField
                label="Desplazamiento Y"
                value={draft.dropShadow.offsetY}
                min={-30}
                max={30}
                step={0.1}
                disabled={!draft.dropShadow.enabled}
                onChange={(offsetY) => setShadow({ offsetY })}
              />
              <RangeField
                label="Desenfoque"
                value={draft.dropShadow.blur}
                min={0}
                max={30}
                step={0.1}
                disabled={!draft.dropShadow.enabled}
                onChange={(blur) => setShadow({ blur })}
              />
              <div className="fx-color-group">
                <div className="fx-field-label">Color de sombra</div>
                <ColorField
                  mode={mode}
                  colors={[draft.dropShadow.color]}
                  what="sombra"
                  noneLabel="Sin sombra"
                  allowNone={false}
                  onChange={(upd) => {
                    const next = applyColorUpdate(draft.dropShadow.color, upd);
                    if (next) setShadow({ color: next });
                  }}
                  onPreview={(upd) => {
                    if (!upd) return;
                    const next = applyColorUpdate(draft.dropShadow.color, upd);
                    if (next) setShadow({ color: next });
                  }}
                />
              </div>
              <RangeField
                label="Opacidad"
                value={Math.round(draft.dropShadow.color.a * 100)}
                min={0}
                max={100}
                step={1}
                unit="%"
                disabled={!draft.dropShadow.enabled}
                onChange={(pct) => setShadow({ color: withAlpha(draft.dropShadow.color, pct / 100) })}
              />
            </div>
          )}

          {tab === "outerGlow" && (
            <div className="fx-pane" role="tabpanel" aria-label="Resplandor exterior">
              <label className="fx-toggle">
                <input
                  type="checkbox"
                  checked={draft.outerGlow.enabled}
                  onChange={(e) => setGlow({ enabled: e.currentTarget.checked })}
                />
                <span>Activar resplandor exterior</span>
              </label>
              <RangeField
                label="Desenfoque"
                value={draft.outerGlow.blur}
                min={0}
                max={30}
                step={0.1}
                disabled={!draft.outerGlow.enabled}
                onChange={(blur) => setGlow({ blur })}
              />
              <RangeField
                label="Expansión"
                value={draft.outerGlow.spread}
                min={0}
                max={15}
                step={0.1}
                disabled={!draft.outerGlow.enabled}
                onChange={(spread) => setGlow({ spread })}
              />
              <div className="fx-color-group">
                <div className="fx-field-label">Color del resplandor</div>
                <ColorField
                  mode={mode}
                  colors={[draft.outerGlow.color]}
                  what="resplandor"
                  noneLabel="Sin resplandor"
                  allowNone={false}
                  onChange={(upd) => {
                    const next = applyColorUpdate(draft.outerGlow.color, upd);
                    if (next) setGlow({ color: next });
                  }}
                  onPreview={(upd) => {
                    if (!upd) return;
                    const next = applyColorUpdate(draft.outerGlow.color, upd);
                    if (next) setGlow({ color: next });
                  }}
                />
              </div>
              <RangeField
                label="Opacidad"
                value={Math.round(draft.outerGlow.color.a * 100)}
                min={0}
                max={100}
                step={1}
                unit="%"
                disabled={!draft.outerGlow.enabled}
                onChange={(pct) => setGlow({ color: withAlpha(draft.outerGlow.color, pct / 100) })}
              />
            </div>
          )}

          {tab === "colorAdjust" && (
            <div className="fx-pane" role="tabpanel" aria-label="Ajustes de color">
              <label className="fx-toggle">
                <input
                  type="checkbox"
                  checked={draft.colorAdjust.enabled}
                  onChange={(e) => setColorAdj({ enabled: e.currentTarget.checked })}
                />
                <span>Activar ajustes de color</span>
              </label>
              <RangeField
                label="Brillo"
                value={draft.colorAdjust.brightness}
                min={-100}
                max={100}
                step={1}
                unit="%"
                disabled={!draft.colorAdjust.enabled}
                onChange={(brightness) => setColorAdj({ brightness })}
              />
              <RangeField
                label="Contraste"
                value={draft.colorAdjust.contrast}
                min={-100}
                max={100}
                step={1}
                unit="%"
                disabled={!draft.colorAdjust.enabled}
                onChange={(contrast) => setColorAdj({ contrast })}
              />
              <RangeField
                label="Saturación"
                value={draft.colorAdjust.saturation}
                min={-100}
                max={100}
                step={1}
                unit="%"
                disabled={!draft.colorAdjust.enabled}
                onChange={(saturation) => setColorAdj({ saturation })}
              />
              <RangeField
                label="Escala de grises"
                value={draft.colorAdjust.grayscale}
                min={0}
                max={100}
                step={1}
                unit="%"
                disabled={!draft.colorAdjust.enabled}
                onChange={(grayscale) => setColorAdj({ grayscale })}
              />
            </div>
          )}
        </div>
      )}
    </Dialog>
  );
}
