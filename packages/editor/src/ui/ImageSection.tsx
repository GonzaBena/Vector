import { findNode, type ImageNode, type SceneNode, type VectorDocument } from "@vector/core";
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

/** The selected image: its file, its pixel size and, inside a clipping mask, how it fits the mask. */
export function ImageSection({ doc, image, onFit, onRemoveBg, onTrace, apply }: Props) {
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
        {(onRemoveBg || onTrace) && (
          <div className="prop-actions prop-actions-stack">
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
