import { afterEach, describe, it, expect } from "vitest";
import * as fsp from "node:fs/promises";
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PDFDocument } from "pdf-lib";
import { createDocument, createGroup, createImage, createReference, createRect, createText, type SceneNode, type SummaryNode, type VctFile } from "@vector/core";
import { SystemFonts } from "../src/fonts/system";
import { DocumentSession } from "../src/session";
import { parseOperation, toVectorError, VectorError } from "../src/protocol";
import { CommandError, ExportError, VctError } from "@vector/core";

const fontFx = (n: string) => fileURLToPath(new URL(`../../core/test/fixtures/fonts/${n}`, import.meta.url));
const imgFx = (n: string) => fileURLToPath(new URL(`../../core/test/fixtures/images/${n}`, import.meta.url));

const systemFonts = () =>
  new SystemFonts([
    { family: "Noto Sans", weight: 400, style: "normal", path: fontFx("NotoSans-Regular.ttf") },
    { family: "Noto Sans", weight: 700, style: "normal", path: fontFx("NotoSans-Bold.ttf") },
  ]);

const P = "/tmp/doc.vct";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});
async function tmp(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "vector-session-"));
  dirs.push(dir);
  return dir;
}

function newFile(): VctFile {
  return { document: createDocument({ name: "Caja", width: 300, height: 200, colorMode: "cmyk" }), assets: new Map() };
}

function session(file: VctFile = newFile(), files: Record<string, Uint8Array> = {}) {
  return new DocumentSession(file, {
    systemFonts: systemFonts(),
    readFile: async (p) => {
      const hit = files[p];
      if (hit) return hit;
      return new Uint8Array(await readFile(p));
    },
  });
}

function flat(nodes: SummaryNode[] | undefined): SummaryNode[] {
  return (nodes ?? []).flatMap((n) => [n, ...flat(n.children)]);
}

function nodeIn(s: DocumentSession, id: string): SceneNode | undefined {
  const walk = (ns: SceneNode[]): SceneNode | undefined => {
    for (const n of ns) {
      if (n.id === id) return n;
      if (n.type === "group") {
        const hit = walk(n.children);
        if (hit) return hit;
      }
    }
    return undefined;
  };
  for (const l of s.file.document.layers) {
    const hit = walk(l.children);
    if (hit) return hit;
  }
  return undefined;
}

async function rejects(p: Promise<unknown>, code: string): Promise<VectorError> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(VectorError);
    expect((e as VectorError).code).toBe(code);
    return e as VectorError;
  }
  throw new Error(`expected ${code}`);
}

async function makePdf(pages = 1): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  for (let i = 0; i < pages; i++) pdf.addPage([595.28, 841.89]);
  return pdf.save();
}

describe("createNode", () => {
  it("creates a rect in the first layer with a CMYK default fill", async () => {
    const s = session();
    const r = await s.apply({ op: "createNode", path: P, node: { type: "rect", width: 20 } });
    expect(r.ids).toHaveLength(1);
    const id = r.ids![0]!;
    expect(flat(r.summary.layers).map((n) => n.id)).toContain(id);
    const node = nodeIn(s, id)!;
    expect(node.type).toBe("rect");
    expect(node.style.fill?.space).toBe("cmyk");
    expect(s.dirty).toBe(true);
  });

  it("keeps a given id and merges a partial transform", async () => {
    const s = session();
    const r = await s.apply({ op: "createNode", path: P, node: { type: "ellipse", id: "e1", transform: { x: 5 } } });
    expect(r.ids).toEqual(["e1"]);
    expect(nodeIn(s, "e1")!.transform).toMatchObject({ x: 5, y: 0, rotation: 0, scaleX: 1 });
  });

  it("rejects unknown keys with INVALID_COMMAND and changes nothing", async () => {
    const s = session();
    const before = s.file.document;
    await rejects(s.apply({ op: "createNode", path: P, node: { type: "rect", foo: 1 } }), "INVALID_COMMAND");
    expect(s.file.document).toBe(before);
    expect(s.dirty).toBe(false);
    await rejects(s.apply({ op: "undo", path: P }), "NOTHING_TO_UNDO");
  });

  it("condenses zod details into short path: message lines", async () => {
    const s = session();
    const { ids } = await s.apply({ op: "createNode", path: P, node: { type: "rect" } });
    // core's updateNode reports the raw zod issue JSON; the session must condense it
    const e = await rejects(s.apply({ op: "updateNode", path: P, id: ids![0]!, patch: { width: -5, opacity: 7 } }), "INVALID_COMMAND");
    expect(e.detail).toMatch(/^INVALID_VALUE: \w+: /);
    expect(e.detail).toMatch(/(^|\n|: )width: Too small/);
    expect(e.detail).toMatch(/(^|\n|: )opacity: Too big/);
    expect(e.detail).not.toContain("[");
    expect(e.detail!.length).toBeLessThanOrEqual(320);
  });

  it("rejects group children with INVALID_OPERATION", async () => {
    const s = session();
    await rejects(s.apply({ op: "createNode", path: P, node: { type: "group", children: [] } }), "INVALID_OPERATION");
  });

  it("creates a layer when the document has none", async () => {
    const f = newFile();
    f.document.layers = [];
    const s = session(f);
    const r = await s.apply({ op: "createNode", path: P, node: { type: "rect" } });
    expect(s.file.document.layers).toHaveLength(1);
    expect(s.file.document.layers[0]!.name).toBe("Capa 1");
    expect(s.file.document.layers[0]!.children[0]!.id).toBe(r.ids![0]);
    await s.apply({ op: "undo", path: P });
    expect(s.file.document.layers).toHaveLength(0);
  });
});

