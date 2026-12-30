import { basename, dirname } from "node:path";
import {
  applyCommand,
  applyToPoint,
  cleanEffects,
  CommandError,
  createEllipse,
  createGroup,
  createImage,
  createLayer,
  createLine,
  createPath,
  createRect,
  createReference,
  createText,
  exportPdf,
  exportSvg,
  ExportError,
  findNode,
  fromTransform,
  groupCommands,
  validateCommand,
  History,
  importSvgToNodes,
  newId,
  addArtboardCommands,
  moveArtboardCommands,
  nodeBounds,
  removeArtboardCommands,
  resizePageAnchorCommands,
  resolveDocument,
  resolveTraceOptions,
  selectionBox,
  summarizeDocument,
  syncIsoViewsCommands,
  unusedAssetCommands,
  type Asset,
  type Box,
  type Command,
  type HistorySource,
  type SceneNode,
  type SummaryNode,
  type TextNode,
  type VctFile,
  type VectorDocument,
} from "@vector/core";
import { ensureFontAssets, fontLibraryFor } from "./fonts/embed";
import { nodeFsFacade, uniqueTmp, writeAtomic, type FsFacade } from "./fs";
import type { SystemFonts } from "./fonts/system";
import { planPaste } from "./paste";
import { imageSize, sniffImage } from "./render/images";
import {
  toVectorError,
  VectorError,
  type EditResult,
  type ExpandOutlineResult,
  type GetNodeResult,
  type ResultOf,
  type SelectionBounds,
  type SelectionItemSummary,
  type SelectionResult,
  type SessionOperation,
  type TraceImageResult,
} from "./protocol";

export type SessionContext = {
  source?: HistorySource;
  clientName?: string;
};

export type SessionDeps = {
  systemFonts: SystemFonts;
  readFile(path: string): Promise<Uint8Array>;
  /** Used by export (stat + atomic write). Defaults to node:fs/promises. */
  fs?: FsFacade;
};

type Of<K extends SessionOperation["op"]> = Extract<SessionOperation, { op: K }>;
type Partial_ = Record<string, unknown>;

const SESSION_OPS = new Set<string>([
  "summary",
  "getNode",
  "state",
  "commands",
  "createNode",
  "updateNode",
  "deleteNode",
  "pruneAssets",
  "groupNodes",
  "reorderNode",
  "resizePage",
  "setBleed",
  "addArtboard",
  "updateArtboard",
  "removeArtboard",
  "addVariable",
  "setVariable",
  "bindVariable",
  "undo",
  "redo",
  "historyJump",
  "undoAiTurn",
  "importImage",
  "importPdf",
  "importSvg",
  "traceImage",
  "replaceImageAsset",
  "expandOutline",
  "pasteNodes",
  "renderPreview",
  "export",
]);

const MM_PER_INCH = 25.4;
/** Largest PNG side an export may produce; beyond it the export fails instead of lowering the dpi. */
const EXPORT_MAX_PX = 16384;
/** Largest total pixel area (64 MP ≈ 256 MB RGBA) an export may allocate. */
const EXPORT_MAX_PIXELS = 64_000_000;
const IMPORT_DPI = 300;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function findSummary(nodes: SummaryNode[] | undefined, id: string): SummaryNode | undefined {
  for (const n of nodes ?? []) {
    if (n.id === id) return n;
    const hit = findSummary(n.children, id);
    if (hit) return hit;
  }
  return undefined;
}

function roundMm(n: number): number {
  const r = Math.round(n * 1000) / 1000;
  return Object.is(r, -0) ? 0 : r;
}

const NODE_KIND_ES: Record<SceneNode["type"], string> = {
  rect: "rectángulo",
  ellipse: "elipse",
  line: "línea",
  path: "trazado",
  text: "texto",
  image: "imagen",
  reference: "referencia",
  group: "grupo",
};

function labelForCreateNode(node: SceneNode): string {
  const kind = NODE_KIND_ES[node.type] ?? node.type;
  return node.name ? `Crear ${kind} «${node.name}»` : `Crear ${kind}`;
}

function labelForNodeAction(action: string, node: SceneNode): string {
  const kind = NODE_KIND_ES[node.type] ?? node.type;
  return node.name ? `${action} «${node.name}»` : `${action} ${kind}`;
}

function owningLayerId(doc: VectorDocument, nodeId: string): string {
  let cur = findNode(doc, nodeId);
  while (cur) {
    const pid = cur.parent.id;
    if (doc.layers.some((l) => l.id === pid)) return pid;
    cur = findNode(doc, pid);
  }
  return doc.layers[0]?.id ?? "";
}

/**
 * One open document: its undo history and asset bytes. Executes edit, read and render operations;
 * file operations (create/open/save/close) belong to the Workspace.
 */
export class DocumentSession {
  private readonly history: History;
  /** Asset bytes by id. Only grows: undone assets keep their bytes so redo finds the same object. */
  private readonly bytes: Map<string, Uint8Array>;
  private readonly preview: Uint8Array | undefined;
  private isDirty = false;
  private isPersisted: boolean;
  private ver = 0;
  private queue: Promise<unknown> = Promise.resolve();
  private activeCtx: SessionContext | undefined;
  private activeOpName: string | undefined;

  constructor(
    file: VctFile,
    private readonly deps: SessionDeps,
    opts: { persisted?: boolean } = {},
  ) {
    this.history = new History(file.document);
    this.bytes = new Map(file.assets);
    this.preview = file.preview;
    this.isPersisted = opts.persisted ?? true;
  }

  get file(): VctFile {
    const doc = this.history.doc;
    const assets = new Map<string, Uint8Array>();
    for (const id of Object.keys(doc.assets)) {
      const b = this.bytes.get(id);
      if (b) assets.set(id, b);
    }
    return this.preview ? { document: doc, assets, preview: this.preview } : { document: doc, assets };
  }

