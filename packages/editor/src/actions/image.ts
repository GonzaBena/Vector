import { findNode } from "@vector/core";
import type { DocStore } from "../doc/doc-store";
import { nodeEdits } from "../edit/node-edits";
import { replaceImagePatch } from "../edit/replace-image";
import type { FileFlows } from "./file";
import type { ActionRegistry, EditorState } from "./registry";

const hasDoc = (s: EditorState) => s.doc.document !== null;

/** Exactly one image selected: what "Tamaño de imagen" resizes. */
export function selectedImageId(s: EditorState): string | null {
  const doc = s.doc.document;
  const id = s.selection.length === 1 ? s.selection[0]! : null;
  return doc !== null && id !== null && findNode(doc, id)?.node.type === "image" ? id : null;
}

/** Opens the picker of the file that replaces the image in `ids`. */
export function replaceImage(flows: FileFlows, store: DocStore, ids: readonly string[]): void {
  const edit = nodeEdits(store, ids);
  flows.show({
    kind: "import",
    title: "Reemplazar imagen",
    confirmLabel: "Reemplazar",
    pickImage: (assetId) => {
      void edit.apply("Reemplazar imagen", (n, d) => replaceImagePatch(n, d, assetId));
    },
  });
}

/** The Imagen menu: the size of the canvas (the page) and of the selected image. */
export function registerImageActions(r: ActionRegistry, flows: FileFlows): void {
  r.register({
    id: "image.canvasSize",
    label: "Tamaño del lienzo…",
    menu: "imagen",
    enabled: hasDoc,
    run: () => flows.show({ kind: "canvasSize" }),
  });
  r.register({
    id: "image.imageSize",
    label: "Tamaño de imagen…",
    menu: "imagen",
    enabled: (s) => selectedImageId(s) !== null,
    title: (s) => (selectedImageId(s) === null ? "Seleccioná una imagen" : undefined),
    run: () => flows.show({ kind: "imageSize" }),
  });
  r.register({
    id: "image.replace",
    label: "Reemplazar imagen…",
    menu: "imagen",
    enabled: (s) => selectedImageId(s) !== null,
    title: (s) => (selectedImageId(s) === null ? "Seleccioná una imagen para reemplazarla" : undefined),
    run: ({ store, selection }) => replaceImage(flows, store, [...selection.ids]),
  });
  r.register({
    id: "image.removeBackground",
    label: "Quitar fondo…",
    menu: "imagen",
    enabled: (s) => selectedImageId(s) !== null,
    title: (s) => (selectedImageId(s) === null ? "Seleccioná una imagen para quitarle el fondo" : undefined),
    run: () => flows.show({ kind: "removeBackground" }),
  });
  r.register({
    id: "image.trace",
    label: "Calco de imagen…",
    menu: "imagen",
    enabled: (s) => selectedImageId(s) !== null,
    title: (s) => (selectedImageId(s) === null ? "Seleccioná una imagen para vectorizar" : undefined),
    run: () => flows.show({ kind: "imageTrace" }),
  });
  r.register({
    id: "image.pruneAssets",
    label: "Eliminar imágenes sin usar",
    menu: "imagen",
    enabled: hasDoc,
    run: async (ctx) => {
      try {
        await ctx.store.op({ op: "pruneAssets" });
      } catch (e: unknown) {
        ctx.store.reportError(e);
      }
    },
  });
}