describe("fonts", () => {
  it("embeds the font of a new text and one undo removes both", async () => {
    const s = session();
    const r = await s.apply({
      op: "createNode",
      path: P,
      node: { type: "text", content: "Hola", font: { family: "Noto Sans", weight: 700, style: "normal", size: 12 } },
    });
    const fonts = Object.values(s.file.document.assets).filter((a) => a.kind === "font");
    expect(fonts).toHaveLength(1);
    expect(fonts[0]).toMatchObject({ family: "Noto Sans", weight: 700 });
    expect(s.file.assets.get(fonts[0]!.id)?.byteLength).toBeGreaterThan(1000);
    expect(flat(r.summary.layers).find((n) => n.type === "text")?.text).toBe("Hola");
    await s.apply({ op: "undo", path: P });
    expect(Object.keys(s.file.document.assets)).toHaveLength(0);
    expect(s.file.document.layers[0]!.children).toHaveLength(0);
    expect(s.file.assets.size).toBe(0);
  });

  it("FONT_NOT_FOUND for an unknown family and nothing changes", async () => {
    const s = session();
    const before = s.file.document;
    await rejects(
      s.apply({ op: "createNode", path: P, node: { type: "text", font: { family: "No Existe", weight: 400, style: "normal", size: 12 } } }),
      "FONT_NOT_FOUND",
    );
    expect(s.file.document).toBe(before);
    expect(s.dirty).toBe(false);
  });

  it("canonicalizes a lowercase family", async () => {
    const s = session();
    const r = await s.apply({
      op: "createNode",
      path: P,
      node: { type: "text", font: { family: "noto sans", weight: 400, style: "normal", size: 12 } },
    });
    const node = nodeIn(s, r.ids![0]!);
    expect(node?.type === "text" && node.font.family).toBe("Noto Sans");
    expect(Object.values(s.file.document.assets).some((a) => a.kind === "font")).toBe(true);
  });

  it("embeds the new face when updateNode changes the weight, in one history entry", async () => {
    const s = session();
    const r = await s.apply({ op: "createNode", path: P, node: { type: "text", content: "x" } });
    const id = r.ids![0]!;
    expect(Object.keys(s.file.document.assets)).toHaveLength(1);
    await s.apply({ op: "updateNode", path: P, id, patch: { font: { family: "noto sans", weight: 700, style: "normal", size: 12 } } });
    const node = nodeIn(s, id);
    expect(node?.type === "text" && node.font).toMatchObject({ family: "Noto Sans", weight: 700 });
    expect(Object.values(s.file.document.assets).map((a) => a.weight).sort()).toEqual([400, 700]);
    await s.apply({ op: "undo", path: P });
    expect(Object.keys(s.file.document.assets)).toHaveLength(1);
    const back = nodeIn(s, id);
    expect(back?.type === "text" && back.font.weight).toBe(400);
  });

  it("updateNode with a partial font keeps the family and embeds Bold", async () => {
    const s = session();
    const id = (await s.apply({ op: "createNode", path: P, node: { type: "text", content: "x" } })).ids![0]!;
    await s.apply({ op: "updateNode", path: P, id, patch: { font: { weight: 700 } } });
    const node = nodeIn(s, id);
    expect(node?.type === "text" && node.font).toEqual({ family: "Noto Sans", weight: 700, style: "normal", size: 12 });
    expect(Object.values(s.file.document.assets).map((a) => a.weight).sort()).toEqual([400, 700]);
  });

  it("export embeds missing fonts silently without pushing undo or dirtying a clean session", async () => {
    const f = newFile();
    f.document.layers[0]!.children.push(createText({ content: "Hola" }, "cmyk"));
    const s = session(f);
    const dir = await tmp();
    await s.apply({ op: "export", path: P, format: "svg", outPath: join(dir, "a.svg") });
    expect(Object.values(s.file.document.assets).filter((a) => a.kind === "font")).toHaveLength(1);
    expect(s.dirty).toBe(false);
    await rejects(s.apply({ op: "undo", path: P }), "NOTHING_TO_UNDO");
  });
});

describe("edits", () => {
  it("a linked isometric view follows edits, variables and undo", async () => {
    const s = session();
    const id = (await s.apply({ op: "createNode", path: P, node: { type: "rect", width: 20, height: 20, extrude: { height: 10, base: 0 } } })).ids![0]!;
    const view = (
      await s.apply({ op: "createNode", path: P, node: { type: "group", isoView: { sourceIds: [id], corner: "se", scale: 1, shading: "soft" } } })
    ).ids![0]!;
    const height = async () => Math.round((await s.apply({ op: "getNode", path: P, id: view })).bounds!.height);
    expect(await height()).toBe(30); // 20 mm of footprint depth + 10 mm of height
    await s.apply({ op: "updateNode", path: P, id, patch: { extrude: { height: 25, base: 0 } } });
    expect(await height()).toBe(45);
    await s.apply({ op: "undo", path: P });
    expect(await height()).toBe(30);
    await s.apply({ op: "addVariable", path: P, variable: { name: "alto", type: "number", value: 40 } });
    await s.apply({ op: "bindVariable", path: P, id, property: "extrude.height", variable: "alto" });
    expect(await height()).toBe(60);
    await s.apply({ op: "setVariable", path: P, name: "alto", value: 5 });
    expect(await height()).toBe(25);
  });

  it("updateNode of an unknown id → NODE_NOT_FOUND", async () => {
    await rejects(session().apply({ op: "updateNode", path: P, id: "nope", patch: { opacity: 0.5 } }), "NODE_NOT_FOUND");
  });

  it("setVariable + bindVariable are reflected in the summary; binding replaced by property", async () => {
    const s = session();
    const { ids } = await s.apply({ op: "createNode", path: P, node: { type: "rect" } });
    const id = ids![0]!;
    await s.apply({ op: "addVariable", path: P, variable: { name: "fondo", type: "color", value: { space: "cmyk", c: 0, m: 0, y: 0, k: 0, a: 1 } } });
    await s.apply({ op: "addVariable", path: P, variable: { name: "otro", type: "color", value: { space: "cmyk", c: 0, m: 0, y: 0, k: 0, a: 1 } } });
    await s.apply({ op: "setVariable", path: P, name: "fondo", value: { space: "cmyk", c: 100, m: 0, y: 0, k: 0, a: 1 } });
    await s.apply({ op: "bindVariable", path: P, id, property: "style.fill", variable: "otro" });
    const r = await s.apply({ op: "bindVariable", path: P, id, property: "style.fill", variable: "fondo" });
    expect(r.summary.variables.find((v) => v.name === "fondo")?.value).toMatchObject({ c: 100 });
    expect(flat(r.summary.layers).find((n) => n.id === id)?.bindings).toEqual([{ property: "style.fill", variable: "fondo" }]);
  });

  it("bindVariable to a missing variable → INVALID_COMMAND", async () => {
    const s = session();
    const { ids } = await s.apply({ op: "createNode", path: P, node: { type: "rect" } });
    const e = await rejects(s.apply({ op: "bindVariable", path: P, id: ids![0]!, property: "style.fill", variable: "nada" }), "INVALID_COMMAND");
    expect(e.detail).toContain("VARIABLE_NOT_FOUND");
  });

  it("groupNodes with clip makes one group holding both ids", async () => {
    const s = session();
    const a = (await s.apply({ op: "createNode", path: P, node: { type: "rect" } })).ids![0]!;
    const b = (await s.apply({ op: "createNode", path: P, node: { type: "ellipse" } })).ids![0]!;
    const r = await s.apply({ op: "groupNodes", path: P, ids: [a, b], clip: true });
    const g = nodeIn(s, r.ids![0]!);
    expect(g?.type).toBe("group");
    if (g?.type !== "group") throw new Error();
    expect(g.clip).toBe(true);
    expect(g.children.map((c) => c.id)).toEqual([a, b]);
    await s.apply({ op: "undo", path: P });
    expect(s.file.document.layers[0]!.children.map((c) => c.id)).toEqual([a, b]);
  });

  it("reorderNode within the current parent; deleteNode", async () => {
    const s = session();
    const a = (await s.apply({ op: "createNode", path: P, node: { type: "rect" } })).ids![0]!;
    const b = (await s.apply({ op: "createNode", path: P, node: { type: "rect" } })).ids![0]!;
    await s.apply({ op: "reorderNode", path: P, id: b, index: 0 });
    expect(s.file.document.layers[0]!.children.map((c) => c.id)).toEqual([b, a]);
    await s.apply({ op: "deleteNode", path: P, id: a });
    expect(s.file.document.layers[0]!.children.map((c) => c.id)).toEqual([b]);
  });

  it("undo with no history → NOTHING_TO_UNDO; redo → NOTHING_TO_REDO; undo/redo return the summary", async () => {
    const s = session();
    await rejects(s.apply({ op: "undo", path: P }), "NOTHING_TO_UNDO");
    await rejects(s.apply({ op: "redo", path: P }), "NOTHING_TO_REDO");
    await s.apply({ op: "createNode", path: P, node: { type: "rect" } });
    s.markSaved();
    expect(s.dirty).toBe(false);
    const u = await s.apply({ op: "undo", path: P });
    expect(flat(u.summary.layers)).toHaveLength(1);
    expect(s.dirty).toBe(true);
    const r = await s.apply({ op: "redo", path: P });
    expect(flat(r.summary.layers)).toHaveLength(2);
  });

  it("a failed batch leaves doc, history and bytes untouched", async () => {
    const s = session();
    const before = s.file.document;
    await rejects(
      s.apply({ op: "importImage", path: P, imagePath: imgFx("red-4x2.png"), parentId: "nope" }),
      "NODE_NOT_FOUND",
    );
    expect(s.file.document).toBe(before);
    expect((s as unknown as { bytes: Map<string, Uint8Array> }).bytes.size).toBe(0);
    await rejects(s.apply({ op: "undo", path: P }), "NOTHING_TO_UNDO");
  });
});

