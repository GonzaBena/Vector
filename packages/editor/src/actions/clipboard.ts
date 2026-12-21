import { deleteCommands, findNode, isEditable, type Container, type Found, type VectorDocument } from "@vector/core";
import { Clipboard, imageMime, MissingAssetError, NothingToCopyError, placeImageFiles, TooLargeError, type ImageSize, type PasteTarget } from "../edit/clipboard";
import { execEdit, queueEdit } from "../edit/run-edit";
import type { Selection } from "../edit/selection";
import { modalOpen } from "../ui/dialogs/Dialog";
import { importLayer, viewCenter } from "./import-export";
import { inTerminal, inTextField, pendingGuards, type Action, type ActionContext, type ActionRegistry, type EditorState } from "./registry";

const hasSelection = (s: EditorState) => s.doc.document !== null && s.selection.length > 0;

const TOO_LARGE = (verb: string) => `Es demasiado grande para ${verb} (más de 45 MB)`;

function fail(ctx: ActionContext, e: unknown, verb: string): void {
  if (e instanceof TooLargeError) ctx.store.report({ kind: "error", code: "TOO_LARGE", message: TOO_LARGE(verb) });
  else if (e instanceof MissingAssetError) ctx.store.report({ kind: "error", code: "ASSET_NOT_FOUND", message: "No se pudo copiar: falta una imagen del documento" });
  else ctx.store.reportError(e);
}

/** Copies the selection into `clipboard`; false when nothing was copied (a notice says why if it failed). */
export async function copySelection(ctx: ActionContext, clipboard: Clipboard, only?: readonly string[]): Promise<boolean> {
  const { document: doc, path } = ctx.store.getSnapshot();
  const ids = only ?? ctx.selection.ids;
  if (doc === null || path === null || ids.length === 0) return false;
  try {
    await clipboard.copy(doc, path, ids);
    return true;
  } catch (e) {
    if (!(e instanceof NothingToCopyError)) fail(ctx, e, "copiar");
    return false;
  }
}

/** Copies the selection and deletes it as one `Cortar` step. */
export async function cutSelection(ctx: ActionContext, clipboard: Clipboard): Promise<void> {
  // The ids at the moment of Cortar: the selection may change while the copy awaits.
  const ids = [...ctx.selection.ids];
  if (!(await copySelection(ctx, clipboard, ids))) return;
  await execEdit(ctx.store, (doc) => deleteCommands(doc, ids), "Cortar");
}

/**
 * Where pasted objects go: immediately above the topmost selected editable node (keeping its
 * group or layer), or at the top of the entered group scope when editing inside a group with
 * nothing selected, else the active/free layer (`importLayer`).
 */
export function pasteTarget(doc: VectorDocument, selection: Selection): PasteTarget {
  const selected = new Set(selection.ids.filter((id) => isEditable(doc, id)));
  if (selected.size > 0) {
    let top: Found | null = null;
    const walk = (parent: Container) => {
      for (let i = 0; i < parent.children.length; i++) {
        const node = parent.children[i]!;
        if (selected.has(node.id)) top = { node, parent, index: i };
        else if (node.type === "group") walk(node);
      }
    };
    for (const layer of doc.layers) walk(layer);
    if (top !== null) {
      const f: Found = top;
      return { parentId: f.parent.id, index: f.index + 1 };
    }
  }
  if (selection.scope !== null) {
    const g = findNode(doc, selection.scope)?.node;
    if (g?.type === "group" && isEditable(doc, g.id)) return { parentId: g.id };
  }
  const parentId = importLayer(doc, selection);
  return parentId === undefined ? {} : { parentId };
}

/**
 * Pastes the internal clipboard and selects what came in. With `aboveSelection` it lands
 * immediately above the selected element (preserving its group); otherwise at the top of
 * `importLayer`. With `inPlace` it keeps the copied page coordinates instead of shifting +5 mm.
 */
