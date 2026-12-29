import type { z } from "zod";
import {
  AssetSchema,
  BlendModeSchema,
  DocumentBaseSchema,
  DocumentSchema,
  ArtboardSchema,
  BleedSchema,
  GuideLineSchema,
  LabelColorSchema,
  LayerSchema,
  SceneNodeSchema,
  VariableSchema,
} from "../model/schema";
import { isValidAssetPath } from "../model/asset-path";
import { findContainer, findNode, insertNodeIn, removeNodeIn, updateNodeIn } from "../model/tree";
import type { Layer, SceneNode, Variable, VectorDocument } from "../model/types";
import { CommandError, type Command } from "./types";
import { validateCommand } from "./schema";

export type ApplyResult = { doc: VectorDocument; inverse: Command };
type Of<T extends Command["type"]> = Extract<Command, { type: T }>;

// ---------- shared helpers ----------

function validate<T>(schema: z.ZodType<T>, value: unknown): T {
  const r = schema.safeParse(value);
  if (!r.success) throw new CommandError("INVALID_VALUE", r.error.message);
  return r.data;
}

/** Runs a tree operation, translating its plain `Error(code)` into a CommandError. */
function tree<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof Error && (e.message === "NODE_NOT_FOUND" || e.message === "INVALID_PARENT")) {
      throw new CommandError(e.message);
    }
    throw e;
  }
}

function hasOwn(o: object, k: string): boolean {
  return Object.prototype.hasOwnProperty.call(o, k);
}

function clamp(i: number | undefined, length: number): number {
  if (i === undefined) return length;
  return Math.min(Math.max(i, 0), length);
}

function collectIds(nodes: readonly SceneNode[], out: string[]): string[] {
  for (const n of nodes) {
    out.push(n.id);
    if (n.type === "group") collectIds(n.children, out);
  }
  return out;
}

/** Every layer and scene node id in the document. */
function docIds(doc: VectorDocument): Set<string> {
  const ids = new Set<string>();
  for (const layer of doc.layers) {
    ids.add(layer.id);
    for (const id of collectIds(layer.children, [])) ids.add(id);
  }
  return ids;
}

/** Throws DUPLICATE_ID if any of `ids` already exists in the document or repeats within itself. */
function assertFreshIds(doc: VectorDocument, ids: string[]): void {
  const taken = docIds(doc);
  for (const id of ids) {
    if (taken.has(id)) throw new CommandError("DUPLICATE_ID", id);
    taken.add(id);
  }
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Commands travel as JSON, where `undefined` cannot survive: reject it anywhere in a patch. */
function assertNoUndefined(value: unknown, path: string): void {
  if (value === undefined) throw new CommandError("INVALID_VALUE", `undefined value at "${path}" (use null to unset)`);
  if (Array.isArray(value)) value.forEach((v, i) => assertNoUndefined(v, `${path}[${i}]`));
  else if (isPlainObject(value)) {
    for (const [k, v] of Object.entries(value)) assertNoUndefined(v, path ? `${path}.${k}` : k);
  }
}

/** First key path present in `input` but dropped by zod in `parsed`, or null. */
function unknownKeyPath(input: unknown, parsed: unknown, path: string): string | null {
  if (Array.isArray(input) && Array.isArray(parsed)) {
    for (let i = 0; i < input.length; i++) {
      const r = unknownKeyPath(input[i], parsed[i], `${path}[${i}]`);
      if (r) return r;
    }
  } else if (isPlainObject(input) && isPlainObject(parsed)) {
    for (const [k, v] of Object.entries(input)) {
      const p = path ? `${path}.${k}` : k;
      if (!hasOwn(parsed, k)) return p;
      const r = unknownKeyPath(v, parsed[k], p);
      if (r) return r;
    }
  }
  return null;
}

/** Validates and returns zod's parsed output, rejecting keys of `checked` that zod would strip. */
function parseStrict<T>(schema: z.ZodType<T>, value: unknown, checked: unknown = value): T {
  const parsed = validate(schema, value);
  const extra = unknownKeyPath(checked, parsed, "");
  if (extra) throw new CommandError("INVALID_VALUE", `unknown property "${extra}"`);
  return parsed;
}

type Shape = Record<string, z.ZodType>;

/** True for keys that are optional but not nullable: for those a `null` in a patch means "unset". */
function isUnsettable(shape: Shape, k: string): boolean {
  const s = shape[k];
  return !!s && s.safeParse(undefined).success && !s.safeParse(null).success;
}

/**
 * Applies a shallow patch: keys in `mergeKeys` are merged one level, `null` on an unsettable key
 * deletes it. Returns the new object and the previous values of exactly the patched keys, using
 * `null` for keys that were absent (so the inverse stays JSON-serializable).
 */
function patchObject(
  target: Record<string, unknown>,
  patch: Record<string, unknown>,
  shape: Shape,
  mergeKeys: readonly string[] = [],
): { next: Record<string, unknown>; prev: Record<string, unknown> } {
  assertNoUndefined(patch, "");
  const next: Record<string, unknown> = { ...target };
  const prev: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(patch)) {
    prev[k] = hasOwn(target, k) ? target[k] : null;
    if (v === null && isUnsettable(shape, k)) delete next[k];
    else if (mergeKeys.includes(k) && isPlainObject(v) && isPlainObject(target[k])) next[k] = { ...target[k], ...v };
    else next[k] = v;
  }
  return { next, prev };
}

