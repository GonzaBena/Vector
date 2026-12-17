import { mmShort } from "../../view/format";

type Props = {
  width: number;
  height: number;
  /** Maximum box side in px (defaults to 124). */
  maxBox?: number;
  /** Optional short label inside the sheet (e.g. "CMYK" or "RGB"). */
  badge?: string;
  /** Optional custom caption below the sheet. */
  caption?: string;
};

/** Computes proportional CSS pixel dimensions fitting inside `maxBox × maxBox`. */
export function previewDimensions(width: number, height: number, maxBox: number): { w: number; h: number } {
  const safeW = Number.isFinite(width) && width > 0 ? width : 1;
  const safeH = Number.isFinite(height) && height > 0 ? height : 1;
  const ratio = safeW / safeH;
  if (ratio >= 1) {
    return { w: maxBox, h: Math.max(18, Math.round(maxBox / ratio)) };
  }
  return { w: Math.max(18, Math.round(maxBox * ratio)), h: maxBox };
}

/** Live proportional preview of a page or image rectangle inside a modal. */
export function PagePreview({ width, height, maxBox = 124, badge, caption }: Props) {
  const valid = Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0;
  const dims = previewDimensions(width, height, maxBox);
  const orientation = !valid
    ? "Tamaño inválido"
    : Math.abs(width - height) < 1e-6
      ? "Cuadrado"
      : width > height
        ? "Horizontal"
        : "Vertical";
  return (
    <div className="page-preview-box" aria-hidden="true">
      <div className="page-preview-sheet" style={{ width: dims.w, height: dims.h }}>
        {badge && <span className="page-preview-badge">{badge}</span>}
      </div>
      <div className="page-preview-caption">
        {caption ?? (valid ? `${mmShort(width)} × ${mmShort(height)} mm · ${orientation}` : orientation)}
      </div>
    </div>
  );
}
