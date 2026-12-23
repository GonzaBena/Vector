import { isAbsolute, resolve } from "node:path";
import { z } from "zod";
import { isDiskVctPath, isDocPath, isUntitledPath } from "./paths";
import {
  BindingPropertySchema,
  BleedSchema,
  OutlineEffectSchema,
  PAGE_ANCHORS,
  PointSchema,
  ColorModeSchema,
  CommandError,
  ExportError,
  TraceOptionsSchema,
  VctError,
  type Box,
  type DocumentSummary,
  type HistorySnapshot,
  type SceneNode,
  type TraceStats,
  type VectorDocument,
} from "@vector/core";

export type VectorErrorCode =
  | "INVALID_PATH"
  | "INVALID_OPERATION"
  | "INVALID_COMMAND"
  | "NODE_NOT_FOUND"
  | "ARTBOARD_NOT_FOUND"
  | "FILE_NOT_FOUND"
  | "FILE_EXISTS"
  | "FILE_CHANGED"
  | "FILE_LOCKED"
  | "NOT_OPEN"
  | "INVALID_VCT"
  | "INVALID_IMAGE"
  | "INVALID_PDF"
  | "INVALID_SVG"
  | "PAGE_OUT_OF_RANGE"
  | "FONT_NOT_FOUND"
  | "NOTHING_TO_UNDO"
  | "NOTHING_TO_REDO"
  | "EDITOR_UNAVAILABLE"
  | "HUB_UNAVAILABLE"
  | "HUB_UNKNOWN"
  | "EXPORT_FAILED"
  | "INVALID_DPI"
  | "RECOVERY_AVAILABLE"
  | "WRITE_FAILED"
  | "BUSY";

export class VectorError extends Error {
  readonly code: VectorErrorCode;
  readonly detail: string | undefined;

  constructor(code: VectorErrorCode, detail?: string) {
    super(detail === undefined ? code : `${code}: ${detail}`);
    this.name = "VectorError";
    this.code = code;
    this.detail = detail;
  }
}

// ---------- errors from core ----------

const MAX_DETAIL = 300;

/** Zod dumps its issues as JSON: turn that into `path: message` lines, capped at ~300 chars. */
export function condenseDetail(detail: string): string {
  let out = detail;
  const trimmed = detail.trim();
  if (trimmed.startsWith("[")) {
    try {
      const issues = JSON.parse(trimmed) as unknown;
      if (Array.isArray(issues) && issues.length > 0) {
        out = issues
          .map((i: { path?: unknown; message?: unknown }) => {
            const path = Array.isArray(i.path) && i.path.length > 0 ? i.path.map(String).join(".") : "(root)";
            return `${path}: ${typeof i.message === "string" ? i.message : "invalid"}`;
          })
          .join("\n");
      }
    } catch {
      // not JSON: keep as is
    }
  } else {
    // "CODE: [...json...]" (a core error message) — condense the JSON tail.
    const m = /^([A-Z_]+): (\[[\s\S]*\])$/.exec(trimmed);
    if (m) out = `${m[1]}: ${condenseDetail(m[2]!)}`;
  }
  return out.length > MAX_DETAIL ? `${out.slice(0, MAX_DETAIL - 1)}…` : out;
}

function withCode(code: string, detail: string | undefined): string {
  return detail === undefined ? code : `${code}: ${condenseDetail(detail)}`;
}

/** Maps any thrown value to a VectorError (see the code table in the plan). */
export function toVectorError(e: unknown): VectorError {
  if (e instanceof VectorError) return e;
  if (e instanceof CommandError) {
    if (e.code === "NODE_NOT_FOUND") return new VectorError("NODE_NOT_FOUND", e.detail);
    if (e.code === "ARTBOARD_NOT_FOUND") return new VectorError("ARTBOARD_NOT_FOUND", e.detail);
    return new VectorError("INVALID_COMMAND", withCode(e.code, e.detail));
  }
  if (e instanceof VctError) return new VectorError("INVALID_VCT", withCode(e.code, e.detail));
  if (e instanceof ExportError) {
    if (e.code === "MISSING_FONT") return new VectorError("FONT_NOT_FOUND", e.detail);
    if (e.code === "INVALID_ARTBOARD") return new VectorError("ARTBOARD_NOT_FOUND", e.detail);
    return new VectorError("EXPORT_FAILED", withCode(e.code, e.detail));
  }
  const message = e instanceof Error ? e.message : String(e);
  return new VectorError("INVALID_OPERATION", condenseDetail(message));
}

// ---------- operations ----------

