import { useState } from "react";

/**
 * Renders a document thumbnail image inside a card preview box, falling back cleanly
 * to the `.vct`/`.vctt` placeholder if no preview is available or the image fails to load.
 */
export function PreviewThumb({
  src,
  fallback,
  className = "welcome-cloud-thumb",
}: {
  src: string | null;
  fallback: string;
  className?: string;
}) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const showImage = src !== null && failedSrc !== src;
  return (
    <div className={className}>
      {showImage ? (
        <img
          src={src}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setFailedSrc(src)}
        />
      ) : (
        <span className="cloud-thumb-ph">{fallback}</span>
      )}
    </div>
  );
}
