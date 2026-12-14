/** `84,20` */
export const mm2 = (n: number): string => n.toFixed(2).replace(".", ",");

/** `297`, `148,5` (no trailing zeros) */
export const mmShort = (n: number): string => String(Math.round(n * 100) / 100 + 0).replace(".", ",");

/** `90°`, `12,5°` (at most one decimal) */
export const degrees = (n: number): string => `${String(Math.round(n * 10) / 10 + 0).replace(".", ",")}°`;
