import type { Layer, Point, VectorDocument } from "@vector/core";
import type { DocStore } from "../doc/doc-store";
import type { Selection } from "../edit/selection";
import { ApiError } from "../net/api";
import { HubError } from "../net/hub-client";
import { formatBytes } from "../ui/Toasts";
import { pickTarget } from "../tools/shape";
import type { Viewport } from "../view/viewport";
import type { Action, ActionRegistry, EditorState } from "./registry";
import type { FileFlows } from "./file";

/** Importar… and Exportar…: the Archivo menu entries and what the dialogs send to the server. */

export type ExportFormat = "pdf" | "svg" | "png";

export const IMPORT_DIR_KEY = "vector.importDir";
export const exportDirKey = (docPath: string): string => `vector.exportDir:${docPath}`;

/** The resolutions the PNG export offers (dpi), and the range of any other. */
export const DPI_PRESETS = [72, 150, 300, 600] as const;
export const MIN_DPI = 36;
export const MAX_DPI = 2400;

/** `1,2 MB`, `350 KB`. */
export const formatSize = formatBytes;

/** The size in pixels of a `width` × `height` mm page at `dpi`. */
export function pngPixels(width: number, height: number, dpi: number): { width: number; height: number } {
  return { width: Math.round((width / 25.4) * dpi), height: Math.round((height / 25.4) * dpi) };
}

/** The page point at the middle of the canvas. */
export function viewCenter(vp: Viewport): Point {
  return vp.toPage({ x: vp.width / 2, y: vp.height / 2 });
}

function holds(parent: { children: readonly { id: string; type: string }[] }, id: string): boolean {
  return parent.children.some((c) => c.id === id || (c.type === "group" && holds(c as unknown as typeof parent, id)));
}

/**
 * The layer new objects (imported, pasted, dropped) go to: the one that contains the group being
 * edited; else `pickTarget`'s (the active layer if it is visible and unlocked, else the first that
 * is). None when no layer can take them: the server then creates "Capa 1" in the same operation.
 */
export function importLayer(doc: VectorDocument, selection: Selection): string | undefined {
  const scope = selection.scope;
  if (scope !== null) {
    const inScope = doc.layers.find((l: Layer) => holds(l, scope))?.id;
    if (inScope !== undefined) return inScope;
  }
  const t = pickTarget(doc, selection);
  return t.kind === "layer" ? t.id : undefined;
}

type EditResult = { ids?: string[] };

/**
 * Imports the image file at `imagePath` at the center of the view and selects it. The server sizes
 * it at 300 dpi (the image's pixel size is not known here), capped at the page width (`maxWidth`).
 * Resolves false, selecting nothing, when the open document changed while the import ran.
 */
export async function importImageFile(store: DocStore, selection: Selection, vp: Viewport, imagePath: string): Promise<boolean> {
  const { document: doc, path } = store.getSnapshot();
  const parentId = doc === null ? undefined : importLayer(doc, selection);
  const r = await store.op<EditResult>({
    op: "importImage",
    label: "Importar",
    imagePath,
    center: viewCenter(vp),
    ...(doc === null ? {} : { maxWidth: doc.page.width }),
    ...(parentId === undefined ? {} : { parentId }),
  });
  if (store.getSnapshot().path !== path) return false;
  if (r.ids !== undefined && r.ids.length > 0) selection.set(r.ids);
  return true;
}

/**
 * Adds the image file at `imagePath` to the document's assets without placing it (an image
 * variable's value) and resolves with the asset id; null when the open document changed meanwhile.
 */
export async function importImageAsset(store: DocStore, imagePath: string): Promise<string | null> {
  const { path } = store.getSnapshot();
  const r = await store.op<{ assetId?: string }>({ op: "importImage", imagePath, node: false });
  if (store.getSnapshot().path !== path) return null;
  return r.assetId ?? null;
}

/** Imports page `page` (1-based) of the PDF at `pdfPath` as a reference and selects it (false: the document changed meanwhile). */
export async function importPdfPage(store: DocStore, selection: Selection, pdfPath: string, page: number): Promise<boolean> {
  const { document: doc, path } = store.getSnapshot();
  const parentId = doc === null ? undefined : importLayer(doc, selection);
  const r = await store.op<EditResult>({ op: "importPdf", label: "Importar", pdfPath, page, ...(parentId === undefined ? {} : { parentId }) });
  if (store.getSnapshot().path !== path) return false;
  if (r.ids !== undefined && r.ids.length > 0) selection.set(r.ids);
  return true;
}

/** `name` with the extension of `format` (a previous export extension is replaced). */
export const withExt = (name: string, format: ExportFormat): string => `${name.replace(/\.(pdf|svg|png)$/i, "")}.${format}`;

const ERROR_TEXT: Record<string, string> = {
  FONT_NOT_FOUND: "Falta una fuente del documento en este equipo",
  EXPORT_FAILED: "No se pudo exportar",
  INVALID_IMAGE: "No se pudo leer la imagen",
  INVALID_PDF: "El archivo no es un PDF válido",
  PAGE_OUT_OF_RANGE: "Esa página no existe en el PDF",
  FILE_NOT_FOUND: "No se encontró el archivo",
  INVALID_PATH: "La ruta no es válida",
  WRITE_FAILED: "No se pudo escribir el archivo",
  NOT_OPEN: "El documento ya no está abierto en el servidor",
  NETWORK: "No hay conexión con el servidor",
  HUB_UNAVAILABLE: "No hay conexión con el servidor",
};

/** The message of a failed import or export, for the dialog (the detail carries the font or the max dpi). */
export function operationError(e: unknown): string {
  if (!(e instanceof HubError || e instanceof ApiError)) return "No se pudo completar la operación";
  const text = ERROR_TEXT[e.code] ?? "No se pudo completar la operación";
  return e.detail === undefined || e.code === "NETWORK" ? text : `${text} · ${e.detail}`;
}

const hasDoc = (s: EditorState) => s.doc.document !== null;

/** Archivo → Importar… (Ctrl+I) and Exportar… (Ctrl+E). Replace the placeholders. */
export function registerImportExportActions(r: ActionRegistry, flows: FileFlows): void {
  const actions: Action[] = [
    { id: "file.import", label: "Importar…", menu: "archivo", shortcut: "Ctrl+I", enabled: hasDoc, run: () => flows.show({ kind: "import" }) },
    { id: "file.export", label: "Exportar…", menu: "archivo", shortcut: "Ctrl+E", enabled: hasDoc, run: () => flows.show({ kind: "export" }) },
  ];
  for (const a of actions) r.register(a);
}