function nodeShape(type: string): Shape {
  const option = SceneNodeSchema.options.find((o) => o.shape.type.value === type);
  return (option?.shape ?? {}) as unknown as Shape;
}

// ---------- scene nodes ----------

function createNode(doc: VectorDocument, cmd: Of<"createNode">): ApplyResult {
  const node = parseStrict(SceneNodeSchema, cmd.node) as SceneNode;
  assertFreshIds(doc, collectIds([node], []));
  // insertNodeIn clamps the index, so "no index" is simply "as far right as possible".
  const next = tree(() => insertNodeIn(doc, cmd.parentId, cmd.index ?? Number.MAX_SAFE_INTEGER, node));
  return { doc: next, inverse: { type: "deleteNode", id: node.id } };
}

const IMMUTABLE_NODE_KEYS = ["id", "type", "children"];

function updateNode(doc: VectorDocument, cmd: Of<"updateNode">): ApplyResult {
  const found = findNode(doc, cmd.id);
  if (!found) throw new CommandError("NODE_NOT_FOUND", cmd.id);
  for (const k of IMMUTABLE_NODE_KEYS) {
    if (hasOwn(cmd.patch, k)) throw new CommandError("INVALID_VALUE", `"${k}" cannot be changed with updateNode`);
  }
  const shape = nodeShape(found.node.type);
  const { next, prev } = patchObject(found.node, cmd.patch, shape, ["transform", "style"]);
  // Only the patch is checked for unknown keys (extra keys already in a loaded file must not block
  // edits), minus the keys it unsets, which are legitimately absent from the result.
  const checked = Object.fromEntries(
    Object.entries(cmd.patch).filter(([k, v]) => !(v === null && isUnsettable(shape, k))),
  );
  const parsed = parseStrict(SceneNodeSchema, next, checked) as SceneNode;
  const out = tree(() => updateNodeIn(doc, cmd.id, () => parsed));
  return { doc: out, inverse: { type: "updateNode", id: cmd.id, patch: prev } };
}

function deleteNode(doc: VectorDocument, cmd: Of<"deleteNode">): ApplyResult {
  const found = findNode(doc, cmd.id);
  if (!found) throw new CommandError("NODE_NOT_FOUND", cmd.id);
  const out = tree(() => removeNodeIn(doc, cmd.id));
  return {
    doc: out,
    inverse: { type: "createNode", parentId: found.parent.id, index: found.index, node: found.node },
  };
}

function moveNode(doc: VectorDocument, cmd: Of<"moveNode">): ApplyResult {
  const found = findNode(doc, cmd.id);
  if (!found) throw new CommandError("NODE_NOT_FOUND", cmd.id);
  if (!findContainer(doc, cmd.parentId)) {
    throw new CommandError(findNode(doc, cmd.parentId) ? "INVALID_PARENT" : "NODE_NOT_FOUND", cmd.parentId);
  }
  if (collectIds([found.node], []).includes(cmd.parentId)) {
    throw new CommandError("INVALID_PARENT", "cannot move a node into itself or a descendant");
  }
  const removed = tree(() => removeNodeIn(doc, cmd.id));
  const out = tree(() => insertNodeIn(removed, cmd.parentId, cmd.index, found.node));
  return {
    doc: out,
    inverse: { type: "moveNode", id: cmd.id, parentId: found.parent.id, index: found.index },
  };
}

// ---------- layers ----------

