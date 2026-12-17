import {
  createImage,
  createText,
  type Command,
  type Point,
  type TextNode,
  type Variable,
  type VectorDocument,
} from "@vector/core";
import type { DocStore } from "../doc/doc-store";
import { pickTarget } from "../tools/shape";
import { lastUsedFont } from "../tools/text";
import type { FontSupport } from "../tools/types";
import { execGuardedEdit } from "./run-edit";
import type { Selection } from "./selection";

/** Custom MIME type used when dragging a variable from VariablesPanel onto the canvas. */
export const VARIABLE_DRAG_MIME = "application/x-vector-variable";

const IMPORT_DPI = 300;
const MM_PER_INCH = 25.4;
const FALLBACK_IMAGE_MM = 50;
const DEFAULT_FONT: TextNode["font"] = { family: "Noto Sans", weight: 400, style: "normal", size: 12 };

/** Variables that can be dropped onto the canvas to create a new bound object. */
export function isPlaceableVariable(v: Variable): boolean {
  return v.type === "image" || v.type === "text" || v.type === "number";
}

/** Whether a DragEvent carries a variable dragged from the Variables panel. */
export function hasVariableDrag(dt: DataTransfer | null | undefined): boolean {
  if (!dt?.types) return false;
  return Array.from(dt.types).includes(VARIABLE_DRAG_MIME);
}

/** Computes the initial mm size for an image variable's asset (300 dpi, clamped to the page). */
function imageVariableSize(doc: VectorDocument, assetId: string): { width: number; height: number } | null {
  const asset = doc.assets[assetId];
  if (!asset || asset.kind !== "image") return null;
  if (asset.width && asset.height && asset.width > 0 && asset.height > 0) {
    let width = Math.min((asset.width / IMPORT_DPI) * MM_PER_INCH, doc.page.width);
    let height = (width * asset.height) / asset.width;
    if (height > doc.page.height) {
      height = doc.page.height;
      width = (height * asset.width) / asset.height;
    }
    return { width, height };
  }
  const side = Math.min(FALLBACK_IMAGE_MM, doc.page.width, doc.page.height);
  return { width: side, height: side };
}

export type PlaceVariableBuild =
  | { kind: "ok"; commands: Command[]; nodeId: string }
  | { kind: "error"; message: string }
  | { kind: "ignore" };

/**
 * Pure command builder for placing `variable` at page coordinates `at`:
 * - `image` → an `ImageNode` centered on `at`, bound to `{ property: "asset", variable: variable.name }`.
 * - `text` / `number` → a point `TextNode` at `at` with content `{{name}}`.
 */
export function buildPlaceVariableCommands(
  doc: VectorDocument,
  selection: Selection,
  variable: Variable,
  at: Point,
  font: TextNode["font"] = lastUsedFont() ?? DEFAULT_FONT,
): PlaceVariableBuild {
  if (!isPlaceableVariable(variable)) return { kind: "ignore" };

  let node: ReturnType<typeof createImage> | ReturnType<typeof createText>;
  if (variable.type === "image") {
    const size = imageVariableSize(doc, variable.value);
    if (size === null) {
      return { kind: "error", message: `No se pudo insertar «${variable.name}»: falta la imagen del documento` };
    }
    node = createImage(
      variable.value,
      {
        name: variable.name,
        width: size.width,
        height: size.height,
        transform: {
          x: at.x - size.width / 2,
          y: at.y - size.height / 2,
          rotation: 0,
          scaleX: 1,
          scaleY: 1,
        },
        bindings: [{ property: "asset", variable: variable.name }],
      },
      doc.colorMode,
    );
  } else {
    node = createText(
      {
        name: variable.name,
        content: `{{${variable.name}}}`,
        mode: "point",
        font,
        transform: {
          x: at.x,
          y: at.y,
          rotation: 0,
          scaleX: 1,
          scaleY: 1,
        },
      },
      doc.colorMode,
    );
  }

  const target = pickTarget(doc, selection);
  const commands: Command[] = [];
  if (target.kind === "new") commands.push({ type: "createLayer", layer: target.layer });
  commands.push({
    type: "createNode",
    parentId: target.kind === "layer" ? target.id : target.layer.id,
    node,
  });
  return { kind: "ok", commands, nodeId: node.id };
}

async function resolveTextFont(fonts: FontSupport | undefined): Promise<TextNode["font"]> {
  const used = lastUsedFont();
  if (used !== null) return used;
  if (!fonts) return DEFAULT_FONT;
  try {
    const families = await fonts.listFonts();
    if (families.length === 0 || families.some((f) => f.family === DEFAULT_FONT.family)) return DEFAULT_FONT;
    const first = families[0]!;
    const face = first.faces.find((f) => f.weight === 400 && f.style === "normal") ?? first.faces[0];
    return { ...DEFAULT_FONT, family: first.family, ...(face ? { weight: face.weight, style: face.style } : {}) };
  } catch {
    return DEFAULT_FONT;
  }
}

/**
 * Inserts a new node for variable `name` at page coordinates `at`, selects it, and returns its id
 * (or null if nothing was created). Runs as one guarded undoable edit ("Insertar variable").
 */
export async function placeVariable(
  store: DocStore,
  selection: Selection,
  name: string,
  at: Point,
  opts?: { fonts?: FontSupport },
): Promise<string | null> {
  const snap = store.getSnapshot();
  const initial = snap.document?.variables.find((v) => v.name === name);
  if (!initial || !isPlaceableVariable(initial)) return null;

  const font = initial.type === "text" || initial.type === "number" ? await resolveTextFont(opts?.fonts) : DEFAULT_FONT;
  if (initial.type === "text" || initial.type === "number") {
    void opts?.fonts?.ensureFont(font.family, font.weight, font.style);
  }

  let createdId: string | null = null;
  let errorMsg: string | null = null;
  const ok = await execGuardedEdit(
    store,
    (doc) => {
      const v = doc.variables.find((x) => x.name === name);
      if (!v) return [];
      const built = buildPlaceVariableCommands(doc, selection, v, at, font);
      if (built.kind === "error") {
        errorMsg = built.message;
        return [];
      }
      if (built.kind !== "ok") return [];
      createdId = built.nodeId;
      return built.commands;
    },
    "Insertar variable",
  );

  if (errorMsg !== null) {
    store.report({ kind: "error", code: "ASSET_NOT_FOUND", message: errorMsg });
    return null;
  }
  if (ok && createdId !== null) {
    selection.set([createdId]);
    return createdId;
  }
  return null;
}