const PATH_KEYS = new Set(["path", "templatePath", "saveAs", "outPath", "imagePath", "pdfPath", "svgPath"]);
const PATH_ISSUE = "must be an absolute path";

const absolutePath = z.string().refine((p) => isAbsolute(p), { message: PATH_ISSUE });
const diskVctPath = z.string().refine((p) => isDiskVctPath(p), {
  message: `${PATH_ISSUE} ending in .vct or .vctt`,
});
const docPath = z.string().refine((p) => isDocPath(p), {
  message: `${PATH_ISSUE} ending in .vct or .vctt (or untitled:<id>)`,
});

const id = z.string().min(1);
const int = z.number().int();
const nodeTypes = ["group", "rect", "ellipse", "line", "path", "text", "image", "reference"] as const;

export const PastedAssetSchema = z.strictObject({
  id,
  kind: z.enum(["image", "pdf"]),
  mime: z.string(),
  name: z.string(),
  width: z.number().optional(),
  height: z.number().optional(),
  /** base64 */
  data: z.string(),
});

const op = <K extends string, S extends z.ZodRawShape>(name: K, shape: S) =>
  z.strictObject({ op: z.literal(name), path: docPath, ...shape });
const diskOp = <K extends string, S extends z.ZodRawShape>(name: K, shape: S) =>
  z.strictObject({ op: z.literal(name), path: diskVctPath, ...shape });

export const FileOperationSchema = [
  op("create", {
    name: z.string(),
    width: z.number().positive(),
    height: z.number().positive(),
    colorMode: z.enum(ColorModeSchema.options),
    bleed: BleedSchema.optional(),
    /** Several equal artboards laid out in rows (default: one). */
    artboards: z
      .strictObject({
        count: z.number().int().min(1).max(64),
        columns: z.number().int().min(1).max(64).optional(),
        gap: z.number().finite().min(0).optional(),
      })
      .optional(),
  }),
  /**
   * Opens a `.vct`. `recover` decides what happens to unsaved changes left by a crash (a
   * `<path>.autosave` at least as new as the file):
   * - omitted: if such an autosave exists, fails with RECOVERY_AVAILABLE and opens nothing;
   *   otherwise opens normally (`recoveredAvailable: false`).
   * - `true`: opens the autosave's content, marked unsaved (`recoveredAvailable: true`).
   * - `false`: moves the autosave to `<path>.autosave.discarded` (recoverable by hand) and opens the
   *   file on disk (`recoveredAvailable: true`: one existed and was discarded).
   * Without such an autosave, `true` and `false` open normally (`recoveredAvailable: false`).
   * Opening a path that is already open returns its current state (unsaved edits kept).
   */
  diskOp("open", { recover: z.boolean().optional() }),
  op("newFromTemplate", { templatePath: diskVctPath, name: z.string().optional() }),
  /**
   * Saves to `path` (or to `saveAs`, re-keying the session). Fails with FILE_CHANGED when `path`
   * changed on disk since it was loaded or last saved (another process saved it) unless `force`.
   * A `saveAs` target that exists on disk fails with FILE_EXISTS unless `overwrite` (its
   * autosave then moves to `.discarded`).
   */
  op("save", {
    saveAs: diskVctPath.optional(),
    force: z.boolean().optional(),
    overwrite: z.boolean().optional(),
    copy: z.boolean().optional(),
  }),
  /** `discard: true` moves `<path>.autosave` to `.discarded` after closing (the unsaved changes are dropped on purpose). */
  op("close", { discard: z.boolean().optional() }),
] as const;

export const EditorContextOperationSchema = [
  z.strictObject({ op: z.literal("getActiveDocument") }),
  z.strictObject({ op: z.literal("getSelection"), path: docPath.optional() }),
  z.strictObject({
    op: z.literal("setSelection"),
    path: docPath.optional(),
    ids: z.array(id),
    scope: id.nullable().optional(),
  }),
] as const;

export const ReadOperationSchema = [op("summary", {}), op("getNode", { id }), op("state", {})] as const;

