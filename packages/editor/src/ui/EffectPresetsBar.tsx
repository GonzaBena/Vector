import {
  cleanEffects,
  effectPresetSummary,
  type EffectPreset,
  type NodeEffects,
} from "@vector/core";
import { useState } from "react";
import {
  createEffectPreset,
  deleteEffectPreset,
  updateEffectPreset,
  useEffectPresets,
} from "./effect-presets-store";

type Props = {
  /** Current effects available to save or overwrite a preset with (null if none). */
  currentEffects: NodeEffects | null;
  /** Called when the user clicks a preset to apply it. */
  onApply(preset: EffectPreset): void;
  /** Compact variant for the narrow Properties sidebar. */
  compact?: boolean;
};

/**
 * Reusable saved effect presets library widget used in both `EffectsDialog` and `EffectsSection`
 * (`PropertiesPanel`). Supports 1-click apply, save new, overwrite/update with current effects,
 * inline rename, and delete.
 */
export function EffectPresetsBar({ currentEffects, onApply, compact = false }: Props) {
  const { presets } = useEffectPresets();
  const [savingNew, setSavingNew] = useState(false);
  const [newName, setNewName] = useState("");
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameText, setRenameText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const cleanedCurrent = cleanEffects(currentEffects);
  const canSaveCurrent = cleanedCurrent !== null && !busy;

  const commitNew = async () => {
    const trimmed = newName.trim();
    if (!trimmed || !cleanedCurrent || busy) return;
    setBusy(true);
    setError(null);
    try {
      await createEffectPreset(trimmed, cleanedCurrent);
      setNewName("");
      setSavingNew(false);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const commitRename = async (id: string) => {
    const trimmed = renameText.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    setError(null);
    try {
      await updateEffectPreset(id, { name: trimmed });
      setRenamingId(null);
      setRenameText("");
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const overwritePreset = async (preset: EffectPreset) => {
    if (!cleanedCurrent || busy) return;
    setBusy(true);
    setError(null);
    try {
      await updateEffectPreset(preset.id, { effects: cleanedCurrent });
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const removePreset = async (preset: EffectPreset) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await deleteEffectPreset(preset.id);
      if (renamingId === preset.id) {
        setRenamingId(null);
        setRenameText("");
      }
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={`fx-lib${compact ? " is-compact" : ""}`} role="region" aria-label="Estilos de efectos guardados">
      <div className="fx-lib-head">
        <span className="fx-lib-title">Estilos guardados</span>
        {!savingNew && (
          <button
            type="button"
            className="btn fx-lib-save-btn"
            disabled={!canSaveCurrent}
            title={
              cleanedCurrent
                ? "Guardar la combinación actual de efectos como estilo reutilizable"
                : "Aplicá al menos un efecto para guardar un estilo"
            }
            onClick={() => {
              setError(null);
              setSavingNew(true);
            }}
          >
            + Guardar estilo
          </button>
        )}
      </div>

      {savingNew && (
        <div className="fx-lib-form">
          <input
            type="text"
            className="vin fx-lib-input"
            aria-label="Nombre del nuevo estilo"
            placeholder="Ej. Sticker Funko blanco"
            maxLength={80}
            autoFocus
            disabled={busy}
            value={newName}
            onChange={(e) => setNewName(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                e.stopPropagation();
                void commitNew();
              } else if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                setSavingNew(false);
                setNewName("");
              }
            }}
          />
          <button
            type="button"
            className="btn pri fx-lib-mini-btn"
            disabled={busy || newName.trim() === "" || !cleanedCurrent}
            onClick={() => void commitNew()}
          >
            Guardar
          </button>
          <button
            type="button"
            className="btn fx-lib-mini-btn"
            disabled={busy}
            onClick={() => {
              setSavingNew(false);
              setNewName("");
              setError(null);
            }}
          >
            ×
          </button>
        </div>
      )}

      {error && (
        <div className="fx-lib-error" role="alert">
          {error}
        </div>
      )}

      {presets.length === 0 ? (
        !savingNew && (
          <div className="fx-lib-empty">
            Guardá combinaciones de efectos para aplicarlas en 1 clic.
          </div>
        )
      ) : (
        <div className="fx-lib-list">
          {presets.map((preset) => {
            const summary = effectPresetSummary(preset.effects);
            if (renamingId === preset.id) {
              return (
                <div key={preset.id} className="fx-lib-form">
                  <input
                    type="text"
                    className="vin fx-lib-input"
                    aria-label={`Renombrar ${preset.name}`}
                    maxLength={80}
                    autoFocus
                    disabled={busy}
                    value={renameText}
                    onChange={(e) => setRenameText(e.currentTarget.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        e.stopPropagation();
                        void commitRename(preset.id);
                      } else if (e.key === "Escape") {
                        e.preventDefault();
                        e.stopPropagation();
                        setRenamingId(null);
                        setRenameText("");
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="btn pri fx-lib-mini-btn"
                    disabled={busy || renameText.trim() === ""}
                    onClick={() => void commitRename(preset.id)}
                  >
                    OK
                  </button>
                  <button
                    type="button"
                    className="btn fx-lib-mini-btn"
                    disabled={busy}
                    onClick={() => {
                      setRenamingId(null);
                      setRenameText("");
                    }}
                  >
                    ×
                  </button>
                </div>
              );
            }

            return (
              <div key={preset.id} className="fx-lib-item">
                <button
                  type="button"
                  className="fx-lib-apply"
                  aria-label={`Aplicar estilo ${preset.name}`}
                  title={`Aplicar "${preset.name}" (${summary})`}
                  disabled={busy}
                  onClick={() => onApply(preset)}
                >
                  <span className="fx-lib-name">{preset.name}</span>
                  <span className="fx-lib-summary">{summary}</span>
                </button>
                <div className="fx-lib-actions">
                  {cleanedCurrent && (
                    <button
                      type="button"
                      className="fx-lib-act"
                      aria-label={`Actualizar ${preset.name}`}
                      title={`Actualizar "${preset.name}" con los efectos actuales`}
                      disabled={busy}
                      onClick={() => void overwritePreset(preset)}
                    >
                      ↻
                    </button>
                  )}
                  <button
                    type="button"
                    className="fx-lib-act"
                    aria-label={`Renombrar ${preset.name}`}
                    title={`Renombrar "${preset.name}"`}
                    disabled={busy}
                    onClick={() => {
                      setError(null);
                      setRenamingId(preset.id);
                      setRenameText(preset.name);
                    }}
                  >
                    ✎
                  </button>
                  <button
                    type="button"
                    className="fx-lib-act is-danger"
                    aria-label={`Eliminar ${preset.name}`}
                    title={`Eliminar "${preset.name}"`}
                    disabled={busy}
                    onClick={() => void removePreset(preset)}
                  >
                    ×
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