describe("reads", () => {
  it("summary and getNode", async () => {
    const s = session();
    const id = (await s.apply({ op: "createNode", path: P, node: { type: "rect", width: 20, height: 10, transform: { x: 5, y: 6 } } })).ids![0]!;
    const sum = await s.apply({ op: "summary", path: P });
    expect(sum.summary.page).toEqual({ width: 300, height: 200 });
    const g = await s.apply({ op: "getNode", path: P, id });
    expect(g.node.id).toBe(id);
    expect(g.bounds).toMatchObject({ x: 5, y: 6, width: 20, height: 10 });
    await rejects(s.apply({ op: "getNode", path: P, id: "nope" }), "NODE_NOT_FOUND");
  });

  it("getNode resolves interpolated text", async () => {
    const s = session();
    await s.apply({ op: "addVariable", path: P, variable: { name: "nombre", type: "text", value: "Goku" } });
    const id = (await s.apply({ op: "createNode", path: P, node: { type: "text", content: "Hola {{nombre}}" } })).ids![0]!;
    const g = await s.apply({ op: "getNode", path: P, id });
    expect(g.resolved?.text).toBe("Hola Goku");
  });
});

describe("render and export", () => {
  it("renderPreview returns a PNG at 96 dpi", async () => {
    const r = await session().apply({ op: "renderPreview", path: P });
    const png = Buffer.from(r.png, "base64");
    expect([...png.subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
    expect(r.width).toBe(Math.round((300 / 25.4) * 96));
    expect(r.height).toBe(Math.round((200 / 25.4) * 96));
    expect(r.dpi).toBe(96);
  });

  it("exports pdf, svg and png", async () => {
    const s = session();
    await s.apply({ op: "createNode", path: P, node: { type: "rect" } });
    const dir = await tmp();
    for (const format of ["pdf", "svg", "png"] as const) {
      const outPath = join(dir, `out.${format}`);
      const r = await s.apply({ op: "export", path: P, format, outPath });
      expect(r.outPath).toBe(outPath);
      expect((await stat(outPath)).size).toBe(r.bytes);
    }
    const pdf = await PDFDocument.load(await readFile(join(dir, "out.pdf")));
    const box = pdf.getPage(0).getMediaBox();
    expect(box.width).toBeCloseTo(850.394, 2);
    expect(box.height).toBeCloseTo(566.929, 2);
    expect((await readFile(join(dir, "out.svg"), "utf8")).startsWith("<")).toBe(true);
    const png = await readFile(join(dir, "out.png"));
    expect([...png.subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
  });

  it("PNG export of a 500 mm page honours 300 dpi and reports it", async () => {
    const f = newFile();
    f.document.page = { width: 500, height: 100 };
    const dir = await tmp();
    const outPath = join(dir, "big.png");
    const r = await session(f).apply({ op: "export", path: P, format: "png", outPath });
    expect(r.dpi).toBe(300);
    const png = await readFile(outPath);
    expect(png.readUInt32BE(16)).toBe(5906);
  });

  it("exports one PDF page per artboard, or just the chosen ones; svg and png take one artboard", async () => {
    const f = newFile();
    f.document.artboards.push({ id: "lomo", name: "Lomo", x: 320, y: 0, width: 50, height: 80 });
    const dir = await tmp();
    const s = session(f);
    const pdfPath = join(dir, "all.pdf");
    await s.apply({ op: "export", path: P, format: "pdf", outPath: pdfPath });
    expect((await PDFDocument.load(await readFile(pdfPath))).getPageCount()).toBe(2);

    const onePath = join(dir, "one.pdf");
    await s.apply({ op: "export", path: P, format: "pdf", outPath: onePath, artboards: ["lomo"] });
    const one = (await PDFDocument.load(await readFile(onePath))).getPage(0);
    expect(one.getWidth()).toBeCloseTo((50 * 72) / 25.4, 2);

    const svgPath = join(dir, "lomo.svg");
    await s.apply({ op: "export", path: P, format: "svg", outPath: svgPath, artboards: ["lomo"] });
    expect(await readFile(svgPath, "utf8")).toContain('viewBox="320 0 50 80"');

    const pngPath = join(dir, "lomo.png");
    const r = await s.apply({ op: "export", path: P, format: "png", outPath: pngPath, artboards: ["lomo"], dpi: 254 });
    const png = await readFile(pngPath);
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([500, 800]);
    expect(r.dpi).toBe(254);

    await rejects(s.apply({ op: "export", path: P, format: "png", outPath: join(dir, "x.png"), artboards: ["nope"] }), "ARTBOARD_NOT_FOUND");
    await rejects(s.apply({ op: "export", path: P, format: "pdf", outPath: join(dir, "x.pdf"), artboards: ["nope"] }), "ARTBOARD_NOT_FOUND");
  });

  it("PNG export beyond 16384 px → EXPORT_FAILED and no file", async () => {
    const f = newFile();
    f.document.page = { width: 2000, height: 100 };
    const dir = await tmp();
    const outPath = join(dir, "huge.png");
    const e = await rejects(session(f).apply({ op: "export", path: P, format: "png", outPath }), "EXPORT_FAILED");
    expect(e.detail).toContain("300");
    expect(e.detail).toContain("208");
    expect(e.detail).toContain("16384");
    await expect(stat(outPath)).rejects.toThrow();
  });

  it("export is atomic: a failed rename leaves no .tmp", async () => {
    const dir = await tmp();
    const outPath = join(dir, "target.svg");
    await writeFile(outPath, "old");
    const s = new DocumentSession(newFile(), {
      systemFonts: systemFonts(),
      readFile: async (p) => new Uint8Array(await readFile(p)),
      fs: {
        ...fsp,
        rename: async () => {
          throw new Error("EIO: rename failed");
        },
      },
    });
    const e = await rejects(s.apply({ op: "export", path: P, format: "svg", outPath }), "WRITE_FAILED");
    expect(e.detail).toContain("rename failed");
    expect(await readdir(dir)).toEqual(["target.svg"]);
    expect(await readFile(outPath, "utf8")).toBe("old");
  });

  it("export to a missing directory → EXPORT_FAILED", async () => {
    await rejects(
      session().apply({ op: "export", path: P, format: "svg", outPath: "/nonexistent-dir-xyz/a.svg" }),
      "EXPORT_FAILED",
    );
  });
});

describe("imports", () => {
  it("importImage sizes from 300 dpi and stores the bytes", async () => {
    const s = session();
    const r = await s.apply({ op: "importImage", path: P, imagePath: imgFx("red-4x2.png"), x: 3 });
    const node = nodeIn(s, r.ids![0]!);
    expect(node?.type).toBe("image");
    if (node?.type !== "image") throw new Error();
    expect(node.width).toBeCloseTo((4 * 25.4) / 300, 6);
    expect(node.height).toBeCloseTo((2 * 25.4) / 300, 6);
    expect(node.transform.x).toBe(3);
    const asset = s.file.document.assets[node.asset]!;
    expect(asset).toMatchObject({ kind: "image", mime: "image/png", path: `assets/${node.asset}.png`, name: "red-4x2.png", width: 4, height: 2 });
    expect(s.file.assets.get(node.asset)?.byteLength).toBeGreaterThan(0);
  });

  it("importImage caps the 300 dpi width at maxWidth, keeping the aspect ratio; a larger maxWidth changes nothing", async () => {
    const s = session();
    const r = await s.apply({ op: "importImage", path: P, imagePath: imgFx("red-4x2.png"), maxWidth: 0.2 });
    const node = nodeIn(s, r.ids![0]!);
    expect(node?.type === "image" && [node.width, node.height]).toEqual([0.2, 0.1]);
    const r2 = await s.apply({ op: "importImage", path: P, imagePath: imgFx("red-4x2.png"), maxWidth: 100 });
    const n2 = nodeIn(s, r2.ids![0]!);
    expect(n2?.type === "image" && n2.width).toBeCloseTo((4 * 25.4) / 300, 6);
    const r3 = await s.apply({ op: "importImage", path: P, imagePath: imgFx("red-4x2.png"), width: 40, maxWidth: 10 });
    const n3 = nodeIn(s, r3.ids![0]!);
    expect(n3?.type === "image" && n3.width).toBe(40);
  });

  it("importImage with an explicit width keeps the aspect ratio", async () => {
    const s = session();
    const r = await s.apply({ op: "importImage", path: P, imagePath: imgFx("red-4x2.png"), width: 40 });
    const node = nodeIn(s, r.ids![0]!);
    expect(node?.type === "image" && [node.width, node.height]).toEqual([40, 20]);
  });

  it("undo then redo of importImage keeps the same bytes; file.assets excludes undone assets", async () => {
    const s = session();
    const r = await s.apply({ op: "importImage", path: P, imagePath: imgFx("red-4x2.png") });
    const node = nodeIn(s, r.ids![0]!);
    if (node?.type !== "image") throw new Error();
    const bytes = s.file.assets.get(node.asset);
    await s.apply({ op: "undo", path: P });
    expect(s.file.assets.has(node.asset)).toBe(false);
    await s.apply({ op: "redo", path: P });
    expect(s.file.assets.get(node.asset)).toBe(bytes);
  });

  it("importImage of a non-image → INVALID_IMAGE", async () => {
    const s = session(newFile(), { "/x/fake.png": new TextEncoder().encode("hello world") });
    await rejects(s.apply({ op: "importImage", path: P, imagePath: "/x/fake.png" }), "INVALID_IMAGE");
  });

  it("importImage, renderPreview and export support WebP images", async () => {
    const { createCanvas } = await import("@napi-rs/canvas");
    const c = createCanvas(8, 4);
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#ff0000";
    ctx.fillRect(0, 0, 8, 4);
    const webp = new Uint8Array(await c.encode("webp"));

    const s = session(newFile(), { "/x/red.webp": webp });
    const imp = (await s.apply({ op: "importImage", path: P, imagePath: "/x/red.webp" })) as { assetId: string };
    expect(s.file.document.assets[imp.assetId]).toMatchObject({ mime: "image/webp", path: `assets/${imp.assetId}.webp`, width: 8, height: 4 });

    const preview = (await s.apply({ op: "renderPreview", path: P, dpi: 72 })) as { png: string };
    expect(preview.png.length).toBeGreaterThan(20);

    const outDir = await mkdtemp(join(tmpdir(), "vector-webp-"));
    const pdfOut = join(outDir, "out.pdf");
    const svgOut = join(outDir, "out.svg");
    const pngOut = join(outDir, "out.png");
    await s.apply({ op: "export", path: P, format: "pdf", outPath: pdfOut });
    await s.apply({ op: "export", path: P, format: "svg", outPath: svgOut });
    await s.apply({ op: "export", path: P, format: "png", outPath: pngOut });
    expect((await readFile(pdfOut)).subarray(0, 5).toString()).toBe("%PDF-");
    expect(await readFile(svgOut, "utf8")).toContain("data:image/webp;base64,");
    expect((await readFile(pngOut)).subarray(0, 4)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  });

  it("importImage of a truncated PNG → INVALID_IMAGE", async () => {
    const png = new Uint8Array(await readFile(imgFx("red-4x2.png")));
    const s = session(newFile(), { "/x/cut.png": png.subarray(0, 20) });
    await rejects(s.apply({ op: "importImage", path: P, imagePath: "/x/cut.png" }), "INVALID_IMAGE");
  });

  it("importImage and importPdf take an optional history label (the operation's name by default)", async () => {
    const s = session(newFile(), { "/x/a4.pdf": await makePdf(1) });
    const stack = () => (s as unknown as { history: { undoStack: { label?: string }[] } }).history.undoStack;
    await s.apply(parseOperation({ op: "importImage", path: P, imagePath: imgFx("red-4x2.png"), label: "Importar" }) as never);
    expect(stack().at(-1)?.label).toBe("Importar");
    await s.apply(parseOperation({ op: "importPdf", path: P, pdfPath: "/x/a4.pdf", label: "Importar" }) as never);
    expect(stack().at(-1)?.label).toBe("Importar");
    await s.apply({ op: "importImage", path: P, imagePath: imgFx("red-4x2.png") });
    expect(stack().at(-1)?.label).toBe("importImage");
  });

  it("without parentId a new node goes to the first visible, unlocked layer; with none, a new Capa 1", async () => {
    const f = newFile();
    const [bottom] = f.document.layers;
    bottom!.locked = true;
    f.document.layers.push({ id: "top", name: "Arriba", visible: true, locked: false, children: [] });
    const s = session(f);
    const r = await s.apply({ op: "importImage", path: P, imagePath: imgFx("red-4x2.png") });
    expect(s.file.document.layers.find((l) => l.id === "top")!.children.map((n) => n.id)).toEqual(r.ids);
    expect(bottom!.children).toHaveLength(0);
    s.file.document.layers.find((l) => l.id === "top")!.visible = false;
    const r2 = await s.apply({ op: "importImage", path: P, imagePath: imgFx("red-4x2.png") });
    const made = s.file.document.layers.at(-1)!;
    expect(made.name).toBe("Capa 1");
    expect(made.children.map((n) => n.id)).toEqual(r2.ids);
  });

  it("importPdf makes a locked half-opaque A4 reference", async () => {
    const s = session(newFile(), { "/x/a4.pdf": await makePdf(2) });
    const r = await s.apply({ op: "importPdf", path: P, pdfPath: "/x/a4.pdf" });
    const node = nodeIn(s, r.ids![0]!);
    expect(node?.type).toBe("reference");
    if (node?.type !== "reference") throw new Error();
    expect(node.width).toBeCloseTo(210, 0);
    expect(node.height).toBeCloseTo(297, 0);
    expect(node).toMatchObject({ locked: true, opacity: 0.5, page: 1 });
    expect(s.file.document.assets[node.asset]).toMatchObject({ kind: "pdf", mime: "application/pdf", path: `assets/${node.asset}.pdf` });
    await rejects(s.apply({ op: "importPdf", path: P, pdfPath: "/x/a4.pdf", page: 3 }), "PAGE_OUT_OF_RANGE");
  });

  it("importPdf of garbage → INVALID_PDF", async () => {
    const s = session(newFile(), { "/x/bad.pdf": new TextEncoder().encode("nope") });
    await rejects(s.apply({ op: "importPdf", path: P, pdfPath: "/x/bad.pdf" }), "INVALID_PDF");
  });
});

describe("protocol", () => {
  it("parseOperation: relative path → INVALID_PATH", () => {
    expect(() => parseOperation({ op: "summary", path: "rel.vct" })).toThrow(expect.objectContaining({ code: "INVALID_PATH" }));
    expect(() => parseOperation({ op: "summary", path: "/abs/doc.txt" })).toThrow(expect.objectContaining({ code: "INVALID_PATH" }));
    expect(() => parseOperation({ op: "save", path: "/a.vct", saveAs: "b.vct" })).toThrow(expect.objectContaining({ code: "INVALID_PATH" }));
    expect(() => parseOperation({ op: "export", path: "/a.vct", format: "pdf", outPath: "out.pdf" })).toThrow(
      expect.objectContaining({ code: "INVALID_PATH" }),
    );
  });

  it("parseOperation: other problems → INVALID_OPERATION; valid ops parse", () => {
    expect(() => parseOperation({ op: "nope", path: "/a.vct" })).toThrow(expect.objectContaining({ code: "INVALID_OPERATION" }));
    expect(() => parseOperation({ op: "getNode", path: "/a.VCT" })).toThrow(expect.objectContaining({ code: "INVALID_OPERATION" }));
    expect(parseOperation({ op: "getNode", path: "/a.VCT", id: "x" })).toEqual({ op: "getNode", path: "/a.VCT", id: "x" });
    expect(parseOperation({ op: "export", path: "/a.vct", format: "png", outPath: "/o/x.png" })).toMatchObject({ op: "export" });
  });

  it("export outPath: document and recovery files are refused (INVALID_PATH)", () => {
    const exp = (outPath: string, format = "pdf") => () => parseOperation({ op: "export", path: "/a.vct", format, outPath });
    for (const bad of ["/a.vct", "/o/b.VCT", "/a.vct.autosave", "/a.vct.autosave.discarded", "/x.pdf.tmp", "/x.PDF.TMP"]) {
      expect(exp(bad), bad).toThrow(expect.objectContaining({ code: "INVALID_PATH" }));
    }
  });

  it("export outPath: the extension must match the format (case-insensitive)", () => {
    const exp = (format: string, outPath: string) => parseOperation({ op: "export", path: "/a.vct", format, outPath });
    expect(() => exp("png", "/o/x.pdf")).toThrow(expect.objectContaining({ code: "INVALID_PATH", detail: expect.stringContaining(".png") }));
    expect(() => exp("pdf", "/o/x")).toThrow(expect.objectContaining({ code: "INVALID_PATH", detail: expect.stringContaining(".pdf") }));
    expect(() => exp("svg", "/o/x.svg.png")).toThrow(expect.objectContaining({ code: "INVALID_PATH" }));
    expect(exp("pdf", "/o/X.PDF")).toMatchObject({ outPath: "/o/X.PDF" });
    expect(exp("svg", "/o/x.Svg")).toMatchObject({ format: "svg" });
    expect(exp("png", "/o/x.png")).toMatchObject({ format: "png" });
  });

  it("reorderNode rejects a negative index (INVALID_OPERATION)", () => {
    expect(() => parseOperation({ op: "reorderNode", path: "/a.vct", id: "n", index: -1 })).toThrow(
      expect.objectContaining({ code: "INVALID_OPERATION" }),
    );
    expect(parseOperation({ op: "reorderNode", path: "/a.vct", id: "n", index: 0 })).toMatchObject({ index: 0 });
  });

  it("setVariable requires a value", () => {
    expect(() => parseOperation({ op: "setVariable", path: "/a.vct", name: "x" })).toThrow(
      expect.objectContaining({ code: "INVALID_OPERATION" }),
    );
    expect(parseOperation({ op: "setVariable", path: "/a.vct", name: "x", value: 0 })).toMatchObject({ value: 0 });
  });

  it("export maps corrupt image to INVALID_IMAGE", async () => {
    const f = newFile();
    f.document.assets["img"] = { id: "img", kind: "image", mime: "image/png", path: "assets/img.png", name: "x.png" };
    f.assets.set("img", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]));
    f.document.layers[0]!.children.push(createImage("img", {}, "cmyk"));
    const dir = await tmp();
    await rejects(session(f).apply({ op: "export", path: P, format: "png", outPath: join(dir, "x.png") }), "INVALID_IMAGE");
  });

  it("session rejects file operations", async () => {
    await rejects(session().apply({ op: "close", path: P } as never), "INVALID_OPERATION");
  });

  it("toVectorError maps core errors", () => {
    expect(toVectorError(new CommandError("NODE_NOT_FOUND", "x"))).toMatchObject({ code: "NODE_NOT_FOUND", detail: "x" });
    expect(toVectorError(new CommandError("DUPLICATE_ID", "x"))).toMatchObject({ code: "INVALID_COMMAND", detail: "DUPLICATE_ID: x" });
    expect(toVectorError(new VctError("NOT_A_ZIP"))).toMatchObject({ code: "INVALID_VCT", detail: "NOT_A_ZIP" });
    expect(toVectorError(new ExportError("MISSING_FONT", "F"))).toMatchObject({ code: "FONT_NOT_FOUND" });
    expect(toVectorError(new ExportError("MISSING_ASSET", "a"))).toMatchObject({ code: "EXPORT_FAILED", detail: "MISSING_ASSET: a" });
    const v = new VectorError("NOT_OPEN");
    expect(toVectorError(v)).toBe(v);
    expect(toVectorError(new Error("boom"))).toMatchObject({ code: "INVALID_OPERATION", detail: "boom" });
  });
});

describe("importImage center / node:false", () => {
  it("center puts the node's bounds center there, and wins over x/y", async () => {
    const s = session();
    const r = await s.apply({
      op: "importImage", path: P, imagePath: imgFx("red-4x2.png"), width: 40, x: 7, y: 7, center: { x: 50, y: 50 },
    });
    const n = nodeIn(s, r.ids![0]!);
    if (n?.type !== "image") throw new Error();
    expect(n.transform.x + n.width / 2).toBeCloseTo(50, 6);
    expect(n.transform.y + n.height / 2).toBeCloseTo(50, 6);
  });

  it("node:false only adds the asset and returns assetId", async () => {
    const s = session();
    const r = await s.apply({ op: "importImage", path: P, imagePath: imgFx("red-4x2.png"), node: false });
    expect(r.assetId).toBeDefined();
    expect(r.ids ?? []).toEqual([]);
    expect(s.document.assets[r.assetId!]).toBeDefined();
    expect(s.file.assets.has(r.assetId!)).toBe(true);
    expect(s.document.layers.flatMap((l) => l.children)).toHaveLength(0);
  });
});

describe("pasteNodes", () => {
  const rect = (id: string) => ({ ...createRect({ width: 10, height: 10 }, "cmyk"), id });
  const png = async () => new Uint8Array(await readFile(imgFx("red-4x2.png")));
  const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");
  const imgNode = (id: string, asset: string) => ({ ...createImage(asset, { width: 4, height: 2 }, "cmyk"), id });
  const pa = (id: string, bytes: Uint8Array) => ({ id, kind: "image" as const, mime: "image/png", name: "x.png", data: b64(bytes) });
  const run = (s: DocumentSession, nodes: unknown[], assets: unknown[] = []) =>
    s.apply(parseOperation({ op: "pasteNodes", path: P, nodes, assets, label: "Pegar" }) as never) as Promise<any>;

  it("the history entry carries the operation's label", async () => {
    const s = session();
    await s.apply(parseOperation({ op: "pasteNodes", path: P, nodes: [rect("r1")], assets: [], label: "Importar" }) as never);
    const stack = (s as unknown as { history: { undoStack: { label?: string }[] } }).history.undoStack;
    expect(stack.at(-1)?.label).toBe("Importar");
  });

  it("pasting the same rect twice gives distinct ids", async () => {
    const s = session();
    const a = await run(s, [rect("r1")]);
    const b = await run(s, [rect("r1")]);
    expect(a.ids).toEqual(["r1"]);
    expect(b.ids[0]).not.toBe("r1");
    expect(flat(b.summary.layers).filter((n) => n.type === "rect")).toHaveLength(2);
  });

  it("pastes into a group at an explicit index preserving node order", async () => {
    const s = session();
    const group = { ...createGroup([rect("a"), rect("b")]), id: "g1" };
    await run(s, [group]);
    const res = (await s.apply(
      parseOperation({
        op: "pasteNodes",
        path: P,
        parentId: "g1",
        index: 1,
        nodes: [rect("p1"), rect("p2")],
        assets: [],
        label: "Pegar",
      }) as never,
    )) as { ids: string[] };
    const g = nodeIn(s, "g1");
    if (g?.type !== "group") throw new Error("expected group");
    expect(g.children.map((c) => c.id)).toEqual(["a", ...res.ids, "b"]);
  });

  it("adds the asset from another document once; repeating reuses it", async () => {
    const s = session();
    const bytes = await png();
    const a = await run(s, [imgNode("i1", "A1")], [pa("A1", bytes)]);
    expect(a.assetMap).toEqual({ A1: "A1" });
    expect(Object.keys(s.document.assets)).toEqual(["A1"]);
    expect(s.file.assets.get("A1")).toEqual(bytes);
    const b = await run(s, [imgNode("i1", "A1")], [pa("A1", bytes)]);
    expect(Object.keys(s.document.assets)).toEqual(["A1"]);
    expect(b.assetMap).toEqual({ A1: "A1" });
    const n = nodeIn(s, b.ids[0]);
    expect(n?.type === "image" && n.asset).toBe("A1");
  });

  it("same id with other bytes gets a new id and the pasted node points at it", async () => {
    const s = session();
    const bytes = await png();
    await run(s, [imgNode("i1", "A1")], [pa("A1", bytes)]);
    const other = new Uint8Array([...bytes, 0]);
    const r = await run(s, [imgNode("i2", "A1")], [pa("A1", other)]);
    const fresh = r.assetMap.A1;
    expect(fresh).not.toBe("A1");
    expect(Object.keys(s.document.assets)).toHaveLength(2);
    const n = nodeIn(s, r.ids[0]);
    expect(n?.type === "image" && n.asset).toBe(fresh);
    expect(s.file.assets.get(fresh)).toEqual(other);
  });

  it("remaps assets inside groups", async () => {
    const s = session();
    const bytes = await png();
    await run(s, [imgNode("i1", "A1")], [pa("A1", bytes)]);
    const group = { ...createGroup([imgNode("i9", "A1") as never]), id: "g1" };
    const other = new Uint8Array([...bytes, 1]);
    const r = await run(s, [group], [pa("A1", other)]);
    const g = nodeIn(s, r.ids[0]);
    if (g?.type !== "group") throw new Error(JSON.stringify(g));
    const child = g.children[0]!;
    expect(child.type === "image" && child.asset).toBe(r.assetMap.A1);
  });

  it("an unknown asset without bytes → ASSET_NOT_FOUND and nothing changes", async () => {
    const s = session();
    const before = s.version;
    const e = await rejects(run(s, [rect("r1"), imgNode("i1", "NOPE")]), "INVALID_COMMAND");
    expect(e.detail).toContain("ASSET_NOT_FOUND");
    expect(s.version).toBe(before);
    expect(s.document.layers.flatMap((l) => l.children)).toHaveLength(0);
  });

  it("one undo removes everything pasted", async () => {
    const s = session();
    const bytes = await png();
    await run(s, [rect("r1"), imgNode("i1", "A1")], [pa("A1", bytes)]);
    await s.apply({ op: "undo", path: P });
    expect(s.document.layers.flatMap((l) => l.children)).toHaveLength(0);
    expect(Object.keys(s.document.assets)).toHaveLength(0);
  });

  it("two nodes sharing an id in one paste get distinct ids", async () => {
    const s = session();
    const r = await run(s, [rect("dup"), rect("dup")]);
    expect(new Set(r.ids).size).toBe(2);
    expect(r.ids.every((i: string) => nodeIn(s, i))).toBe(true);
  });

  it("a collision only in a nested child clones the whole node", async () => {
    const s = session();
    await run(s, [rect("inner")]);
    const group = { ...createGroup([rect("inner") as never]), id: "g-new" };
    const r = await run(s, [group]);
    expect(r.ids[0]).not.toBe("g-new");
    const g = nodeIn(s, r.ids[0]);
    if (g?.type !== "group") throw new Error();
    expect(g.children[0]!.id).not.toBe("inner");
  });

  it("a malformed node is rejected and nothing changes", async () => {
    const s = session();
    const before = s.version;
    const e = await rejects(run(s, [{ type: "rect", id: "x" }]), "INVALID_OPERATION");
    expect(e.detail).toBeTruthy();
    expect(s.version).toBe(before);
    expect(s.document.layers.flatMap((l) => l.children)).toHaveLength(0);
  });

  it("invalid base64 → INVALID_OPERATION", async () => {
    const s = session();
    const before = s.version;
    await rejects(run(s, [imgNode("i1", "A1")], [{ ...pa("A1", await png()), data: "@@not base64!" }]), "INVALID_OPERATION");
    expect(s.version).toBe(before);
  });

  it("garbage bytes as image/png → INVALID_IMAGE and assets unchanged", async () => {
    const s = session();
    const before = s.version;
    await rejects(run(s, [imgNode("i1", "A1")], [pa("A1", new TextEncoder().encode("hello world"))]), "INVALID_IMAGE");
    expect(s.version).toBe(before);
    expect(s.file.assets.size).toBe(0);
    expect(Object.keys(s.document.assets)).toHaveLength(0);
  });

  it("jpeg bytes declared as image/png → INVALID_IMAGE", async () => {
    const s = session();
    await rejects(run(s, [imgNode("i1", "A1")], [pa("A1", new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0]))]), "INVALID_IMAGE");
  });

  it("a pdf asset that is not a pdf → INVALID_PDF", async () => {
    const s = session();
    const ref = { ...createReference("P1", {}, "cmyk"), id: "ref1" };
    const bad = { id: "P1", kind: "pdf" as const, mime: "application/pdf", name: "x.pdf", data: b64(new TextEncoder().encode("nope")) };
    await rejects(run(s, [ref], [bad]), "INVALID_PDF");
    expect(Object.keys(s.document.assets)).toHaveLength(0);
  });

  it("assets with ids like constructor / __proto__ behave", async () => {
    const s = session();
    const bytes = await png();
    const r = await run(s, [imgNode("i1", "constructor"), imgNode("i2", "__proto__")], [pa("constructor", bytes), pa("__proto__", bytes)]);
    expect(Object.keys(r.assetMap).sort()).toEqual(["__proto__", "constructor"]);
    expect(Object.keys(s.document.assets).sort()).toEqual(["__proto__", "constructor"]);
  });

  it("undo after pasteNodes leaves file.assets without the pasted asset", async () => {
    const s = session();
    await run(s, [imgNode("i1", "A1")], [pa("A1", await png())]);
    expect(s.file.assets.has("A1")).toBe(true);
    await s.apply({ op: "undo", path: P });
    expect(s.file.assets.has("A1")).toBe(false);
  });

  it("embeds the font of pasted text", async () => {
    const s = session();
    const t = { ...createText({}, "cmyk"), id: "t1", content: "hola", font: { ...createText({}, "cmyk").font, family: "Noto Sans" } };
    await run(s, [t]);
    expect(Object.values(s.document.assets).some((a) => a.kind === "font")).toBe(true);
  });
});

describe("plan 3c: silent embedFonts, PNG 64MP cap and importPdf by bytes", () => {
  it("embedFontsUnlocked does not push an undo entry or dirty a clean session", async () => {
    const f = newFile();
    const r = createRect({ width: 10 }, "cmyk");
    const t = createText({ content: "hola", font: { family: "Noto Sans", weight: 400, style: "normal", size: 12 } }, "cmyk");
    f.document.layers[0]!.children.push(r, t);
    const s = session(f);
    expect(s.dirty).toBe(false);
    // Edit a non-text node so the text's font is still NOT embedded yet.
    await s.apply({ op: "updateNode", path: P, id: r.id, patch: { width: 42 } });
    expect(Object.values(s.document.assets).some((a) => a.kind === "font")).toBe(false);
    s.markSaved();
    expect(s.dirty).toBe(false);

    await s.embedFontsUnlocked();
    expect(Object.values(s.document.assets).some((a) => a.kind === "font")).toBe(true);
    expect(s.dirty).toBe(false);

    // Undo immediately reverts the user's real edit (width: 42 -> 10), not embedFonts.
    await s.apply({ op: "undo", path: P });
    expect((nodeIn(s, r.id) as { width: number }).width).toBe(10);
    expect(Object.values(s.document.assets).some((a) => a.kind === "font")).toBe(true);
  });

  it("PNG export refuses pages over 64 MP even when each side is <= 16384 px", async () => {
    const f = { document: createDocument({ name: "Big", width: 1000, height: 1000, colorMode: "rgb" }), assets: new Map() };
    const dir = await tmp();
    // 1000 mm at 300 dpi = 11811 x 11811 px = ~139.5 MP (> 64 MP), each side < 16384
    const err = await rejects(
      session(f).apply({ op: "export", path: P, format: "png", dpi: 300, outPath: join(dir, "big.png") }),
      "EXPORT_FAILED",
    );
    expect(err.detail).toContain("64 MP");
  });

  it("importPdf accepts pdfData base64 + fileName + center", async () => {
    const { PDFDocument } = await import("pdf-lib");
    const pdf = await PDFDocument.create();
    pdf.addPage([283.465, 141.732]); // ~100x50 mm
    const bytes = await pdf.save();
    const s = session();
    const op = parseOperation({
      op: "importPdf",
      path: P,
      pdfData: Buffer.from(bytes).toString("base64"),
      fileName: "troquel.pdf",
      page: 1,
      center: { x: 80, y: 60 },
      label: "Importar",
    });
    const r = await s.apply(op as never);
    const ref = nodeIn(s, (r as { ids: string[] }).ids[0]!);
    if (ref?.type !== "reference") throw new Error("expected reference");
    expect(ref.name).toBe("troquel.pdf");
    expect(ref.transform.x + ref.width / 2).toBeCloseTo(80, 1);
    expect(ref.transform.y + ref.height / 2).toBeCloseTo(60, 1);
    expect(s.file.assets.get(ref.asset)?.byteLength).toBe(bytes.byteLength);
  });

  it("resizePage resizes the document page, applies anchor shift, supports undo, and validates inputs", async () => {
    const s = session();
    const created = await s.apply({
      op: "createNode",
      path: P,
      node: { type: "rect", width: 20, height: 10, transform: { x: 10, y: 15 } },
    });
    const id = created.ids![0]!;
    const beforeW = s.document.page.width;
    const beforeH = s.document.page.height;

    const resized = await s.apply(
      parseOperation({ op: "resizePage", path: P, width: beforeW + 40, height: beforeH + 20, anchor: "center" }) as never,
    );
    expect((resized as { summary: { page: { width: number; height: number } } }).summary.page).toEqual({
      width: beforeW + 40,
      height: beforeH + 20,
    });
    expect(nodeIn(s, id)!.transform).toMatchObject({ x: 30, y: 25 });

    // No-op resize does not advance version.
    const v = s.version;
    await s.apply(
      parseOperation({ op: "resizePage", path: P, width: beforeW + 40, height: beforeH + 20, anchor: "nw" }) as never,
    );
    expect(s.version).toBe(v);

    // Undo restores both page and node position.
    await s.apply({ op: "undo", path: P });
    expect(s.document.page).toEqual({ width: beforeW, height: beforeH });
    expect(nodeIn(s, id)!.transform).toMatchObject({ x: 10, y: 15 });

    // Rejects invalid dimensions or anchor.
    expect(() => parseOperation({ op: "resizePage", path: P, width: 0, height: 50 })).toThrow(
      expect.objectContaining({ code: "INVALID_OPERATION" }),
    );
    expect(() => parseOperation({ op: "resizePage", path: P, width: 50, height: 50, anchor: "middle" })).toThrow(
      expect.objectContaining({ code: "INVALID_OPERATION" }),
    );
  });
});

describe("asset garbage collection", () => {
  const imp = (s: DocumentSession) => s.apply({ op: "importImage", path: P, imagePath: imgFx("red-4x2.png") });

  it("deleting the last image node drops its asset; undo/redo bring it back and forth", async () => {
    const s = session();
    const r = await imp(s);
    const assetId = (nodeIn(s, r.ids![0]!) as { asset: string }).asset;
    await s.apply({ op: "deleteNode", path: P, id: r.ids![0]! });
    expect(s.file.document.assets[assetId]).toBeUndefined();
    await s.apply({ op: "undo", path: P });
    expect(s.file.document.assets[assetId]).toBeDefined();
    expect(s.file.assets.get(assetId)?.byteLength).toBeGreaterThan(0);
    await s.apply({ op: "redo", path: P });
    expect(s.file.document.assets[assetId]).toBeUndefined();
  });

  it("keeps an asset another node still uses", async () => {
    const s = session();
    const a = await imp(s);
    const assetId = (nodeIn(s, a.ids![0]!) as { asset: string }).asset;
    const img = nodeIn(s, a.ids![0]!)!;
    await s.apply({ op: "createNode", path: P, node: { ...img, id: "copy" } as never });
    await s.apply({ op: "deleteNode", path: P, id: a.ids![0]! });
    expect(s.file.document.assets[assetId]).toBeDefined();
  });

  it("pruneAssets removes unreferenced images (not fonts) in one undo step", async () => {
    const s = session();
    const a = await imp(s);
    const assetId = (nodeIn(s, a.ids![0]!) as { asset: string }).asset;
    const file = s.file;
    const orphan = { ...file.document.assets[assetId]!, id: "orphan", path: "assets/orphan.png" };
    const s2 = session({ document: { ...file.document, assets: { ...file.document.assets, orphan } }, assets: new Map([...file.assets, ["orphan", file.assets.get(assetId)!]]) });
    const r = await s2.apply({ op: "pruneAssets", path: P });
    expect(r.removed).toEqual(["orphan"]);
    expect(s2.file.document.assets[assetId]).toBeDefined();
    await s2.apply({ op: "undo", path: P });
    expect(s2.file.document.assets.orphan).toBeDefined();
  });
});
