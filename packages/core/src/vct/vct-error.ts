export type VctErrorCode =
  | "NOT_A_ZIP"
  | "MISSING_DOCUMENT"
  | "INVALID_JSON"
  | "INVALID_DOCUMENT"
  | "MISSING_ASSET"
  | "UNSUPPORTED_VERSION";

export class VctError extends Error {
  readonly code: VctErrorCode;
  readonly detail?: string;
  constructor(code: VctErrorCode, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "VctError";
    this.code = code;
    if (detail !== undefined) this.detail = detail;
  }
}
