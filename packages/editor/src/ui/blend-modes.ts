import type { BlendMode } from "@vector/core";

export const BLEND_MODE_LABELS: Record<BlendMode, string> = {
  normal: "Normal",
  darken: "Oscurecer",
  multiply: "Multiplicar",
  "color-burn": "Subexponer color",
  lighten: "Aclarar",
  screen: "Trama",
  "color-dodge": "Sobreexponer color",
  overlay: "Superponer",
  "soft-light": "Luz suave",
  "hard-light": "Luz fuerte",
  difference: "Diferencia",
  exclusion: "Exclusión",
  hue: "Tono",
  saturation: "Saturación",
  color: "Color",
  luminosity: "Luminosidad",
};

export const BLEND_MODE_GROUPS: readonly { label: string; modes: readonly BlendMode[] }[] = [
  { label: "Básico", modes: ["normal"] },
  { label: "Oscurecer", modes: ["darken", "multiply", "color-burn"] },
  { label: "Aclarar", modes: ["lighten", "screen", "color-dodge"] },
  { label: "Contraste", modes: ["overlay", "soft-light", "hard-light"] },
  { label: "Comparación", modes: ["difference", "exclusion"] },
  { label: "Componente", modes: ["hue", "saturation", "color", "luminosity"] },
];