export const EditOperationSchema = [
  op("createNode", {
    parentId: id.optional(),
    index: int.optional(),
    node: z.looseObject({ type: z.enum(nodeTypes) }),
  }),
  op("updateNode", { id, patch: z.record(z.string(), z.unknown()) }),
  op("deleteNode", { id }),
  op("pruneAssets", {}),
  op("groupNodes", { ids: z.array(id).min(1), clip: z.boolean().optional() }),
  op("reorderNode", { id, parentId: id.optional(), index: int.nonnegative() }),
  op("resizePage", {
    width: z.number().finite().positive(),
    height: z.number().finite().positive(),
    anchor: z.enum(PAGE_ANCHORS).optional(),
  }),
  /** Sets the document bleed (mm per side); `null` removes it. */
  op("setBleed", { bleed: BleedSchema.nullable() }),
  /** Adds an artboard (default: a page-sized one to the right of the rest). */
  op("addArtboard", {
    name: z.string().min(1).optional(),
    x: z.number().finite().optional(),
    y: z.number().finite().optional(),
    width: z.number().finite().positive().optional(),
    height: z.number().finite().positive().optional(),
  }),
  /** Renames, resizes or moves an artboard; a move carries the artwork centered on it unless `withContent` is false. */
  op("updateArtboard", {
    id,
    name: z.string().min(1).optional(),
    x: z.number().finite().optional(),
    y: z.number().finite().optional(),
    width: z.number().finite().positive().optional(),
    height: z.number().finite().positive().optional(),
    withContent: z.boolean().optional(),
  }),
  op("removeArtboard", { id }),
  op("addVariable", { variable: z.record(z.string(), z.unknown()) }),
  op("setVariable", {
    name: z.string(),
    value: z.unknown().refine((v) => v !== undefined, { message: "value is required" }),
  }),
  op("bindVariable", { id, property: z.enum(BindingPropertySchema.options), variable: z.string() }),
  op("undo", {}),
  op("redo", {}),
  op("historyJump", { index: int.nonnegative() }),
  op("undoAiTurn", {}),
  /** A list of core commands run as one batch (one undo step); fonts of the texts they create or patch are embedded. */
  op("commands", { commands: z.array(z.unknown()).min(1), label: z.string().min(1).max(80) }),
  op("importImage", {
    imagePath: absolutePath,
    parentId: id.optional(),
    x: z.number().optional(),
    y: z.number().optional(),
    /** The node's center lands here (mm); wins over `x`/`y`. */
    center: PointSchema.optional(),
    width: z.number().positive().optional(),
    /** Caps the default (300 dpi) width, in mm; an explicit `width` is not capped. */
    maxWidth: z.number().positive().optional(),
    /** `false` only adds the asset (no node); the result carries `assetId`. */
    node: z.boolean().optional(),
    /** The history entry's label; the operation's name by default. */
    label: z.string().min(1).max(80).optional(),
  }),
  /**
   * Pastes nodes (e.g. from another document) as one history entry. Nodes whose ids exist here come
   * in with new ids; `assets` carry the bytes (base64) of the images/PDFs they use: same id and same
   * bytes is reused, otherwise the asset is added (new id if taken) and the nodes are rewritten.
   */
  op("pasteNodes", {
    parentId: id.optional(),
    index: int.optional(),
    nodes: z.array(z.unknown()),
    assets: z.array(PastedAssetSchema).default([]),
    label: z.string().min(1).max(80),
  }),
  op("importPdf", {
    pdfPath: absolutePath.optional(),
    pdfData: z.string().min(1).optional(),
    fileName: z.string().min(1).optional(),
    page: int.optional(),
    parentId: id.optional(),
    center: PointSchema.optional(),
    label: z.string().min(1).max(80).optional(),
  }),
  op("importSvg", {
    svgPath: absolutePath.optional(),
    svgData: z.string().min(1).optional(),
    fileName: z.string().min(1).optional(),
    parentId: id.optional(),
    center: PointSchema.optional(),
    maxWidth: z.number().positive().optional(),
    label: z.string().min(1).max(80).optional(),
  }),
  op("traceImage", {
    nodeId: id,
    options: TraceOptionsSchema.optional(),
    label: z.string().min(1).max(80).optional(),
  }),
  op("replaceImageAsset", {
    nodeId: id,
    imageData: z.string().min(1),
    fileName: z.string().min(1).optional(),
    sourceAction: z.enum(["replace", "duplicateAbove", "hideOriginal"]).default("replace"),
    crop: z
      .object({
        x: z.number().min(0).max(1),
        y: z.number().min(0).max(1),
        width: z.number().positive().max(1),
        height: z.number().positive().max(1),
      })
      .optional(),
    label: z.string().min(1).max(80).optional(),
  }),
  op("expandOutline", {
    nodeId: id,
    outline: OutlineEffectSchema.optional(),
    label: z.string().min(1).max(80).optional(),
  }),
] as const;

