import type { ImageNode, SceneNode, VectorDocument } from "@vector/core";
import { maskedByGroup } from "../edit/replace-image";
import { BindButton, bindState, BoundChip } from "./BindButton";

type Fit = ImageNode["fit"];

const FITS: [Fit, string][] = [
  ["keep", "Libre"],
  ["fit", "Encajar"],
  ["fill", "Cubrir"],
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
