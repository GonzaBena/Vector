import type { EffectPreset, NodeEffects } from "@vector/core";
import { useEffect, useSyncExternalStore } from "react";
import { effectPresetsApi, type EffectPresetsApi } from "../net/api";

type Snapshot = {
  presets: EffectPreset[];
  loaded: boolean;
  loading: boolean;
  error: string | null;
};

let api: EffectPresetsApi = effectPresetsApi;
let state: Snapshot = { presets: [], loaded: false, loading: false, error: null };
const listeners = new Set<() => void>();

function emit(): void {
  for (const fn of listeners) fn();
}

function setState(patch: Partial<Snapshot>): void {
  state = { ...state, ...patch };
  emit();
}

export function subscribeEffectPresets(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function getEffectPresetsSnapshot(): Snapshot {
  return state;
}

/** Replaces the backing API and resets state (for tests). */
export function setEffectPresetsApiForTest(nextApi: EffectPresetsApi | null): void {
  api = nextApi ?? effectPresetsApi;
  state = { presets: [], loaded: false, loading: false, error: null };
  emit();
}

export async function refreshEffectPresets(force = false): Promise<EffectPreset[]> {
  if (state.loading) return state.presets;
  if (state.loaded && !force) return state.presets;
  setState({ loading: true, error: null });
  try {
    const raw = await api.list();
    const presets = Array.isArray(raw) ? raw : [];
    setState({ presets, loaded: true, loading: false, error: null });
    return presets;
  } catch (e: unknown) {
    setState({
      loaded: true,
      loading: false,
      error: e instanceof Error ? e.message : String(e),
    });
    return state.presets;
  }
}

export async function createEffectPreset(name: string, effects: NodeEffects): Promise<EffectPreset> {
  const { preset, presets } = await api.create(name, effects);
  setState({ presets, loaded: true, error: null });
  return preset;
}

export async function updateEffectPreset(
  id: string,
  patch: { name?: string; effects?: NodeEffects },
): Promise<EffectPreset> {
  const { preset, presets } = await api.update(id, patch);
  setState({ presets, loaded: true, error: null });
  return preset;
}

export async function deleteEffectPreset(id: string): Promise<void> {
  const presets = await api.delete(id);
  setState({ presets, loaded: true, error: null });
}

/** React hook that subscribes to the saved effect presets library and loads it on first mount. */
export function useEffectPresets(): Snapshot {
  const snap = useSyncExternalStore(subscribeEffectPresets, getEffectPresetsSnapshot);
  useEffect(() => {
    if (!snap.loaded && !snap.loading) {
      void refreshEffectPresets(false);
    }
  }, [snap.loaded, snap.loading]);
  return snap;
}