function layerIndex(doc: VectorDocument, id: string): number {
  const i = doc.layers.findIndex((l) => l.id === id);
  if (i < 0) throw new CommandError("NODE_NOT_FOUND", id);
  return i;
}

function createLayer(doc: VectorDocument, cmd: Of<"createLayer">): ApplyResult {
  // Strict and stored parsed: an unknown key kept here would make a later undo (createNode) throw.
  const layer = parseStrict(LayerSchema, cmd.layer) as Layer;
  assertFreshIds(doc, [layer.id, ...collectIds(layer.children, [])]);
  const at = clamp(cmd.index, doc.layers.length);
  const layers = [...doc.layers.slice(0, at), layer, ...doc.layers.slice(at)];
  return { doc: { ...doc, layers }, inverse: { type: "deleteLayer", id: layer.id } };
}

// `labelColor: null` / `blendMode: null` removes the optional tag/mode on a layer.
const LayerPatchSchema = LayerSchema.pick({ name: true, visible: true, locked: true })
  .partial()
  .extend({
    labelColor: LabelColorSchema.nullable().optional(),
    blendMode: BlendModeSchema.nullable().optional(),
  })
  .strict();

function updateLayer(doc: VectorDocument, cmd: Of<"updateLayer">): ApplyResult {
  const i = layerIndex(doc, cmd.id);
  const patch = parseStrict(LayerPatchSchema, cmd.patch);
  const { next, prev } = patchObject(doc.layers[i]!, patch, LayerSchema.shape as unknown as Shape);
  const layers = doc.layers.slice();
  validate(LayerSchema, next);
  layers[i] = next as Layer;
  return {
    doc: { ...doc, layers },
    inverse: { type: "updateLayer", id: cmd.id, patch: prev as Of<"updateLayer">["patch"] },
  };
}

function deleteLayer(doc: VectorDocument, cmd: Of<"deleteLayer">): ApplyResult {
  const i = layerIndex(doc, cmd.id);
  const layer = doc.layers[i]!;
  const layers = [...doc.layers.slice(0, i), ...doc.layers.slice(i + 1)];
  return { doc: { ...doc, layers }, inverse: { type: "createLayer", layer, index: i } };
}

function moveLayer(doc: VectorDocument, cmd: Of<"moveLayer">): ApplyResult {
  const from = layerIndex(doc, cmd.id);
  const layer = doc.layers[from]!;
  const rest = [...doc.layers.slice(0, from), ...doc.layers.slice(from + 1)];
  const to = clamp(cmd.index, rest.length);
  const layers = [...rest.slice(0, to), layer, ...rest.slice(to)];
  return { doc: { ...doc, layers }, inverse: { type: "moveLayer", id: cmd.id, index: from } };
}

// ---------- variables ----------

function variableIndex(doc: VectorDocument, name: string): number {
  const i = doc.variables.findIndex((v) => v.name === name);
  if (i < 0) throw new CommandError("VARIABLE_NOT_FOUND", name);
  return i;
}

function addVariable(doc: VectorDocument, cmd: Of<"addVariable">): ApplyResult {
  const variable = parseStrict(VariableSchema, cmd.variable) as Variable;
  if (doc.variables.some((v) => v.name === variable.name)) {
    throw new CommandError("VARIABLE_EXISTS", variable.name);
  }
  const at = clamp(cmd.index, doc.variables.length);
  const variables = [...doc.variables.slice(0, at), variable, ...doc.variables.slice(at)];
  return { doc: { ...doc, variables }, inverse: { type: "removeVariable", name: variable.name } };
}

function setVariable(doc: VectorDocument, cmd: Of<"setVariable">): ApplyResult {
  const i = variableIndex(doc, cmd.name);
  const prev = doc.variables[i]!;
  // Only the new value is checked for unknown keys; the stored variable is already parsed.
  const next = parseStrict(VariableSchema, { ...prev, value: cmd.value }, { value: cmd.value }) as Variable;
  const variables = doc.variables.slice();
  variables[i] = next;
  return { doc: { ...doc, variables }, inverse: { type: "setVariable", name: cmd.name, value: prev.value } };
}

function removeVariable(doc: VectorDocument, cmd: Of<"removeVariable">): ApplyResult {
  const i = variableIndex(doc, cmd.name);
  const variable = doc.variables[i]!;
  const variables = [...doc.variables.slice(0, i), ...doc.variables.slice(i + 1)];
  return { doc: { ...doc, variables }, inverse: { type: "addVariable", variable, index: i } };
}

// ---------- assets ----------

