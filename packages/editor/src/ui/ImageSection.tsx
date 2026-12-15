import { findNode, type ImageNode, type VectorDocument } from "@vector/core";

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
};

/** Whether `image` sits in a clipping group and is not its mask (the first child). */
function maskedByGroup(doc: VectorDocument, image: ImageNode): boolean {
  const parent = findNode(doc, image.id)?.parent;
  return parent !== undefined && "type" in parent && parent.type === "group" && parent.clip && parent.children[0]?.id !== image.id;
}

/** The selected image: its file, its pixel size and, inside a clipping mask, how it fits the mask. */
export function ImageSection({ doc, image, onFit }: Props) {
  const asset = doc.assets[image.asset];
  const pixels = asset?.width !== undefined && asset.height !== undefined ? `${asset.width} × ${asset.height} px` : null;
  return (
    <>
      <div className="prop-group" role="group" aria-label="Imagen">
        <div className="prop-title">Imagen</div>
        <div className="prop-row">
          <span>Archivo</span>
          <span className="prop-value">{asset?.name ?? "—"}</span>
        </div>
        {pixels !== null && (
          <div className="prop-row">
            <span>Tamaño</span>
            <span className="prop-value">{pixels}</span>
          </div>
        )}
      </div>
      {maskedByGroup(doc, image) && (
        <div className="prop-group" role="group" aria-label="Ajuste en la máscara">
          <div className="prop-title">Ajuste en la máscara</div>
          <div className="mode-buttons">
            {FITS.map(([fit, label]) => (
              <button key={fit} type="button" className={image.fit === fit ? "btn pri" : "btn"}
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
