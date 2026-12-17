// Minimal typings for the parts of opentype.js used by the core (no DOM references).
declare module "opentype.js" {
  export type PathCommand = Record<string, number | string>;
  export type RenderOptions = {
    kerning?: boolean;
    letterSpacing?: number;
    tracking?: number;
    features?: Record<string, boolean>;
  };
  export class Path {
    commands: PathCommand[];
  }
  export class Glyph {
    index: number;
    advanceWidth?: number;
    getPath(x?: number, y?: number, fontSize?: number, options?: RenderOptions, font?: Font): Path;
  }
  export class Font {
    unitsPerEm: number;
    ascender: number;
    descender: number;
    names: Record<string, unknown>;
    tables: Record<string, unknown>;
    charToGlyphIndex(s: string): number;
    getAdvanceWidth(text: string, fontSize?: number, options?: RenderOptions): number;
    getPath(text: string, x: number, y: number, fontSize?: number, options?: RenderOptions): Path;
    stringToGlyphs(text: string, options?: RenderOptions): Glyph[];
    getKerningValue(left: Glyph, right: Glyph): number;
  }
  export function parse(buffer: ArrayBuffer): Font;
}