function addAsset(doc: VectorDocument, cmd: Of<"addAsset">): ApplyResult {
  const asset = parseStrict(AssetSchema, cmd.asset);
  if (hasOwn(doc.assets, asset.id)) throw new CommandError("DUPLICATE_ID", asset.id);
  // Same rule writeVct enforces, so a command can never leave the document unsaveable.
  if (!isValidAssetPath(asset.path)) throw new CommandError("INVALID_VALUE", `invalid asset path: ${asset.path}`);
  if (Object.values(doc.assets).some((a) => a.path === asset.path)) {
    throw new CommandError("INVALID_VALUE", `asset path already in use: ${asset.path}`);
  }
  return {
    doc: { ...doc, assets: { ...doc.assets, [asset.id]: asset } },
    inverse: { type: "removeAsset", id: asset.id },
  };
}

/** Ids of the assets some image/reference node or image variable still points at. */
export function usedAssetIds(doc: VectorDocument): Set<string> {
  const used = new Set<string>();
  for (const v of doc.variables) if (v.type === "image" && typeof v.value === "string") used.add(v.value);
  const stack: SceneNode[] = doc.layers.flatMap((l) => l.children);
  for (let n = stack.pop(); n; n = stack.pop()) {
    if (n.type === "image" || n.type === "reference") used.add(n.asset);
    else if (n.type === "group") stack.push(...n.children);
  }
  return used;
}

function assetInUse(doc: VectorDocument, id: string): boolean {
  return usedAssetIds(doc).has(id);
}

/**
 * `removeAsset` commands for the image/pdf assets that nothing uses. Fonts are never touched
 * (text refers to them by family, not by id). With `onlyIfUsedIn`, only assets that were in
 * use in that earlier document qualify: garbage collection after an edit, which must not
 * sweep assets that were merely imported and not yet placed.
 */
export function unusedAssetCommands(doc: VectorDocument, onlyIfUsedIn?: VectorDocument): Command[] {
  const used = usedAssetIds(doc);
  const before = onlyIfUsedIn ? usedAssetIds(onlyIfUsedIn) : null;
  return Object.values(doc.assets)
    .filter((a) => a.kind !== "font" && !used.has(a.id) && (!before || before.has(a.id)))
    .map((a) => ({ type: "removeAsset", id: a.id }));
}

function removeAsset(doc: VectorDocument, cmd: Of<"removeAsset">): ApplyResult {
  const asset = hasOwn(doc.assets, cmd.id) ? doc.assets[cmd.id] : undefined;
  if (!asset) throw new CommandError("ASSET_NOT_FOUND", cmd.id);
  if (assetInUse(doc, cmd.id)) throw new CommandError("ASSET_IN_USE", cmd.id);
  const { [cmd.id]: _removed, ...assets } = doc.assets;
  return { doc: { ...doc, assets }, inverse: { type: "addAsset", asset } };
}

// ---------- document ----------

const DocumentPatchSchema = DocumentBaseSchema.pick({
  name: true,
  page: true,
  colorMode: true,
  isTemplate: true,
  metadata: true,
})
  .partial()
  // `guides: null` removes the list (the key is optional on a document, so patchObject unsets it).
  .extend({ guides: GuideLineSchema.array().nullable().optional(), bleed: BleedSchema.nullable().optional() })
  .strict();

function updateDocument(doc: VectorDocument, cmd: Of<"updateDocument">): ApplyResult {
  const patch = parseStrict(DocumentPatchSchema, cmd.patch);
  const { next: patched, prev } = patchObject(doc, patch, DocumentBaseSchema.shape as unknown as Shape);
  // The page is the first artboard's size: resizing one resizes the other.
  const page = (patch as { page?: { width: number; height: number } }).page;
  const next = page
    ? {
        ...(patched as VectorDocument),
        artboards: (patched as VectorDocument).artboards.map((a, i) => (i === 0 ? { ...a, width: page.width, height: page.height } : a)),
      }
    : patched;
  validate(DocumentSchema, next); // structural sharing preserved: only the parsed patch is stored
  return {
    doc: next as VectorDocument,
    inverse: { type: "updateDocument", patch: prev as Of<"updateDocument">["patch"] },
  };
}

// ---------- artboards ----------

const ArtboardPatchSchema = ArtboardSchema.omit({ id: true }).partial().strict();

function artboardIndex(doc: VectorDocument, id: string): number {
  const i = doc.artboards.findIndex((a) => a.id === id);
  if (i < 0) throw new CommandError("ARTBOARD_NOT_FOUND", id);
  return i;
}

