// Minimal typings for the parts of opentype.js used by the core (no DOM references).
declare module "opentype.js" {
  export type PathCommand = Record<string, number | string>;
  export class Path {
    commands: PathCommand[];
  }
  export class Glyph {
    advanceWidth?: number;
  }
  export class Font {
    unitsPerEm: number;
    ascender: number;
    descender: number;
    names: Record<string, unknown>;
    tables: Record<string, unknown>;
    getAdvanceWidth(text: string, fontSize?: number): number;
    getPath(text: string, x: number, y: number, fontSize?: number): Path;
    stringToGlyphs(text: string): Glyph[];
    getKerningValue(left: Glyph, right: Glyph): number;
  }
  export function parse(buffer: ArrayBuffer): Font;
}