  get dirty(): boolean {
    return this.isDirty;
  }

  get persisted(): boolean {
    return this.isPersisted;
  }

  /** 0 when opened; +1 for every change of the document (edit, undo, redo, embedFonts). */
  get version(): number {
    return this.ver;
  }

  /** The current document. A new object after every change (undo/redo included). */
  get document(): VectorDocument {
    return this.history.doc;
  }

  /** Called by the Workspace after a successful save. */
  markSaved(): void {
    this.isDirty = false;
    this.isPersisted = true;
  }

  /** Called by the Workspace when the content differs from disk without an edit (a recovered autosave). */
  markDirty(): void {
    this.isDirty = true;
  }

  /** Validates that every id exists in the current document (and `scope`, if set, is a group). */
  validateSelection(ids: readonly string[], scope?: string | null): { ids: string[]; scope: string | null } {
    const unique: string[] = [];
    const seen = new Set<string>();
    for (const id of ids) {
      if (seen.has(id)) continue;
      if (!findNode(this.doc, id)) throw new VectorError("NODE_NOT_FOUND", id);
      seen.add(id);
      unique.push(id);
    }
    let resolvedScope: string | null = null;
    if (scope !== undefined && scope !== null) {
      const found = findNode(this.doc, scope);
      if (!found) throw new VectorError("NODE_NOT_FOUND", scope);
      if (found.node.type !== "group") {
        throw new VectorError("INVALID_OPERATION", `scope "${scope}" no es un grupo`);
      }
      resolvedScope = scope;
    }
    return { ids: unique, scope: resolvedScope };
  }

  /** Computes live selection items and combined measurements (`x`, `y`, `width`, `height`, `rotation` in mm). */
  describeSelection(
    rawIds: readonly string[],
    rawScope: string | null,
    rawLayers: readonly string[],
    editorConnected: boolean,
    path: string,
  ): SelectionResult {
    const fonts = fontLibraryFor(this.file);
    const resolved = resolveDocument(this.doc, fonts);
    const rdoc = resolved.doc;
    const measureText = (n: TextNode): Box =>
      resolved.layouts.get(n.id)?.bounds ?? { x: 0, y: 0, width: n.width, height: n.height };

    const liveIds: string[] = [];
    const seen = new Set<string>();
    const items: SelectionItemSummary[] = [];
    for (const id of rawIds) {
      if (seen.has(id)) continue;
      const found = findNode(rdoc, id);
      if (!found) continue;
      seen.add(id);
      liveIds.push(id);
      const n = found.node;
      const b =
        n.type === "text"
          ? (() => {
              const layout = resolved.layouts.get(n.id);
              return layout ? nodeBounds(rdoc, n.id, () => layout.bounds) : nodeBounds(rdoc, n.id);
            })()
          : nodeBounds(rdoc, n.id);
      const item: SelectionItemSummary = {
        id: n.id,
        type: n.type,
        ...(n.name !== undefined ? { name: n.name } : {}),
        layerId: owningLayerId(rdoc, n.id),
        parentId: found.parent.id,
        bounds: b
          ? { x: roundMm(b.x), y: roundMm(b.y), width: roundMm(b.width), height: roundMm(b.height) }
          : null,
        ...(n.type === "text" ? { text: n.content } : {}),
      };
      items.push(item);
    }

    const scope = rawScope !== null && findNode(rdoc, rawScope)?.node.type === "group" ? rawScope : null;
    const layers = rawLayers.filter((id) => rdoc.layers.some((l) => l.id === id));

    const sel = liveIds.length > 0 ? selectionBox(rdoc, liveIds, measureText) : null;
    let bounds: SelectionBounds | null = null;
    let pageBounds: Box | null = null;
    if (sel !== null) {
      const origin = applyToPoint(sel.matrix, { x: sel.box.x, y: sel.box.y });
      const sx = Math.hypot(sel.matrix[0], sel.matrix[1]);
      const sy = Math.hypot(sel.matrix[2], sel.matrix[3]);
      bounds = {
        x: roundMm(origin.x),
        y: roundMm(origin.y),
        width: roundMm(sel.box.width * sx),
        height: roundMm(sel.box.height * sy),
        rotation: roundMm(sel.rotation),
      };
      const corners = [
        applyToPoint(sel.matrix, { x: sel.box.x, y: sel.box.y }),
        applyToPoint(sel.matrix, { x: sel.box.x + sel.box.width, y: sel.box.y }),
        applyToPoint(sel.matrix, { x: sel.box.x + sel.box.width, y: sel.box.y + sel.box.height }),
        applyToPoint(sel.matrix, { x: sel.box.x, y: sel.box.y + sel.box.height }),
      ];
      const xs = corners.map((c) => c.x);
      const ys = corners.map((c) => c.y);
      const minX = Math.min(...xs);
      const minY = Math.min(...ys);
      pageBounds = {
        x: roundMm(minX),
        y: roundMm(minY),
        width: roundMm(Math.max(...xs) - minX),
        height: roundMm(Math.max(...ys) - minY),
      };
    }

    return {
      path,
      editorConnected,
      ids: liveIds,
      count: liveIds.length,
      scope,
      layers,
      bounds,
      pageBounds,
      items,
    };
  }