export function pasteInternal(
  ctx: ActionContext,
  clipboard: Clipboard,
  opts: { inPlace: boolean; aboveSelection: boolean },
): Promise<void> {
  return queueEdit(ctx.store, async () => {
    const doc = ctx.store.getSnapshot().document;
    if (doc === null || clipboard.empty) return;
    const target: PasteTarget = opts.aboveSelection
      ? pasteTarget(doc, ctx.selection)
      : (() => {
          const parentId = importLayer(doc, ctx.selection);
          return parentId === undefined ? {} : { parentId };
        })();
    try {
      const ids = await clipboard.paste(ctx.store, target, { inPlace: opts.inPlace });
      if (ids.length > 0) ctx.selection.set(ids);
    } catch (e) {
      fail(ctx, e, "pegar");
    }
  });
}

/** Pastes (`Pegar`) or imports (`Importar`) image files centered on `at` (the view's center by default) and selects them. */
export function placeImages(
  ctx: ActionContext,
  files: readonly File[],
  label: "Pegar" | "Importar",
  at?: { x: number; y: number },
  imageSize?: ImageSize,
): Promise<void> {
  return queueEdit(ctx.store, async () => {
    const doc = ctx.store.getSnapshot().document;
    if (doc === null) return;
    const target: PasteTarget =
      label === "Pegar"
        ? pasteTarget(doc, ctx.selection)
        : (() => {
            const parentId = importLayer(doc, ctx.selection);
            return parentId === undefined ? {} : { parentId };
          })();
    try {
      const ids = await placeImageFiles(ctx.store, files, {
        center: at ?? viewCenter(ctx.view.viewport),
        ...(target.parentId === undefined ? {} : { parentId: target.parentId }),
        ...(target.index === undefined ? {} : { index: target.index }),
        pageWidth: doc.page.width,
        label,
        ...(imageSize === undefined ? {} : { imageSize }),
      });
      if (ids.length > 0) ctx.selection.set(ids);
    } catch (e) {
      fail(ctx, e, label === "Pegar" ? "pegar" : "importar");
    }
  });
}

/** Reads PNG/JPG/WebP images from the system clipboard via the async Clipboard API (silent empty fallback). */
async function readSystemClipboardImages(): Promise<File[]> {
  const clip = globalThis.navigator?.clipboard;
  if (typeof clip?.read !== "function") return [];
  try {
    const items = await clip.read();
    const files: File[] = [];
    for (const item of items) {
      const mime = item.types.find((t) => t === "image/png" || t === "image/jpeg" || t === "image/webp");
      if (mime === undefined) continue;
      const blob = await item.getType(mime);
      const ext = mime === "image/png" ? "png" : mime === "image/webp" ? "webp" : "jpg";
      files.push(new File([blob], `pegado.${ext}`, { type: mime }));
    }
    return files;
  } catch {
    return [];
  }
}

/**
 * Editar → Cortar, Copiar, Pegar, Pegar delante, Pegar en el mismo lugar. Cut/copy/paste run from
 * the `copy`/`cut`/`paste` events (`installClipboardEvents`), not from keydown (`viaEvent`);
 * `Pegar delante` (`Ctrl+F`) runs directly from keydown.
 */
export function registerClipboardActions(r: ActionRegistry, clipboard: Clipboard, imageSize?: ImageSize): void {
  const actions: Action[] = [
    { id: "edit.cut", label: "Cortar", menu: "editar", shortcut: "Ctrl+X", viaEvent: true, enabled: hasSelection, run: (ctx) => cutSelection(ctx, clipboard) },
    { id: "edit.copy", label: "Copiar", menu: "editar", shortcut: "Ctrl+C", viaEvent: true, enabled: hasSelection, run: (ctx) => void copySelection(ctx, clipboard) },
    {
      id: "edit.paste",
      label: "Pegar",
      menu: "editar",
      shortcut: "Ctrl+V",
      viaEvent: true,
      enabled: (s) => s.doc.document !== null && (!clipboard.empty || typeof globalThis.navigator?.clipboard?.read === "function"),
      run: async (ctx) => {
        const images = await readSystemClipboardImages();
        if (images.length > 0) {
          await placeImages(ctx, images, "Pegar", undefined, imageSize);
          return;
        }
        await pasteInternal(ctx, clipboard, { inPlace: false, aboveSelection: true });
      },
    },
    {
      id: "edit.pasteInFront",
      label: "Pegar delante",
      menu: "editar",
      shortcut: "Ctrl+F",
      enabled: (s) => s.doc.document !== null && !clipboard.empty,
      run: (ctx) => pasteInternal(ctx, clipboard, { inPlace: true, aboveSelection: true }),
    },
    {
      id: "edit.pasteInPlace",
      label: "Pegar en el mismo lugar",
      menu: "editar",
      shortcut: "Ctrl+Shift+V",
      viaEvent: true,
      enabled: (s) => s.doc.document !== null && !clipboard.empty,
      run: (ctx) => pasteInternal(ctx, clipboard, { inPlace: true, aboveSelection: false }),
    },
  ];
  for (const a of actions) r.register(a);
}

