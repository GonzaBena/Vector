import type { Artboard, Asset, Bleed, BlendMode, GuideLine, Layer, SceneNode, Variable, VectorDocument } from "../model/types";

export type Command =
  | { type: "createNode"; parentId: string; index?: number; node: SceneNode } // no index → append
  | { type: "updateNode"; id: string; patch: Record<string, unknown> }
  | { type: "deleteNode"; id: string }
  | { type: "moveNode"; id: string; parentId: string; index: number }
  | { type: "createLayer"; layer: Layer; index?: number }
  | {
      type: "updateLayer";
      id: string;
      patch: Partial<Pick<Layer, "name" | "visible" | "locked">> & {
        labelColor?: string | null;
        blendMode?: BlendMode | null;
      };
    }
  | { type: "deleteLayer"; id: string }
  | { type: "moveLayer"; id: string; index: number }
  | { type: "addVariable"; variable: Variable; index?: number } // no index → append
  | { type: "setVariable"; name: string; value: Variable["value"] }
  | { type: "removeVariable"; name: string }
  | { type: "addAsset"; asset: Asset }
  | { type: "removeAsset"; id: string }
  | {
      type: "updateDocument";
      // `guides: null` removes the list (the document then has no guides at all).
      // `bleed: null` removes the bleed.
      patch: Partial<Pick<VectorDocument, "name" | "page" | "colorMode" | "isTemplate" | "metadata">> & {
        guides?: GuideLine[] | null;
        bleed?: Bleed | null;
      };
    }
  // Artboards. The first one (index 0) is the page: it can be resized and renamed but not moved or
  // removed here; `edit/artboards.ts` has the helpers that move the origin.
  | { type: "addArtboard"; artboard: Artboard; index?: number } // no index → append; never before the first
  | { type: "removeArtboard"; id: string }
  | { type: "updateArtboard"; id: string; patch: Partial<Omit<Artboard, "id">> }
  | { type: "batch"; label?: string; commands: Command[] };

export type CommandErrorCode =
  | "NODE_NOT_FOUND"
  | "INVALID_PARENT"
  | "VARIABLE_NOT_FOUND"
  | "VARIABLE_EXISTS"
  | "ASSET_NOT_FOUND"
  | "ASSET_IN_USE"
  | "ARTBOARD_NOT_FOUND"
  | "INVALID_VALUE"
  | "DUPLICATE_ID"
  | "INVALID_COMMAND";

export class CommandError extends Error {
  readonly code: CommandErrorCode;
  readonly detail?: string;

  constructor(code: CommandErrorCode, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "CommandError";
    this.code = code;
    if (detail !== undefined) this.detail = detail;
  }
}
