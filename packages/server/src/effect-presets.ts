import { mkdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import {
  cleanEffects,
  EffectPresetLibrarySchema,
  newId,
  NodeEffectsSchema,
  type EffectPreset,
  type EffectPresetLibrary,
  type NodeEffects,
} from "@vector/core";
import { isEnoent, nodeFsFacade, uniqueTmp, writeAtomic } from "./fs";

export function defaultEffectPresetsPath(env: NodeJS.ProcessEnv = process.env): string {
  const base =
    env.XDG_DATA_HOME && env.XDG_DATA_HOME.trim() !== "" ? env.XDG_DATA_HOME : join(homedir(), ".local", "share");
  return join(base, "vector", "effect-presets.json");
}

export class EffectPresetError extends Error {
  constructor(
    readonly status: 400 | 404,
    readonly code: string,
    readonly detail?: string,
  ) {
    super(detail ?? code);
    this.name = "EffectPresetError";
  }
}

export type EffectPresetStoreOptions = {
  filePath?: string;
  onMutated?: () => void;
};

function emptyLibrary(): EffectPresetLibrary {
  return { version: 1, presets: [] };
}

function sortPresets(presets: readonly EffectPreset[]): EffectPreset[] {
  return [...presets].sort((a, b) => b.updatedAt - a.updatedAt || a.name.localeCompare(b.name, "es"));
}

function validateName(raw: unknown): string {
  if (typeof raw !== "string") throw new EffectPresetError(400, "INVALID_OPERATION", "falta name");
  const trimmed = raw.trim();
  if (trimmed === "") throw new EffectPresetError(400, "INVALID_OPERATION", "el nombre del estilo no puede estar vacío");
  if (trimmed.length > 80) throw new EffectPresetError(400, "INVALID_OPERATION", "el nombre del estilo es demasiado largo (máx. 80)");
  return trimmed;
}

function validateEffects(raw: unknown): NodeEffects {
  const parsed = NodeEffectsSchema.safeParse(raw);
  if (!parsed.success) {
    throw new EffectPresetError(
      400,
      "INVALID_OPERATION",
      parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
    );
  }
  const cleaned = cleanEffects(parsed.data);
  if (cleaned === null) {
    throw new EffectPresetError(400, "INVALID_OPERATION", "el estilo debe incluir al menos un efecto");
  }
  return cleaned;
}

/**
 * Persistent local library of named effect presets (`~/.local/share/vector/effect-presets.json`).
 * Keeps deletion tombstones so `CloudSyncManager` can synchronize presets across devices cleanly.
 */
export class EffectPresetStore {
  readonly filePath: string;
  private onMutated: (() => void) | undefined;
  private gate: Promise<void> = Promise.resolve();

  constructor(opts: EffectPresetStoreOptions = {}) {
    this.filePath = resolve(opts.filePath ?? defaultEffectPresetsPath());
    this.onMutated = opts.onMutated;
  }

  setOnMutated(fn: (() => void) | undefined): void {
    this.onMutated = fn;
  }

  private serialized<T>(fn: () => Promise<T>): Promise<T> {
    const prev = this.gate;
    let pass!: () => void;
    this.gate = new Promise<void>((r) => (pass = r));
    return prev.then(fn, fn).finally(pass);
  }

  async readLibrary(): Promise<EffectPresetLibrary> {
    try {
      const raw = JSON.parse(await readFile(this.filePath, "utf8")) as unknown;
      const parsed = EffectPresetLibrarySchema.safeParse(raw);
      if (parsed.success) {
        return {
          version: 1,
          presets: sortPresets(parsed.data.presets),
          ...(parsed.data.deleted && Object.keys(parsed.data.deleted).length > 0
            ? { deleted: { ...parsed.data.deleted } }
            : {}),
        };
      }
      return emptyLibrary();
    } catch (e) {
      if (isEnoent(e)) return emptyLibrary();
      return emptyLibrary();
    }
  }

  async saveLibrary(library: EffectPresetLibrary): Promise<void> {
    const validated = EffectPresetLibrarySchema.parse(library);
    const normalized: EffectPresetLibrary = {
      version: 1,
      presets: sortPresets(validated.presets),
      ...(validated.deleted && Object.keys(validated.deleted).length > 0 ? { deleted: validated.deleted } : {}),
    };
    await mkdir(dirname(this.filePath), { recursive: true });
    const data = Buffer.from(JSON.stringify(normalized, null, 2) + "\n", "utf8");
    await writeAtomic(nodeFsFacade, this.filePath, data, uniqueTmp(this.filePath));
  }

  async list(): Promise<EffectPreset[]> {
    const lib = await this.readLibrary();
    return lib.presets;
  }

  async create(nameRaw: unknown, effectsRaw: unknown): Promise<{ preset: EffectPreset; presets: EffectPreset[] }> {
    const name = validateName(nameRaw);
    const effects = validateEffects(effectsRaw);
    const result = await this.serialized(async () => {
      const lib = await this.readLibrary();
      const now = Date.now();
      const preset: EffectPreset = {
        id: `fxp_${newId()}`,
        name,
        effects,
        createdAt: now,
        updatedAt: now,
      };
      const presets = sortPresets([preset, ...lib.presets]);
      await this.saveLibrary({
        version: 1,
        presets,
        ...(lib.deleted ? { deleted: lib.deleted } : {}),
      });
      return { preset, presets };
    });
    this.onMutated?.();
    return result;
  }

  async update(
    idRaw: unknown,
    patch: { name?: unknown; effects?: unknown },
  ): Promise<{ preset: EffectPreset; presets: EffectPreset[] }> {
    if (typeof idRaw !== "string" || idRaw.trim() === "") {
      throw new EffectPresetError(400, "INVALID_OPERATION", "falta id");
    }
    const id = idRaw.trim();
    const nextName = patch.name !== undefined ? validateName(patch.name) : undefined;
    const nextEffects = patch.effects !== undefined ? validateEffects(patch.effects) : undefined;
    if (nextName === undefined && nextEffects === undefined) {
      throw new EffectPresetError(400, "INVALID_OPERATION", "nada para actualizar");
    }
    const result = await this.serialized(async () => {
      const lib = await this.readLibrary();
      const idx = lib.presets.findIndex((p) => p.id === id);
      if (idx === -1) throw new EffectPresetError(404, "PRESET_NOT_FOUND", id);
      const cur = lib.presets[idx]!;
      const now = Math.max(Date.now(), cur.updatedAt + 1);
      const updated: EffectPreset = {
        ...cur,
        ...(nextName !== undefined ? { name: nextName } : {}),
        ...(nextEffects !== undefined ? { effects: nextEffects } : {}),
        updatedAt: now,
      };
      const nextList = [...lib.presets];
      nextList[idx] = updated;
      const presets = sortPresets(nextList);
      const deleted = lib.deleted ? { ...lib.deleted } : undefined;
      if (deleted) delete deleted[id];
      await this.saveLibrary({
        version: 1,
        presets,
        ...(deleted && Object.keys(deleted).length > 0 ? { deleted } : {}),
      });
      return { preset: updated, presets };
    });
    this.onMutated?.();
    return result;
  }

  async remove(idRaw: unknown): Promise<{ presets: EffectPreset[] }> {
    if (typeof idRaw !== "string" || idRaw.trim() === "") {
      throw new EffectPresetError(400, "INVALID_OPERATION", "falta id");
    }
    const id = idRaw.trim();
    const result = await this.serialized(async () => {
      const lib = await this.readLibrary();
      const existing = lib.presets.find((p) => p.id === id);
      if (!existing) throw new EffectPresetError(404, "PRESET_NOT_FOUND", id);
      const presets = lib.presets.filter((p) => p.id !== id);
      const deleted = { ...(lib.deleted ?? {}), [id]: Math.max(Date.now(), existing.updatedAt + 1) };
      await this.saveLibrary({ version: 1, presets, deleted });
      return { presets };
    });
    this.onMutated?.();
    return result;
  }
}
