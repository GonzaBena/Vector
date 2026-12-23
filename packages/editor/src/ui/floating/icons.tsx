import type { IconName } from "./items";

/** 24×24 stroke icons of the floating toolbar. */
const PATHS: Record<IconName, string> = {
  trace: "M4 18c3-9 6-12 8-12s2 6 4 6 3-3 4-6M4 18h.01M12 6h.01M20 6h.01",
  removeBg: "M5 5h3M11 5h3M17 5h2v2M19 10v3M5 9v3M5 16v3h2M19 16v3h-2M10 19h4M9 15l3-6 3 6z",
  replace: "M4 9h14l-3-3M20 15H6l3 3",
  ungroup: "M3 3h8v8H3zM13 13h8v8h-8z",
  enter: "M4 5h16v14H4zM8 12h8M13 9l3 3-3 3",
  releaseClip: "M7 3v14h14M3 7h4M17 17v4M11 13l8-8M14 5h5v5",
  group: "M4 4h10v10H4zM10 10h10v10H10z",
  align: "M12 3v18M6 7h12v3H6zM8 14h8v3H8z",
  unite: "M4 4h11v5h5v11H9v-5H4z",
  clip: "M7 3v14h14M3 7h14v14",
  toPath: "M5 16C5 10 10 6 17 6M3 16h4v4H3zM17 4h4v4h-4z",
};

export function BarIcon({ name }: { name: IconName }) {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}

export const Grip = () => (
  <svg width="8" height="16" viewBox="0 0 8 16" fill="currentColor" aria-hidden="true">
    {[3, 8, 13].flatMap((y) => [2, 6].map((x) => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.2" />))}
  </svg>
);

export const Dots = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    {[5, 12, 19].map((x) => (
      <circle key={x} cx={x} cy="12" r="1.8" />
    ))}
  </svg>
);

export const Caret = () => (
  <svg width="8" height="8" viewBox="0 0 8 8" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
    <path d="M1 2.5l3 3 3-3" />
  </svg>
);