export type ClipboardEvents = { ctx: ActionContext; clipboard: Clipboard; imageSize?: ImageSize};

/**
 * Listens to the document's `copy`, `cut` and `paste` events. With a text field focused (the
 * on-canvas text editor's textarea included) or a dialog open the events are not ours. Otherwise
 * they are canceled and run after any pending text edit commits.
 *
 * Which paste wins when the event carries an image file (a screenshot, a copied file): the browser
 * does not say how old it is, so the rule is: the internal clipboard wins unless it is empty or
 * its last Copiar happened before the window last lost focus (the image can only have been copied
 * elsewhere after leaving; copying in Vector never writes to the system clipboard). Shift+V is
 * seen on keydown only to know it was "en el mismo lugar" (the paste event does not say).
 */
export function installClipboardEvents(opts: ClipboardEvents): () => void {
  const { ctx, clipboard } = opts;
  let blurredAt = 0;
  let shiftPaste = false;

  const ours = (e: ClipboardEvent) =>
    !e.defaultPrevented &&
    !inTerminal(e.target) &&
    !inTerminal(document.activeElement) &&
    !inTextField(e.target) &&
    !inTextField(document.activeElement) &&
    !modalOpen() &&
    ctx.store.getSnapshot().document !== null;
  const guarded = (run: () => void | Promise<void>) => {
    const pending = pendingGuards();
    void (pending === null ? run() : pending.then(run));
  };

  const onCopy = (e: ClipboardEvent) => {
    if (!ours(e) || ctx.selection.ids.length === 0) return;
    e.preventDefault();
    guarded(() => void copySelection(ctx, clipboard));
  };
  const onCut = (e: ClipboardEvent) => {
    if (!ours(e) || ctx.selection.ids.length === 0) return;
    e.preventDefault();
    guarded(() => cutSelection(ctx, clipboard));
  };
  const onPaste = (e: ClipboardEvent) => {
    const inPlace = shiftPaste;
    shiftPaste = false;
    if (!ours(e)) return;
    // The event's data is only readable during the event.
    const images = Array.from(e.clipboardData?.files ?? []).filter((f) => imageMime(f) !== null);
    const systemWins = images.length > 0 && (clipboard.empty || clipboard.copiedAt < blurredAt);
    if (!systemWins && clipboard.empty) return;
    e.preventDefault();
    guarded(() =>
      systemWins
        ? placeImages(ctx, images, "Pegar", undefined, opts.imageSize)
        : pasteInternal(ctx, clipboard, { inPlace, aboveSelection: !inPlace }),
    );
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "v") shiftPaste = e.shiftKey;
  };
  const onBlur = () => {
    blurredAt = Date.now();
  };

  // Files dropped anywhere in the window must not make the browser navigate to them (only the canvas imports).
  const holdFiles = (e: DragEvent) => {
    if (e.dataTransfer?.types.includes("Files")) e.preventDefault();
  };
  window.addEventListener("dragover", holdFiles);
  window.addEventListener("drop", holdFiles);
  document.addEventListener("copy", onCopy);
  document.addEventListener("cut", onCut);
  document.addEventListener("paste", onPaste);
  window.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("blur", onBlur);
  return () => {
    window.removeEventListener("dragover", holdFiles);
    window.removeEventListener("drop", holdFiles);
    document.removeEventListener("copy", onCopy);
    document.removeEventListener("cut", onCut);
    document.removeEventListener("paste", onPaste);
    window.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("blur", onBlur);
  };
}