  /** Runs one operation (serialized with any other in flight). Every error is a VectorError. */
  apply<O extends SessionOperation>(op: O, ctx?: SessionContext): Promise<ResultOf<O["op"]>> {
    const run = this.queue.then(async () => {
      this.activeCtx = ctx;
      this.activeOpName = op.op;
      try {
        if (!SESSION_OPS.has(op.op)) throw new VectorError("INVALID_OPERATION", `${op.op} is not a document operation`);
        return (await this.dispatch(op)) as ResultOf<O["op"]>;
      } catch (e) {
        throw toVectorError(e);
      } finally {
        this.activeCtx = undefined;
        this.activeOpName = undefined;
      }
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  // ---------- dispatch ----------

  private async dispatch(op: SessionOperation): Promise<unknown> {
    switch (op.op) {
      case "summary":
        return { summary: this.summary() };
      case "getNode":
        return this.getNode(op);
      case "state":
        return {
          path: op.path,
          document: this.doc,
          version: this.ver,
          dirty: this.isDirty,
          persisted: this.isPersisted,
          canUndo: this.history.canUndo(),
          canRedo: this.history.canRedo(),
          history: this.history.snapshot(),
        };
      case "commands":
        return this.commands(op);
      case "createNode":
        return this.createNode(op);
      case "updateNode":
        return this.updateNode(op);
      case "deleteNode": {
        const target = findNode(this.doc, op.id)?.node;
        const label = target ? labelForNodeAction("Eliminar", target) : "Eliminar objeto";
        return this.edit(label, [{ type: "deleteNode", id: op.id }]);
      }
      case "pruneAssets":
        return this.pruneAssets();
      case "groupNodes":
        return this.groupNodes(op);
      case "reorderNode":
        return this.reorderNode(op);
      case "resizePage":
        return this.resizePage(op);
      case "setBleed":
        return this.setBleed(op);
      case "addArtboard":
        return this.addArtboard(op);
      case "updateArtboard":
        return this.updateArtboard(op);
      case "removeArtboard":
        return this.removeArtboard(op);
      case "addVariable": {
        const vName = isPlainObject(op.variable) && typeof op.variable.name === "string" ? op.variable.name : undefined;
        return this.edit(vName ? `Agregar variable {{${vName}}}` : "Agregar variable", [{ type: "addVariable", variable: op.variable as never }]);
      }
      case "setVariable":
        return this.edit(`Cambiar variable {{${op.name}}}`, [{ type: "setVariable", name: op.name, value: op.value as never }]);
      case "bindVariable":
        return this.bindVariable(op);
      case "undo":
        if (!this.history.canUndo()) throw new VectorError("NOTHING_TO_UNDO");
        this.history.undo();
        this.isDirty = true;
        this.ver++;
        return { summary: this.summary() };
      case "redo":
        if (!this.history.canRedo()) throw new VectorError("NOTHING_TO_REDO");
        this.history.redo();
        this.isDirty = true;
        this.ver++;
        return { summary: this.summary() };
      case "historyJump": {
        const steps = this.history.jumpTo(op.index);
        if (steps > 0) {
          this.isDirty = true;
          this.ver++;
        }
        return { summary: this.summary(), cursor: this.history.snapshot().cursor, steps };
      }
      case "undoAiTurn": {
        const count = this.history.aiTurnUndoCount();
        if (count === 0) throw new VectorError("NOTHING_TO_UNDO", "no hay un turno de IA al frente del historial");
        const before = this.history.snapshot().cursor;
        this.history.jumpTo(before - count);
        this.isDirty = true;
        this.ver++;
        return { summary: this.summary(), undone: count, cursor: this.history.snapshot().cursor };
      }
      case "importImage":
        return this.importImage(op);
      case "importPdf":
        return this.importPdf(op);
      case "importSvg":
        return this.importSvg(op);
      case "traceImage":
        return this.traceImage(op);
      case "replaceImageAsset":
        return this.replaceImageAsset(op);
      case "expandOutline":
        return this.expandOutline(op);
      case "pasteNodes":
        return this.pasteNodes(op);
      case "renderPreview":
        return this.renderPreview(op);
      case "export":
        return this.export(op);
    }
  }

  private get doc(): VectorDocument {
    return this.history.doc;
  }

  private summary() {
    return summarizeDocument(this.doc, fontLibraryFor(this.file));
  }

  /**
   * Executes `commands` as one batch = one history entry. Fonts needed by the text nodes in
   * `fontNodeIds` (as they are after the batch) are embedded in the same batch. Bytes enter the
   * session only once the batch succeeded, so a failure changes nothing.
   */
  private async edit(
    label: string,
    commands: Command[],
    opts: { bytes?: Map<string, Uint8Array>; fontNodeIds?: string[]; ids?: string[] } = {},
  ): Promise<EditResult> {
    const newBytes = new Map(opts.bytes);
    let all = commands;
    if (opts.fontNodeIds && opts.fontNodeIds.length > 0) {
      const simulated = applyCommand(this.doc, { type: "batch", label, commands }).doc;
      const texts: SceneNode[] = [];
      const walk = (n: SceneNode): void => {
        if (n.type === "text") texts.push(n);
        else if (n.type === "group") n.children.forEach(walk);
      };
      for (const id of opts.fontNodeIds) {
        const f = findNode(simulated, id);
        if (f) walk(f.node);
      }
      if (texts.length > 0) {
        // Only the touched texts are checked: an unrelated missing font must not block this edit.
        const probe: VectorDocument = {
          ...simulated,
          layers: [{ id: "probe", name: "", visible: true, locked: false, children: texts }],
        };
        const fonts = await ensureFontAssets({ document: probe, assets: this.bytes }, this.deps.systemFonts);
        all = [...commands, ...fonts.commands];
        for (const [id, b] of fonts.assets) newBytes.set(id, b);
      }
    }
    // Garbage collection: assets this edit left without references leave the document in the
    // same history entry (undo brings them back; their bytes stay in `this.bytes`).
    let after = applyCommand(this.doc, { type: "batch", label, commands: all }).doc;
    // Linked isometric views follow every edit here, whoever makes it (the editor or an MCP client).
    const views = syncIsoViewsCommands(this.doc, after);
    if (views.length > 0) {
      all = [...all, ...views];
      after = applyCommand(after, { type: "batch", commands: views }).doc;
    }
    all = [...all, ...unusedAssetCommands(after, this.doc)];
    this.history.execute(
      { type: "batch", label, commands: all },
      {
        label,
        ...(this.activeCtx?.source !== undefined ? { source: this.activeCtx.source } : {}),
        ...(this.activeCtx?.clientName !== undefined ? { clientName: this.activeCtx.clientName } : {}),
        ...(this.activeOpName !== undefined ? { op: this.activeOpName } : {}),
      },
    );
    for (const [id, b] of newBytes) this.bytes.set(id, b);
    this.isDirty = true;
    this.ver++;
    const out: EditResult = { summary: this.summary() };
    if (opts.ids) out.ids = opts.ids;
    return out;
  }

  /** Removes every image/pdf asset nothing references (one undo entry). Fonts are kept. */
  private async pruneAssets(): Promise<EditResult & { removed: string[] }> {
    const cmds = unusedAssetCommands(this.doc);
    if (cmds.length === 0) return { summary: this.summary(), removed: [] };
    const res = await this.edit("pruneAssets", cmds);
    return { ...res, removed: cmds.map((c) => (c as { id: string }).id) };
  }

  /** Parent for a new node: the given one, else the first visible, unlocked layer (a "Capa 1" created in the batch if there is none). */
  private target(parentId: string | undefined): { parentId: string; pre: Command[] } {
    if (parentId !== undefined) return { parentId, pre: [] };
    const first = this.doc.layers.find((l) => l.visible && !l.locked);
    if (first) return { parentId: first.id, pre: [] };
    const layer = createLayer("Capa 1");
    return { parentId: layer.id, pre: [{ type: "createLayer", layer }] };
  }

  /** Rewrites a family that differs from a known one only by case to the exact known spelling. */
  private canonicalFamily(family: string): string {
    const known = [
      ...Object.values(this.doc.assets).flatMap((a) => (a.kind === "font" && a.family ? [a.family] : [])),
      ...this.deps.systemFonts.families(),
    ];
    if (known.includes(family)) return family;
    const lower = family.toLowerCase();
    return known.find((k) => k.toLowerCase() === lower) ?? family;
  }

  private canonicalFont(font: unknown): unknown {
    if (isPlainObject(font) && typeof font.family === "string") {
      return { ...font, family: this.canonicalFamily(font.family) };
    }
    return font;
  }

  // ---------- reads ----------

  private getNode(op: Of<"getNode">): GetNodeResult {
    const found = findNode(this.doc, op.id);
    if (!found) throw new VectorError("NODE_NOT_FOUND", op.id);
    const fonts = fontLibraryFor(this.file);
    const bounds = findSummary(summarizeDocument(this.doc, fonts).layers, op.id)?.bounds ?? null;
    const out: GetNodeResult = { node: found.node, bounds };
    if (found.node.type === "text") {
      const r = findNode(resolveDocument(this.doc, fonts).doc, op.id)?.node;
      if (r?.type === "text") out.resolved = { text: r.content };
    }
    return out;
  }

  // ---------- edits ----------

  private buildNode(input: Partial_): SceneNode {
    const { type, ...partial } = input;
    const mode = this.doc.colorMode;
    if (type === "group" && "children" in partial) {
      throw new VectorError("INVALID_OPERATION", "a group cannot be created with children: use groupNodes");
    }
    if (type === "text" && "font" in partial) partial.font = this.canonicalFont(partial.font);
    if (partial.id === undefined) partial.id = newId();

    // transform/style/font may be partial: merge them over the factory defaults.
    const merge = (defaults: SceneNode): SceneNode => {
      const out: Partial_ = { ...defaults, ...partial };
      for (const k of ["transform", "style", "font"]) {
        const d = (defaults as Partial_)[k];
        const p = partial[k];
        if (isPlainObject(d) && isPlainObject(p)) out[k] = { ...d, ...p };
      }
      return out as SceneNode;
    };
    const asset = (): string => {
      const a = partial.asset;
      if (typeof a !== "string") throw new VectorError("INVALID_OPERATION", `${String(type)} needs an "asset" id`);
      if (!Object.prototype.hasOwnProperty.call(this.doc.assets, a)) throw new CommandError("ASSET_NOT_FOUND", a);
      return a;
    };
    switch (type) {
      case "rect":
        return merge(createRect({}, mode));
      case "ellipse":
        return merge(createEllipse({}, mode));
      case "line":
        return merge(createLine({}, mode));
      case "path":
        return merge(createPath({}, mode));
      case "text":
        return merge(createText({}, mode));
      case "image":
        return merge(createImage(asset(), {}, mode));
      case "reference":
        return merge(createReference(asset(), {}, mode));
      case "group":
        return merge(createGroup([]));
      default:
        throw new VectorError("INVALID_OPERATION", `unknown node type ${String(type)}`);
    }
  }

  private async commands(op: Of<"commands">): Promise<ResultOf<"commands">> {
    const commands = op.commands.map((c) => validateCommand(c));
    const fontNodeIds = new Set<string>();
    const collect = (c: Command): void => {
      if (c.type === "createNode") fontNodeIds.add(c.node.id);
      else if (c.type === "updateNode") fontNodeIds.add(c.id);
      else if (c.type === "batch") c.commands.forEach(collect);
    };
    commands.forEach(collect);
    const r = await this.edit(op.label, commands, { fontNodeIds: [...fontNodeIds] });
    return { ...r, version: this.ver };
  }

  private async createNode(op: Of<"createNode">): Promise<EditResult> {
    if (op.node.type === "text" && "font" in op.node) await this.deps.systemFonts.ready();
    const node = this.buildNode(op.node);
    const { parentId, pre } = this.target(op.parentId);
    const create: Command =
      op.index === undefined ? { type: "createNode", parentId, node } : { type: "createNode", parentId, index: op.index, node };
    return this.edit(labelForCreateNode(node), [...pre, create], { ids: [node.id], fontNodeIds: [node.id] });
  }

  private async updateNode(op: Of<"updateNode">): Promise<EditResult> {
    const found = findNode(this.doc, op.id);
    if (!found) throw new VectorError("NODE_NOT_FOUND", op.id);
    const patch = { ...op.patch };
    if (found.node.type === "text" && "font" in patch) {
      await this.deps.systemFonts.ready();
      // A partial font is completed from the current one before canonicalizing.
      const font = isPlainObject(patch.font) ? { ...found.node.font, ...patch.font } : patch.font;
      patch.font = this.canonicalFont(font);
    }
    return this.edit(labelForNodeAction("Editar", found.node), [{ type: "updateNode", id: op.id, patch }], { fontNodeIds: [op.id] });
  }

  private groupNodes(op: Of<"groupNodes">): Promise<EditResult> {
    const group = groupCommands(this.doc, op.ids, op.clip === undefined ? {} : { clip: op.clip });
    const first = group.type === "batch" ? group.commands[0] : undefined;
    const ids = first?.type === "createNode" ? [first.node.id] : [];
    return this.edit(op.clip ? "Crear máscara de recorte" : "Agrupar", [group], { ids });
  }

  private reorderNode(op: Of<"reorderNode">): Promise<EditResult> {
    const found = findNode(this.doc, op.id);
    if (!found) throw new VectorError("NODE_NOT_FOUND", op.id);
    const parentId = op.parentId ?? found.parent.id;
    return this.edit(labelForNodeAction("Reordenar", found.node), [{ type: "moveNode", id: op.id, parentId, index: op.index }]);
  }

  private async resizePage(op: Of<"resizePage">): Promise<EditResult> {
    const cmds = resizePageAnchorCommands(this.doc, op.width, op.height, op.anchor ?? "nw");
    if (cmds.length === 0) return { summary: this.summary() };
    return this.edit("Tamaño de página", cmds);
  }

  private async addArtboard(op: Of<"addArtboard">): Promise<EditResult> {
    const id = newId();
    const cmds = addArtboardCommands(this.doc, {
      id,
      ...(op.name !== undefined ? { name: op.name } : {}),
      ...(op.x !== undefined ? { x: op.x } : {}),
      ...(op.y !== undefined ? { y: op.y } : {}),
      ...(op.width !== undefined ? { width: op.width } : {}),
      ...(op.height !== undefined ? { height: op.height } : {}),
    });
    return this.edit("Nueva mesa", cmds, { ids: [id] });
  }

  private async updateArtboard(op: Of<"updateArtboard">): Promise<EditResult> {
    const a = this.doc.artboards.find((x) => x.id === op.id);
    if (!a) throw new VectorError("ARTBOARD_NOT_FOUND", op.id);
    const moves = (op.x !== undefined && op.x !== a.x) || (op.y !== undefined && op.y !== a.y);
    if (moves && a.id === this.doc.artboards[0]!.id) {
      throw new VectorError("INVALID_OPERATION", "la primera mesa es la página y queda fija en (0, 0)");
    }
    const patch: { name?: string; width?: number; height?: number } = {};
    if (op.name !== undefined && op.name !== a.name) patch.name = op.name;
    if (op.width !== undefined && op.width !== a.width) patch.width = op.width;
    if (op.height !== undefined && op.height !== a.height) patch.height = op.height;
    const cmds: Command[] = Object.keys(patch).length > 0 ? [{ type: "updateArtboard", id: a.id, patch }] : [];
    if (moves) {
      const resolved = resolveDocument(this.doc, fontLibraryFor(this.file));
      const measureText = (n: TextNode): Box =>
        resolved.layouts.get(n.id)?.bounds ?? { x: 0, y: 0, width: n.width, height: n.height };
      cmds.push(
        ...moveArtboardCommands(this.doc, a.id, op.x ?? a.x, op.y ?? a.y, {
          withContent: op.withContent !== false,
          measureText,
        }),
      );
    }
    if (cmds.length === 0) return { summary: this.summary() };
    return this.edit(moves ? "Mover mesa" : "Mesa de trabajo", cmds);
  }

  private async removeArtboard(op: Of<"removeArtboard">): Promise<EditResult> {
    if (!this.doc.artboards.some((x) => x.id === op.id)) throw new VectorError("ARTBOARD_NOT_FOUND", op.id);
    const cmds = removeArtboardCommands(this.doc, op.id);
    if (cmds.length === 0) throw new VectorError("INVALID_OPERATION", "no se puede eliminar la única mesa del documento");
    return this.edit("Eliminar mesa", cmds);
  }

  private async setBleed(op: Of<"setBleed">): Promise<EditResult> {
    const cur = this.doc.bleed;
    const same =
      op.bleed === null
        ? cur === undefined
        : cur !== undefined && cur.top === op.bleed.top && cur.right === op.bleed.right && cur.bottom === op.bleed.bottom && cur.left === op.bleed.left;
    if (same) return { summary: this.summary() };
    return this.edit("Sangrado", [{ type: "updateDocument", patch: { bleed: op.bleed } }]);
  }

  private bindVariable(op: Of<"bindVariable">): Promise<EditResult> {
    const found = findNode(this.doc, op.id);
    if (!found) throw new VectorError("NODE_NOT_FOUND", op.id);
    if (!this.doc.variables.some((v) => v.name === op.variable)) throw new CommandError("VARIABLE_NOT_FOUND", op.variable);
    const bindings = [
      ...found.node.bindings.filter((b) => b.property !== op.property),
      { property: op.property, variable: op.variable },
    ];
    return this.edit(`Vincular {{${op.variable}}}`, [{ type: "updateNode", id: op.id, patch: { bindings } }]);
  }

  // ---------- imports ----------

  private async read(path: string): Promise<Uint8Array> {
    try {
      return await this.deps.readFile(path);
    } catch (e) {
      throw new VectorError("FILE_NOT_FOUND", `${path}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  private async importImage(op: Of<"importImage">): Promise<EditResult> {
    const bytes = await this.read(op.imagePath);
    const { mime, ext } = sniffImage(bytes);
    let px: { width: number; height: number };
    try {
      px = await imageSize(bytes);
    } catch (e) {
      throw new VectorError("INVALID_IMAGE", e instanceof VectorError ? e.detail : "cannot decode image");
    }
    const id = newId();
    const asset: Asset = {
      id,
      kind: "image",
      mime,
      path: `assets/${id}.${ext}`,
      name: basename(op.imagePath),
      width: px.width,
      height: px.height,
    };
    const width = op.width ?? Math.min((px.width * MM_PER_INCH) / IMPORT_DPI, op.maxWidth ?? Infinity);
    const height = px.width > 0 ? (width * px.height) / px.width : 0;
    const x = op.center ? op.center.x - width / 2 : (op.x ?? 0);
    const y = op.center ? op.center.y - height / 2 : (op.y ?? 0);
    const node = createImage(
      id,
      {
        name: asset.name,
        width,
        height,
        transform: { x, y, rotation: 0, scaleX: 1, scaleY: 1 },
      },
      this.doc.colorMode,
    );
    if (op.node === false) {
      const r = await this.edit(op.label ?? op.op, [{ type: "addAsset", asset }], { bytes: new Map([[id, bytes]]) });
      return { ...r, assetId: id };
    }
    const { parentId, pre } = this.target(op.parentId);
    const r = await this.edit(
      op.label ?? op.op,
      [...pre, { type: "addAsset", asset }, { type: "createNode", parentId, node }],
      { bytes: new Map([[id, bytes]]), ids: [node.id] },
    );
    return { ...r, assetId: id };
  }

  private async pasteNodes(op: Of<"pasteNodes">): Promise<ResultOf<"pasteNodes">> {
    if (op.nodes.length === 0) throw new VectorError("INVALID_OPERATION", "pasteNodes needs at least one node");
    const plan = await planPaste(this.doc, this.bytes, op.nodes, op.assets);
    const { parentId, pre } = this.target(op.parentId);
    const creates = plan.nodes.map((node, i): Command => {
      const at = op.index === undefined ? {} : { index: op.index + i };
      return { type: "createNode", parentId, ...at, node };
    });
    const ids = plan.nodes.map((n) => n.id);
    const r = await this.edit(op.label, [...pre, ...plan.commands, ...creates], {
      bytes: plan.bytes,
      ids,
      fontNodeIds: ids,
    });
    return { ...r, assetMap: plan.assetMap };
  }

  private async importPdf(op: Of<"importPdf">): Promise<EditResult> {
    const bytes =
      op.pdfData !== undefined ? new Uint8Array(Buffer.from(op.pdfData, "base64")) : await this.read(op.pdfPath!);
    const name = basename(op.pdfData !== undefined ? (op.fileName ?? "referencia.pdf") : op.pdfPath!);
    const { pdfInfo } = await import("./pdf/pdf");
    const info = await pdfInfo(bytes);
    const page = op.page ?? 1;
    const size = info.pages[page - 1];
    if (page < 1 || !size) throw new VectorError("PAGE_OUT_OF_RANGE", `page ${page} of ${info.pageCount}`);
    const id = newId();
    const asset: Asset = {
      id,
      kind: "pdf",
      mime: "application/pdf",
      path: `assets/${id}.pdf`,
      name,
    };
    const x = op.center ? op.center.x - size.width / 2 : 0;
    const y = op.center ? op.center.y - size.height / 2 : 0;
    const node = createReference(
      id,
      {
        name: asset.name,
        page,
        width: size.width,
        height: size.height,
        transform: { x, y, rotation: 0, scaleX: 1, scaleY: 1 },
        locked: true,
        opacity: 0.5,
      },
      this.doc.colorMode,
    );
    const { parentId, pre } = this.target(op.parentId);
    return this.edit(
      op.label ?? op.op,
      [...pre, { type: "addAsset", asset }, { type: "createNode", parentId, node }],
      { bytes: new Map([[id, bytes]]), ids: [node.id] },
    );
  }

  private async importSvg(op: Of<"importSvg">): Promise<EditResult> {
    const rawBytes =
      op.svgData !== undefined ? new Uint8Array(Buffer.from(op.svgData, "base64")) : await this.read(op.svgPath!);
    const name = basename(op.svgData !== undefined ? (op.fileName ?? "grafico.svg") : op.svgPath!).replace(/\.svg$/i, "");
    const svgText = Buffer.from(rawBytes).toString("utf8");
    const imported = importSvgToNodes(svgText, {
      colorMode: this.doc.colorMode,
      name,
      ...(op.center !== undefined ? { center: op.center } : {}),
      ...(op.maxWidth !== undefined ? { maxWidth: op.maxWidth } : {}),
    });
    if (imported.nodes.length === 0) {
      throw new VectorError("INVALID_SVG", "el archivo SVG no contiene objetos vectoriales reconocibles");
    }
    const { parentId, pre } = this.target(op.parentId);
    const createCmds: Command[] = imported.nodes.map((node) => ({ type: "createNode", parentId, node }));
    return this.edit(op.label ?? "Importar SVG", [...pre, ...createCmds], {
      ids: imported.nodes.map((n) => n.id),
    });
  }

  // ---------- render and export ----------

  private async renderPreview(op: Of<"renderPreview">): Promise<ResultOf<"renderPreview">> {
    const { renderPng } = await import("./render/png");
    const r = await renderPng(this.file, {
      dpi: op.dpi ?? 96,
      includeReferences: op.includeReferences ?? true,
      maxPx: 4096,
      ...(op.nodeId !== undefined ? { nodeId: op.nodeId } : {}),
    });
    return { png: Buffer.from(r.png).toString("base64"), width: r.width, height: r.height, dpi: r.dpi };
  }

  /**
   * Embeds every font the document needs that is not embedded yet, silently (no undo entry and
   * without marking a clean document dirty). NOT serialized with apply(): callers must hold the
   * Workspace's lock for this document's path.
   */
  async embedFontsUnlocked(): Promise<void> {
    const { commands, assets } = await ensureFontAssets(this.file, this.deps.systemFonts);
    if (commands.length === 0) return;
    this.history.applySilent({ type: "batch", label: "embedFonts", commands });
    for (const [id, b] of assets) this.bytes.set(id, b);
    this.ver++;
  }

  private async export(op: Of<"export">): Promise<ResultOf<"export">> {
    const fs = this.deps.fs ?? nodeFsFacade;
    const dir = dirname(op.outPath);
    try {
      if (!(await fs.stat(dir)).isDirectory()) throw new Error("not a directory");
    } catch (e) {
      throw new VectorError("EXPORT_FAILED", `${dir}: ${e instanceof Error ? e.message : String(e)}`);
    }
    await this.embedFontsUnlocked();
    let result: { out: Uint8Array; dpi?: number };
    try {
      result = await this.render(op);
    } catch (e) {
      if (e instanceof VectorError || e instanceof ExportError) throw e;
      throw new VectorError("EXPORT_FAILED", e instanceof Error ? e.message : String(e));
    }
    const { out, dpi } = result;
    try {
      await writeAtomic(fs, op.outPath, out, uniqueTmp(op.outPath));
    } catch (e) {
      throw new VectorError("WRITE_FAILED", `${op.outPath}: ${e instanceof Error ? e.message : String(e)}`);
    }
    return dpi === undefined ? { outPath: op.outPath, bytes: out.byteLength } : { outPath: op.outPath, bytes: out.byteLength, dpi };
  }

  private async render(op: Of<"export">): Promise<{ out: Uint8Array; dpi?: number }> {
    const file = this.file;
    const includeReferences = op.includeReferences ?? false;
    let out: Uint8Array;
    switch (op.format) {
      case "pdf": {
        const [{ buildEffectRasters }, { resolvePdfExportOptions }] = await Promise.all([
          import("./render/effects-raster"),
          import("./pdf/icc"),
        ]);
        const effectRasters = await buildEffectRasters(file, { dpi: 300, includeReferences, mode: "all" });
        out = await exportPdf(file.document, {
          assets: file.assets,
          fonts: fontLibraryFor(file),
          includeReferences,
          ...(op.includeBleed ? { includeBleed: true } : {}),
          ...(op.cropMarks ? { cropMarks: true } : {}),
          ...(op.artboards ? { artboards: op.artboards } : {}),
          ...(effectRasters ? { effectRasters } : {}),
          pdf: resolvePdfExportOptions(op.pdfStandard, op.colorProfile, op.convertImagesToCmyk),
        });
        break;
      }
      case "svg": {
        const { buildEffectRasters } = await import("./render/effects-raster");
        const effectRasters = await buildEffectRasters(file, { dpi: 300, includeReferences, mode: "outline-only" });
        out = new TextEncoder().encode(
          exportSvg(file.document, {
            assets: file.assets,
            fonts: fontLibraryFor(file),
            includeReferences,
            ...(op.includeBleed ? { includeBleed: true } : {}),
            ...(op.artboards ? { artboards: op.artboards.slice(0, 1) } : {}),
            ...(effectRasters ? { effectRasters } : {}),
          }),
        );
        break;
      }
      case "png": {
        const requested = op.dpi ?? 300;
        const wanted = op.artboards?.[0];
        const artboard = wanted === undefined ? undefined : file.document.artboards.find((a) => a.id === wanted);
        if (wanted !== undefined && !artboard) throw new VectorError("ARTBOARD_NOT_FOUND", wanted);
        const { width, height } = artboard ?? file.document.page;
        const pxW = (width * requested) / MM_PER_INCH;
        const pxH = (height * requested) / MM_PER_INCH;
        const maxDpiBySide = (EXPORT_MAX_PX * MM_PER_INCH) / Math.max(width, height);
        const maxDpiByArea = Math.sqrt((EXPORT_MAX_PIXELS * MM_PER_INCH * MM_PER_INCH) / (width * height));
        const tooBig = () => {
          const maxDpi = Math.floor(Math.min(maxDpiBySide, maxDpiByArea));
          return new VectorError(
            "EXPORT_FAILED",
            `png at ${requested} dpi is too large: this page allows at most ${maxDpi} dpi (limited to ${EXPORT_MAX_PX} px per side and 64 MP)`,
          );
        };
        // Checked up front so an oversized page is not rendered at all; renderPng's dpi is the final word.
        if (Math.max(pxW, pxH) > EXPORT_MAX_PX + 0.5 || pxW * pxH > EXPORT_MAX_PIXELS + 0.5) throw tooBig();
        const { renderPng } = await import("./render/png");
        const r = await renderPng(file, {
          dpi: requested,
          includeReferences,
          maxPx: EXPORT_MAX_PX,
          ...(artboard ? { artboardId: artboard.id } : {}),
        });
        if (r.dpi < requested - 0.01) throw tooBig();
        return { out: r.png, dpi: r.dpi };
      }
    }
    return { out };
  }

  private async traceImage(op: Of<"traceImage">): Promise<TraceImageResult> {
    const found = findNode(this.doc, op.nodeId);
    if (!found) throw new VectorError("NODE_NOT_FOUND", op.nodeId);
    if (found.node.type !== "image") {
      throw new VectorError("INVALID_OPERATION", `el nodo "${op.nodeId}" no es una imagen (es ${found.node.type})`);
    }
    const image = found.node;
    const bytes = this.bytes.get(image.asset);
    if (!bytes) throw new VectorError("INVALID_IMAGE", `faltan los bytes del asset "${image.asset}"`);

    const assetName = this.doc.assets[image.asset]?.name;
    const resolved = resolveTraceOptions(op.options);
    const { traceImageBytes } = await import("./trace/vtracer");
    const built = await traceImageBytes(bytes, image, this.doc.colorMode, op.options, {
      ...(image.name ?? assetName ? { baseName: image.name ?? assetName } : {}),
    });

    const cmds: Command[] = [
      { type: "createNode", parentId: found.parent.id, index: found.index + 1, node: built.group },
    ];
    if (resolved.sourceAction === "hide") {
      cmds.push({ type: "updateNode", id: image.id, patch: { visible: false } });
    } else if (resolved.sourceAction === "delete") {
      cmds.push({ type: "deleteNode", id: image.id });
    }

    const res = await this.edit(op.label ?? "Calco de imagen", cmds, { ids: [built.group.id] });
    return { ...res, groupId: built.group.id, stats: built.stats };
  }

  private async replaceImageAsset(op: Of<"replaceImageAsset">): Promise<EditResult> {
    const found = findNode(this.doc, op.nodeId);
    if (!found) throw new VectorError("NODE_NOT_FOUND", op.nodeId);
    if (found.node.type !== "image") {
      throw new VectorError("INVALID_OPERATION", `el nodo "${op.nodeId}" no es una imagen (es ${found.node.type})`);
    }
    const image = found.node;
    const bytes = new Uint8Array(Buffer.from(op.imageData, "base64"));
    if (bytes.byteLength === 0 || bytes.byteLength > 45 * 1024 * 1024) {
      throw new VectorError("INVALID_IMAGE", "imagen vacía o excede el límite de 45 MB");
    }
    const { mime, ext } = sniffImage(bytes);
    let px: { width: number; height: number };
    try {
      px = await imageSize(bytes);
    } catch (e) {
      throw new VectorError("INVALID_IMAGE", e instanceof VectorError ? e.detail : "cannot decode image");
    }

    const oldAsset = this.doc.assets[image.asset];
    const base = (op.fileName ?? oldAsset?.name ?? image.name ?? "imagen").replace(/\.(png|jpe?g|webp)$/i, "");
    const assetId = newId();
    const asset: Asset = {
      id: assetId,
      kind: "image",
      mime,
      path: `assets/${assetId}.${ext}`,
      name: `${base}.${ext}`,
      width: px.width,
      height: px.height,
    };

    let width = image.width;
    let height = image.height;
    let transform = { ...image.transform };
    if (op.crop) {
      const m = fromTransform(image.transform);
      const origin = applyToPoint(m, { x: op.crop.x * image.width, y: op.crop.y * image.height });
      width = op.crop.width * image.width;
      height = op.crop.height * image.height;
      transform = { ...transform, x: origin.x, y: origin.y };
    }

    const cmds: Command[] = [{ type: "addAsset", asset }];
    let ids: string[];
    if (op.sourceAction === "replace") {
      cmds.push({ type: "updateNode", id: image.id, patch: { asset: assetId, width, height, transform } });
      ids = [image.id];
    } else {
      const nextNode = createImage(
        assetId,
        {
          name: `${image.name ?? base} (sin fondo)`,
          width,
          height,
          transform,
          opacity: image.opacity,
          fit: image.fit,
          ...(image.effects ? { effects: image.effects } : {}),
        },
        this.doc.colorMode,
      );
      cmds.push({ type: "createNode", parentId: found.parent.id, index: found.index + 1, node: nextNode });
      if (op.sourceAction === "hideOriginal") {
        cmds.push({ type: "updateNode", id: image.id, patch: { visible: false } });
      }
      ids = [nextNode.id];
    }

    const r = await this.edit(op.label ?? "Quitar fondo", cmds, {
      bytes: new Map([[assetId, bytes]]),
      ids,
    });
    return { ...r, assetId };
  }

  private async expandOutline(op: Of<"expandOutline">): Promise<ExpandOutlineResult> {
    const found = findNode(this.doc, op.nodeId);
    if (!found) throw new VectorError("NODE_NOT_FOUND", op.nodeId);
    const node = found.node;
    const outline = op.outline ?? node.effects?.outline;
    if (!outline) {
      throw new VectorError("INVALID_OPERATION", `el nodo "${op.nodeId}" no tiene efecto de borde para expandir`);
    }

    const { buildExpandedOutlinePath } = await import("./render/expand-outline");
    const pathNode = await buildExpandedOutlinePath(this.file, op.nodeId, outline);
    const cmds: Command[] = [
      { type: "createNode", parentId: found.parent.id, index: found.index, node: pathNode },
    ];
    if (node.effects?.outline !== undefined) {
      const rest = { ...node.effects };
      delete rest.outline;
      cmds.push({ type: "updateNode", id: node.id, patch: { effects: cleanEffects(rest) } });
    }

    const res = await this.edit(op.label ?? "Expandir contorno a trazado", cmds, { ids: [pathNode.id] });
    return { ...res, pathId: pathNode.id };
  }
}
