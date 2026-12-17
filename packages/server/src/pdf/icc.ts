import { readFileSync } from "node:fs";
import type { PdfExportOptions, PdfIccProfile, PdfStandard } from "@vector/core";

export type PdfColorProfileId = "swop-v2" | "fogra39" | "srgb";

export const DEFAULT_PDF_STANDARD: PdfStandard = "pdf-x4";
export const DEFAULT_PDF_COLOR_PROFILE: PdfColorProfileId = "swop-v2";

type ProfileSpec = Omit<PdfIccProfile, "bytes"> & { file: string };

const SPECS: Record<PdfColorProfileId, ProfileSpec> = {
  "swop-v2": {
    file: "SWOP2006_Coated3v2.icc",
    components: 4,
    space: "cmyk",
    outputConditionIdentifier: "CGATS TR003",
    info: "SWOP2006_Coated3v2",
    registryName: "http://www.color.org",
  },
  fogra39: {
    file: "ISOcoated_v2_300_bas.icc",
    components: 4,
    space: "cmyk",
    outputConditionIdentifier: "FOGRA39",
    info: "ISO Coated v2 300% (FOGRA39)",
    registryName: "http://www.color.org",
  },
  srgb: {
    file: "sRGB-v2-magic.icc",
    components: 3,
    space: "rgb",
    outputConditionIdentifier: "sRGB",
    info: "sRGB IEC61966-2.1",
    registryName: "http://www.color.org",
  },
};

const cache = new Map<PdfColorProfileId, PdfIccProfile>();

/** Loads and caches a bundled open-licensed ICC profile from `packages/server/assets/icc/`. */
export function loadIccProfile(id: PdfColorProfileId): PdfIccProfile {
  const cached = cache.get(id);
  if (cached) return cached;
  const spec = SPECS[id];
  const url = new URL(`../../assets/icc/${spec.file}`, import.meta.url);
  const bytes = new Uint8Array(readFileSync(url));
  const profile: PdfIccProfile = {
    bytes,
    components: spec.components,
    space: spec.space,
    outputConditionIdentifier: spec.outputConditionIdentifier,
    info: spec.info,
    ...(spec.registryName ? { registryName: spec.registryName } : {}),
  };
  cache.set(id, profile);
  return profile;
}

/** Builds core `PdfExportOptions` for the requested PDF standard and OutputIntent profile. */
export function resolvePdfExportOptions(
  standard: PdfStandard = DEFAULT_PDF_STANDARD,
  colorProfile: PdfColorProfileId = DEFAULT_PDF_COLOR_PROFILE,
): PdfExportOptions {
  if (standard === "standard") return { standard: "standard" };
  const outputIntent = loadIccProfile(colorProfile);
  return {
    standard: "pdf-x4",
    outputIntent,
    srgbProfile: loadIccProfile("srgb"),
    ...(outputIntent.space === "rgb" ? { cmykProfile: loadIccProfile("swop-v2") } : {}),
  };
}