export const RenderOperationSchema = [
  op("renderPreview", { nodeId: id.optional(), dpi: z.number().optional(), includeReferences: z.boolean().optional() }),
  op("export", {
    format: z.enum(["pdf", "svg", "png"]),
    outPath: absolutePath,
    dpi: z.number().optional(),
    includeReferences: z.boolean().optional(),
    pdfStandard: z.enum(["pdf-x4", "standard"]).optional(),
    colorProfile: z.enum(["swop-v2", "us-swop-v2", "fogra39", "srgb"]).optional(),
    convertImagesToCmyk: z.boolean().optional(),
    /** pdf and svg: extend the output past the page by the document bleed (png exports the page only). */
    includeBleed: z.boolean().optional(),
    /** pdf only, with includeBleed: crop marks outside the bleed. */
    cropMarks: z.boolean().optional(),
    /**
     * Artboards to export, by id. pdf: those pages in document order (default: all of them);
     * svg and png: a single id (default: the first artboard, the page).
     */
    artboards: z.array(id).min(1).optional(),
  }),
] as const;

export const OperationSchema = z.discriminatedUnion("op", [
  ...EditorContextOperationSchema,
  ...FileOperationSchema,
  ...ReadOperationSchema,
  ...EditOperationSchema,
  ...RenderOperationSchema,
]);

type Infer<T extends readonly z.ZodType[]> = z.infer<T[number]>;
export type Operation = z.infer<typeof OperationSchema>;
export type EditorContextOperation = Infer<typeof EditorContextOperationSchema>;
export type FileOperation = Infer<typeof FileOperationSchema>;
export type ReadOperation = Infer<typeof ReadOperationSchema>;
export type EditOperation = Infer<typeof EditOperationSchema>;
export type RenderOperation = Infer<typeof RenderOperationSchema>;
/** What a DocumentSession executes (file and editor-context operations belong to the Workspace). */
export type SessionOperation = EditOperation | ReadOperation | RenderOperation;
export type OperationName = Operation["op"];

/** Raises INVALID_PATH for path problems and INVALID_OPERATION for anything else. */
export function parseOperation(input: unknown): Operation {
  const r = OperationSchema.safeParse(input);
  if (r.success) {
    // Normalize so "/a/./b.vct" and "/a/b.vct" are the same document; keep `untitled:<id>` keys intact.
    const out: Record<string, unknown> = { ...r.data };
    for (const k of PATH_KEYS) {
      const val = out[k];
      if (typeof val === "string" && !isUntitledPath(val)) out[k] = resolve(val);
    }
    const parsed = out as Operation;
    if (parsed.op === "export") checkOutPath(parsed.outPath, parsed.format);
    if (parsed.op === "save" && parsed.copy === true && parsed.saveAs === undefined) {
      throwError("INVALID_OPERATION", "save with copy:true requires saveAs");
    }
    if (parsed.op === "importPdf" && (parsed.pdfPath === undefined) === (parsed.pdfData === undefined)) {
      throwError("INVALID_OPERATION", "importPdf requires exactly one of pdfPath or pdfData");
    }
    if (parsed.op === "importSvg" && (parsed.svgPath === undefined) === (parsed.svgData === undefined)) {
      throwError("INVALID_OPERATION", "importSvg requires exactly one of svgPath or svgData");
    }
    return parsed;
  }
  const issues = r.error.issues;
  const pathIssue = issues.find((i) => {
    const last = i.path.at(-1);
    return typeof last === "string" && PATH_KEYS.has(last) && i.message.startsWith(PATH_ISSUE);
  });
  if (pathIssue) return throwError("INVALID_PATH", `${String(pathIssue.path.at(-1))}: ${pathIssue.message}`);
  return throwError(
    "INVALID_OPERATION",
    condenseDetail(JSON.stringify(issues.map((i) => ({ path: i.path, message: i.message })))),
  );
}

/** Endings an export must never write over: documents, their autosaves, locks and temporary files. */
const PROTECTED_SUFFIXES = [".vct", ".vctt", ".autosave", ".discarded", ".lock", ".tmp"];

/**
 * An export writes `outPath` blindly, so it must not be a document (possibly open in the editor),
 * an autosave (unsaved work) or a tmp; and its extension must match `format`.
 */
function checkOutPath(outPath: string, format: "pdf" | "svg" | "png"): void {
  const lower = outPath.toLowerCase();
  const bad = PROTECTED_SUFFIXES.find((s) => lower.endsWith(s));
  if (bad !== undefined) {
    throwError(
      "INVALID_PATH",
      `outPath: no puede terminar en ${bad} (se pisaría un documento o sus datos de recuperación) / must not end in ${bad}`,
    );
  }
  const ext = `.${format}`;
  if (!lower.endsWith(ext)) {
    throwError("INVALID_PATH", `outPath: para format "${format}" debe terminar en ${ext} / must end in ${ext}`);
  }
}

