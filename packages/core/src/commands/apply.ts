import type { z } from "zod";
import {
  AssetSchema,
  DocumentSchema,
  LayerSchema,
  SceneNodeSchema,
  VariableSchema,
} from "../model/schema";
import { findContainer, findNode, insertNodeIn, removeNodeIn, updateNodeIn } from "../model/tree";
import type { Layer, SceneNode, Variable, VectorDocument } from "../model/types";
import { CommandError, type Command } from "./types";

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

/**
 * Applies a shallow patch: `undefined` deletes the key, keys in `mergeKeys` are merged one level.
 * Returns the new object and the previous values of exactly the patched keys.
 */
function patchObject(
  target: Record<string, unknown>,
  patch: Record<string, unknown>,
  mergeKeys: readonly string[] = [],
): { next: Record<string, unknown>; prev: Record<string, unknown> } {
  const next: Record<string, unknown> = { ...target };
  const prev: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(patch)) {
    prev[k] = target[k];
    if (v === undefined) delete next[k];
    else if (mergeKeys.includes(k) && isPlainObject(v) && isPlainObject(target[k])) next[k] = { ...target[k], ...v };
    else next[k] = v;
  }
  return { next, prev };
}

// ---------- scene nodes ----------

function createNode(doc: VectorDocument, cmd: Of<"createNode">): ApplyResult {
  const node = cmd.node;
  validate(SceneNodeSchema, node);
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
  const { next, prev } = patchObject(found.node, cmd.patch, ["transform", "style"]);
  const parsed = validate(SceneNodeSchema, next) as Record<string, unknown>;
  for (const [k, v] of Object.entries(cmd.patch)) {
    if (v !== undefined && !hasOwn(parsed, k)) throw new CommandError("INVALID_VALUE", `unknown property "${k}"`);
  }
  const out = tree(() => updateNodeIn(doc, cmd.id, () => next as SceneNode));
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
  validate(LayerSchema, cmd.layer);
  assertFreshIds(doc, [cmd.layer.id, ...collectIds(cmd.layer.children, [])]);
  const at = clamp(cmd.index, doc.layers.length);
  const layers = [...doc.layers.slice(0, at), cmd.layer, ...doc.layers.slice(at)];
  return { doc: { ...doc, layers }, inverse: { type: "deleteLayer", id: cmd.layer.id } };
}

const LayerPatchSchema = LayerSchema.pick({ name: true, visible: true, locked: true }).partial().strict();

function updateLayer(doc: VectorDocument, cmd: Of<"updateLayer">): ApplyResult {
  const i = layerIndex(doc, cmd.id);
  validate(LayerPatchSchema, cmd.patch);
  const { next, prev } = patchObject(doc.layers[i]!, cmd.patch);
  const layers = doc.layers.slice();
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

// ---------- variables ----------

function variableIndex(doc: VectorDocument, name: string): number {
  const i = doc.variables.findIndex((v) => v.name === name);
  if (i < 0) throw new CommandError("VARIABLE_NOT_FOUND", name);
  return i;
}

function addVariable(doc: VectorDocument, cmd: Of<"addVariable">): ApplyResult {
  validate(VariableSchema, cmd.variable);
  if (doc.variables.some((v) => v.name === cmd.variable.name)) {
    throw new CommandError("VARIABLE_EXISTS", cmd.variable.name);
  }
  const at = clamp(cmd.index, doc.variables.length);
  const variables = [...doc.variables.slice(0, at), cmd.variable, ...doc.variables.slice(at)];
  return { doc: { ...doc, variables }, inverse: { type: "removeVariable", name: cmd.variable.name } };
}

function setVariable(doc: VectorDocument, cmd: Of<"setVariable">): ApplyResult {
  const i = variableIndex(doc, cmd.name);
  const prev = doc.variables[i]!;
  const next = { ...prev, value: cmd.value } as Variable;
  validate(VariableSchema, next);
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
  validate(AssetSchema, cmd.asset);
  if (hasOwn(doc.assets, cmd.asset.id)) throw new CommandError("DUPLICATE_ID", cmd.asset.id);
  return {
    doc: { ...doc, assets: { ...doc.assets, [cmd.asset.id]: cmd.asset } },
    inverse: { type: "removeAsset", id: cmd.asset.id },
  };
}

function assetInUse(doc: VectorDocument, id: string): boolean {
  if (doc.variables.some((v) => v.type === "image" && v.value === id)) return true;
  const stack: SceneNode[] = doc.layers.flatMap((l) => l.children);
  for (let n = stack.pop(); n; n = stack.pop()) {
    if ((n.type === "image" || n.type === "reference") && n.asset === id) return true;
    if (n.type === "group") stack.push(...n.children);
  }
  return false;
}

function removeAsset(doc: VectorDocument, cmd: Of<"removeAsset">): ApplyResult {
  const asset = hasOwn(doc.assets, cmd.id) ? doc.assets[cmd.id] : undefined;
  if (!asset) throw new CommandError("ASSET_NOT_FOUND", cmd.id);
  if (assetInUse(doc, cmd.id)) throw new CommandError("ASSET_IN_USE", cmd.id);
  const { [cmd.id]: _removed, ...assets } = doc.assets;
  return { doc: { ...doc, assets }, inverse: { type: "addAsset", asset } };
}

// ---------- document ----------

const DocumentPatchSchema = DocumentSchema.pick({
  name: true,
  page: true,
  colorMode: true,
  isTemplate: true,
  metadata: true,
})
  .partial()
  .strict();

function updateDocument(doc: VectorDocument, cmd: Of<"updateDocument">): ApplyResult {
  validate(DocumentPatchSchema, cmd.patch);
  const { next, prev } = patchObject(doc, cmd.patch);
  return {
    doc: next as VectorDocument,
    inverse: { type: "updateDocument", patch: prev as Of<"updateDocument">["patch"] },
  };
}

// ---------- batch ----------

function batch(doc: VectorDocument, cmd: Of<"batch">): ApplyResult {
  let current = doc;
  const inverses: Command[] = [];
  // Atomic for free: the input is never mutated, so a throw leaves the caller's doc untouched.
  for (const sub of cmd.commands) {
    const r = applyCommand(current, sub);
    current = r.doc;
    inverses.push(r.inverse);
  }
  const inverse: Command = { type: "batch", commands: inverses.reverse() };
  if (cmd.label !== undefined) inverse.label = cmd.label;
  return { doc: current, inverse };
}

/** Applies a command without mutating `doc`; returns the new document and the command that undoes it. */
export function applyCommand(doc: VectorDocument, cmd: Command): ApplyResult {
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
    case "batch":
      return batch(doc, cmd);
    default: {
      const unknownType = (cmd as { type?: unknown }).type;
      throw new CommandError("INVALID_VALUE", `unknown command type ${String(unknownType)}`);
    }
  }
}
