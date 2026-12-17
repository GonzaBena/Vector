import { applyToPoint, findNode, fromTransform, type ImageNode, type SceneNode, type VectorDocument } from "@vector/core";
import { BindButton, bindState, BoundChip } from "./BindButton";

type Fit = ImageNode["fit"];

const FITS: [Fit, string][] = [
  ["fill", "Cubrir"],
  ["fit", "Encajar"],
  ["keep", "Libre"],
];

type Props = {
  doc: VectorDocument;
  image: ImageNode;
  /** Sends `fit` as one edit (Ajuste de imagen). */
  onFit(fit: Fit): void;
  /** Opens the image picker to replace this image's asset. */
  onReplace?: () => void;
  /** Opens the Remove Background dialog for this image. */
  onRemoveBg?: () => void;
  /** Opens the Image Trace dialog for this image. */
  onTrace?: () => void;
  /** Sends a binding edit as one exec; resolves once it landed. */
  apply(label: string, patchFor: (node: SceneNode) => Record<string, unknown> | null): Promise<void>;
};

/** Whether `image` sits in a clipping group and is not its mask (the first child). */
function maskedByGroup(doc: VectorDocument, image: ImageNode): boolean {
  const parent = findNode(doc, image.id)?.parent;
  return parent !== undefined && "type" in parent && parent.type === "group" && parent.clip && parent.children[0]?.id !== image.id;
}

/**
 * Patch that swaps `node`'s image asset to `assetId`. Unbinds `asset` if it was bound to a
 * variable, and (when not auto-fitted by a clipping mask) adjusts `width`/`height` to preserve the
 * new image's aspect ratio centered inside the old image's frame.
 */
export function replaceImagePatch(node: SceneNode, doc: VectorDocument, assetId: string): Record<string, unknown> | null {
  if (node.type !== "image") return null;
  const bindings = node.bindings.filter((b) => b.property !== "asset");
  const patch: Record<string, unknown> = { asset: assetId };
  if (bindings.length !== node.bindings.length) patch.bindings = bindings;

  if (maskedByGroup(doc, node) && node.fit !== "keep") return patch;

  const asset = doc.assets[assetId];
  const aw = asset?.width;
  const ah = asset?.height;
  if (aw && ah && node.width > 0 && node.height > 0) {
    const s = Math.min(node.width / aw, node.height / ah);
    const width = aw * s;
    const height = ah * s;
    const origin = applyToPoint(fromTransform(node.transform), {
      x: (node.width - width) / 2,
      y: (node.height - height) / 2,
    });
    patch.width = width;
    patch.height = height;
    patch.transform = { x: origin.x, y: origin.y };
  }
  return patch;
}

/** The selected image: its file, its pixel size and, inside a clipping mask, how it fits the mask. */
export function ImageSection({ doc, image, onFit, onReplace, onRemoveBg, onTrace, apply }: Props) {
  const bound = bindState([image], "asset");
  const asset = doc.assets[image.asset];
  const pixels = asset?.width !== undefined && asset.height !== undefined ? `${asset.width} × ${asset.height} px` : null;
  return (
    <>
      <div className="prop-group" role="group" aria-label="Imagen">
        <div className="prop-title">Imagen</div>
        <div className="prop-row">
          <span>Archivo</span>
          <span className="bindable">
            {bound.kind === "free" ? <span className="prop-value">{asset?.name ?? "—"}</span> : <BoundChip state={bound} what="Imagen" />}
            <BindButton doc={doc} nodes={[image]} property="asset" what="imagen" apply={apply} />
          </span>
        </div>
        {pixels !== null && (
          <div className="prop-row">
            <span>Tamaño</span>
            <span className="prop-value">{pixels}</span>
          </div>
        )}
        {(onReplace || onRemoveBg || onTrace) && (
          <div className="prop-actions prop-actions-stack">
            {onReplace && (
              <button type="button" className="btn pri prop-full-btn" onClick={onReplace}>
                Reemplazar imagen…
              </button>
            )}
            {onRemoveBg && (
              <button type="button" className="btn prop-full-btn" onClick={onRemoveBg}>
                Quitar fondo…
              </button>
            )}
            {onTrace && (
              <button type="button" className="btn prop-full-btn" onClick={onTrace}>
                Calco de imagen…
              </button>
            )}
          </div>
        )}
      </div>
      {maskedByGroup(doc, image) && (
        <div className="prop-group" role="group" aria-label="Ajuste en la máscara">
          <div className="prop-title">Ajuste en la máscara</div>
          <div className="seg-group prop-seg">
            {FITS.map(([fit, label]) => (
              <button key={fit} type="button" className="seg-btn"
                aria-pressed={image.fit === fit} onClick={() => image.fit !== fit && onFit(fit)}>
                {label}
              </button>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