function throwError(code: VectorErrorCode, detail: string): never {
  throw new VectorError(code, detail);
}

// ---------- results ----------

/**
 * `warning` is set when the operation changed the document and the last autosave could not be written
 * (the changes are in memory only until the next successful save or autosave). Autosaves are written
 * a moment after the edit: the `autosaved` event tells how each one went.
 */
export type Warned = { warning?: string };
export type EditResult = { ids?: string[]; assetId?: string; summary: DocumentSummary } & Warned;
export type SummaryResult = { summary: DocumentSummary };
export type GetNodeResult = { node: SceneNode; bounds: Box | null; resolved?: { text?: string } };
export type RenderPreviewResult = { png: string; width: number; height: number; dpi: number };
/** `dpi` is reported for png exports. */
export type ExportResult = { outPath: string; bytes: number; dpi?: number } & Warned;
export type PasteResult = EditResult & { assetMap: Record<string, string> };
export type TraceImageResult = EditResult & { groupId: string; stats: TraceStats };
export type ExpandOutlineResult = EditResult & { pathId: string };
export type CommandsResult = EditResult & { version: number };
export type SelectionBounds = {
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
};

export type SelectionItemSummary = {
  id: string;
  type: SceneNode["type"];
  name?: string;
  layerId: string;
  parentId: string;
  bounds: Box | null;
  text?: string;
};

export type SelectionResult = {
  path: string | null;
  editorConnected: boolean;
  ids: string[];
  count: number;
  scope: string | null;
  layers: string[];
  /** Combined selection measurements (`x`, `y`, `width`, `height`, `rotation`) in mm. */
  bounds: SelectionBounds | null;
  /** Axis-aligned page-space bounding box of the selection in mm. */
  pageBounds: Box | null;
  items: SelectionItemSummary[];
};

export type ActiveDocumentResult = {
  active: boolean;
  editorConnected: boolean;
  path: string | null;
  name?: string;
  persisted?: boolean;
  dirty?: boolean;
  colorMode?: VectorDocument["colorMode"];
  page?: { width: number; height: number };
  selection?: {
    ids: string[];
    count: number;
    bounds: SelectionBounds | null;
  };
  openDocuments: {
    path: string;
    name?: string;
    dirty: boolean;
    persisted: boolean;
  }[];
};

export type HistoryJumpResult = EditResult & { cursor: number; steps: number };
export type UndoAiTurnResult = EditResult & { undone: number; cursor: number };

export type StateResult = {
  path: string;
  document: VectorDocument;
  version: number;
  dirty: boolean;
  persisted: boolean;
  canUndo: boolean;
  canRedo: boolean;
  history: HistorySnapshot;
};
export type OpenResult = { summary: DocumentSummary; recoveredAvailable: boolean };
export type SaveResult = { path: string; bytes: number };
export type CloseResult = { path: string };

export type OperationResultMap = {
  getActiveDocument: ActiveDocumentResult;
  getSelection: SelectionResult;
  setSelection: SelectionResult;
  create: OpenResult;
  open: OpenResult;
  newFromTemplate: OpenResult;
  save: SaveResult;
  close: CloseResult;
  summary: SummaryResult;
  getNode: GetNodeResult;
  state: StateResult;
  commands: CommandsResult;
  createNode: EditResult;
  updateNode: EditResult;
  deleteNode: EditResult;
  pruneAssets: EditResult & { removed: string[] };
  groupNodes: EditResult;
  reorderNode: EditResult;
  resizePage: EditResult;
  setBleed: EditResult;
  addArtboard: EditResult;
  updateArtboard: EditResult;
  removeArtboard: EditResult;
  addVariable: EditResult;
  setVariable: EditResult;
  bindVariable: EditResult;
  undo: EditResult;
  redo: EditResult;
  historyJump: HistoryJumpResult;
  undoAiTurn: UndoAiTurnResult;
  importImage: EditResult;
  importPdf: EditResult;
  importSvg: EditResult;
  traceImage: TraceImageResult;
  replaceImageAsset: EditResult;
  expandOutline: ExpandOutlineResult;
  pasteNodes: PasteResult;
  renderPreview: RenderPreviewResult;
  export: ExportResult;
};
export type ResultOf<K extends OperationName> = OperationResultMap[K];
export type OperationResult = OperationResultMap[OperationName];