function addArtboard(doc: VectorDocument, cmd: Of<"addArtboard">): ApplyResult {
  const artboard = validate(ArtboardSchema, cmd.artboard);
  if (doc.artboards.some((a) => a.id === artboard.id)) throw new CommandError("DUPLICATE_ID", artboard.id);
  const index = Math.max(1, clamp(cmd.index, doc.artboards.length));
  const artboards = [...doc.artboards.slice(0, index), artboard, ...doc.artboards.slice(index)];
  const next = { ...doc, artboards };
  validate(DocumentSchema, next); // also catches an id that collides with a node or layer
  return { doc: next, inverse: { type: "removeArtboard", id: artboard.id } };
}

function removeArtboard(doc: VectorDocument, cmd: Of<"removeArtboard">): ApplyResult {
  const i = artboardIndex(doc, cmd.id);
  if (i === 0) throw new CommandError("INVALID_COMMAND", "the first artboard is the page and can't be removed here");
  const artboard = doc.artboards[i]!;
  return {
    doc: { ...doc, artboards: doc.artboards.filter((_, k) => k !== i) },
    inverse: { type: "addArtboard", artboard, index: i },
  };
}

function updateArtboard(doc: VectorDocument, cmd: Of<"updateArtboard">): ApplyResult {
  const i = artboardIndex(doc, cmd.id);
  const patch = parseStrict(ArtboardPatchSchema, cmd.patch);
  const cur = doc.artboards[i]!;
  const prev: Record<string, unknown> = {};
  for (const k of Object.keys(patch) as (keyof typeof patch)[]) prev[k] = cur[k];
  const artboard = { ...cur, ...patch };
  const artboards = doc.artboards.map((a, k) => (k === i ? artboard : a));
  // Resizing the first artboard resizes the page.
  const next = i === 0 ? { ...doc, artboards, page: { width: artboard.width, height: artboard.height } } : { ...doc, artboards };
  validate(DocumentSchema, next);
  return { doc: next, inverse: { type: "updateArtboard", id: cmd.id, patch: prev as Of<"updateArtboard">["patch"] } };
}

// ---------- batch ----------

function batch(doc: VectorDocument, cmd: Of<"batch">): ApplyResult {
  let current = doc;
  const inverses: Command[] = [];
  // Atomic for free: the input is never mutated, so a throw leaves the caller's doc untouched.
  for (const sub of cmd.commands) {
    const r = applyValidated(current, sub);
    current = r.doc;
    inverses.push(r.inverse);
  }
  const inverse: Command = { type: "batch", commands: inverses.reverse() };
  if (cmd.label !== undefined) inverse.label = cmd.label;
  return { doc: current, inverse };
}

/** Applies a command without mutating `doc`; returns the new document and the command that undoes it. */
export function applyCommand(doc: VectorDocument, cmd: Command): ApplyResult {
  return applyValidated(doc, validateCommand(cmd));
}

// Batch children were covered by the recursive schema, so they skip re-validation.
function applyValidated(doc: VectorDocument, cmd: Command): ApplyResult {
  switch (cmd.type) {
    case "createNode":
      return createNode(doc, cmd);
    case "updateNode":
      return updateNode(doc, cmd);
    case "deleteNode":
      return deleteNode(doc, cmd);
    case "moveNode":
      return moveNode(doc, cmd);
    case "createLayer":
      return createLayer(doc, cmd);
    case "updateLayer":
      return updateLayer(doc, cmd);
    case "deleteLayer":
      return deleteLayer(doc, cmd);
    case "moveLayer":
      return moveLayer(doc, cmd);
    case "addVariable":
      return addVariable(doc, cmd);
    case "setVariable":
      return setVariable(doc, cmd);
    case "removeVariable":
      return removeVariable(doc, cmd);
    case "addAsset":
      return addAsset(doc, cmd);
    case "removeAsset":
      return removeAsset(doc, cmd);
    case "updateDocument":
      return updateDocument(doc, cmd);
    case "addArtboard":
      return addArtboard(doc, cmd);
    case "removeArtboard":
      return removeArtboard(doc, cmd);
    case "updateArtboard":
      return updateArtboard(doc, cmd);
    case "batch":
      return batch(doc, cmd);
    default: {
      const unknownType = (cmd as { type?: unknown }).type;
      throw new CommandError("INVALID_VALUE", `unknown command type ${String(unknownType)}`);
    }
  }
}
