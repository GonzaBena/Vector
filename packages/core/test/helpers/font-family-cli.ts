// Run by opentype-node.test.ts in a plain Node process (`node --import tsx`), outside vitest's
// transform: loads a font through FontLibrary and prints its family.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { FontLibrary } from "../../src/text/fonts";

const bytes = new Uint8Array(readFileSync(resolve(import.meta.dirname, "../fixtures/fonts/NotoSans-Regular.ttf")));
console.log(new FontLibrary().add("f1", bytes).family);
