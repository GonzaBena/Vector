import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  History,
  FontLibrary,
  cmyk,
  createDocument,
  createGroup,
  createImage,
  createRect,
  createText,
  exportPdf,
  exportSvg,
  readVct,
  resolveDocument,
  writeVct,
  type Command,
} from "../src/index";
import { pageContent } from "./helpers/pdf-content";

const read = (p: string) => new Uint8Array(readFileSync(fileURLToPath(new URL(`./fixtures/${p}`, import.meta.url))));
const png = read("images/red-4x2.png");
const ttf = read("fonts/NotoSans-Regular.ttf");

function buildBox(): { history: History; layerId: string } {
  const doc = createDocument({ name: "Caja", width: 300, height: 200, colorMode: "cmyk" });
  const layerId = doc.layers[0]!.id;
  const history = new History(doc);
  const run = (c: Command) => history.execute(c);

  run({ type: "addAsset", asset: { id: "foto", kind: "image", mime: "image/png", path: "assets/foto.png", name: "foto", width: 4, height: 2 } });
  run({ type: "addAsset", asset: { id: "noto", kind: "font", mime: "font/ttf", path: "assets/noto.ttf", name: "Noto Sans", family: "Noto Sans", weight: 400, style: "normal" } });
  run({ type: "addVariable", variable: { name: "numero", type: "text", value: "07" } });
  run({ type: "addVariable", variable: { name: "nombre", type: "text", value: "TETE" } });
  run({ type: "addVariable", variable: { name: "fondo", type: "color", value: cmyk(55, 0, 90, 20) } });
  run({ type: "addVariable", variable: { name: "foto", type: "image", value: "foto" } });

  const black = cmyk(0, 0, 0, 100);
  const die = createRect(
    { width: 300, height: 200, style: { fill: null, stroke: { color: black, width: 0.25, cap: "butt", join: "miter", dash: [] } } },
    "cmyk",
  );
  const bg = createRect({ width: 300, height: 200, bindings: [{ property: "style.fill", variable: "fondo" }] }, "cmyk");
  const mask = createRect({ width: 40, height: 60 }, "cmyk");
  const img = createImage("foto", { width: 40, height: 60, bindings: [{ property: "asset", variable: "foto" }] }, "cmyk");
  const clip = createGroup([mask, img], { clip: true });
  const box = { mode: "box" as const, width: 30, height: 10 };
  const t1 = createText({ ...box, content: "{{numero}}" }, "cmyk");
  const t2 = createText({ ...box, content: "{{nombre}}", transform: { x: 0, y: 12, rotation: 0, scaleX: 1, scaleY: 1 } }, "cmyk");
  for (const node of [die, bg, clip, t1, t2]) run({ type: "createNode", parentId: layerId, node });

  run({ type: "setVariable", name: "numero", value: "08" });
  run({ type: "setVariable", name: "nombre", value: "BARTOLOMEO" });
  return { history, layerId };
}

describe("e2e: caja", () => {
  it("builds, saves, reloads and exports a box", async () => {
    const { history } = buildBox();
    const assets = new Map([
      ["foto", png],
      ["noto", ttf],
    ]);
    const bytes = writeVct({ document: history.doc, assets });
    const back = readVct(bytes);
    expect(back.document).toEqual(history.doc);
    expect(back.assets.get("foto")).toEqual(png);
    expect(back.assets.get("noto")).toEqual(ttf);

    const fonts = new FontLibrary();
    fonts.add("noto", back.assets.get("noto")!);
    const { issues } = resolveDocument(back.document, fonts);
    const bad = issues.filter((i) => ["missing_variable", "missing_font", "type_mismatch"].includes(i.kind));
    expect(bad).toEqual([]);

    const pdf = await exportPdf(back.document, { assets: back.assets, fonts });
    expect(await pageContent(pdf)).toContain("0.55 0 0.9 0.2 k");
    const svg = exportSvg(back.document, { assets: back.assets, fonts });
    expect(svg).toContain("clipPath");

    history.undo();
    history.undo();
    const vars = Object.fromEntries(history.doc.variables.map((v) => [v.name, v.value]));
    expect(vars["numero"]).toBe("07");
    expect(vars["nombre"]).toBe("TETE");
  });
});
