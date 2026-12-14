export type VectorErrorCode =
  | "INVALID_PATH"
  | "INVALID_OPERATION"
  | "INVALID_COMMAND"
  | "NODE_NOT_FOUND"
  | "FILE_NOT_FOUND"
  | "FILE_EXISTS"
  | "NOT_OPEN"
  | "INVALID_VCT"
  | "INVALID_IMAGE"
  | "INVALID_PDF"
  | "PAGE_OUT_OF_RANGE"
  | "FONT_NOT_FOUND"
  | "NOTHING_TO_UNDO"
  | "NOTHING_TO_REDO"
  | "EDITOR_UNAVAILABLE"
  | "EXPORT_FAILED"
  | "INVALID_DPI";

export class VectorError extends Error {
  readonly code: VectorErrorCode;
  readonly detail: string | undefined;

  constructor(code: VectorErrorCode, detail?: string) {
    super(detail === undefined ? code : `${code}: ${detail}`);
    this.name = "VectorError";
    this.code = code;
    this.detail = detail;
  }
}
