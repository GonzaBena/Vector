declare module "lcms-wasm" {
  export const TYPE_RGB_8: number;
  export const TYPE_CMYK_8: number;
  export const INTENT_PERCEPTUAL: number;
  export const INTENT_RELATIVE_COLORIMETRIC: number;
  export const cmsFLAGS_BLACKPOINTCOMPENSATION: number;

  export interface LcmsModule {
    cmsOpenProfileFromMem(data: Uint8Array, size: number): number;
    cmsCloseProfile(profile: number): void;
    cmsCreateTransform(
      inputProfile: number,
      inputFormat: number,
      outputProfile: number,
      outputFormat: number,
      intent: number,
      flags: number,
    ): number;
    cmsDeleteTransform(transform: number): void;
    cmsDoTransform(transform: number, input: Uint8Array, size: number): Uint8Array;
  }

  export function instantiate(opts?: { locateFile?: (path: string) => string }): Promise<LcmsModule>;
  export default instantiate;
}
