import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createDocument, createGroup, createText, createReference, FontLibrary, type VctFile } from "@vector/core";
import { parseFcList, scanFontDirs, SystemFonts } from "../src/fonts/system";
import { ensureFontAssets, fontLibraryFor } from "../src/fonts/embed";
import { VectorError } from "../src/protocol";

const fx = (n: string) => fileURLToPath(new URL(`../../core/test/fixtures/fonts/${n}`, import.meta.url));
const REG = fx("NotoSans-Regular.ttf");
const BOLD = fx("NotoSans-Bold.ttf");

const OUT = [
  "/usr/share/fonts/noto/NotoSans-Regular.ttf|Noto Sans|80|0",
  "/usr/share/fonts/noto/NotoSans-Bold.ttf|Noto Sans|200|0",
  "/usr/share/fonts/noto/NotoSans-Italic.otf|Noto Sans|80|100",
  "/usr/share/fonts/collection.ttc|Collection|80|0",
  "/usr/share/fonts/Upper.TTF|Upper Font|180|0",
  "",
].join("\n");

const system = () =>
  new SystemFonts([
    { family: "Noto Sans", weight: 400, style: "normal", path: REG },
    { family: "Noto Sans", weight: 700, style: "normal", path: BOLD },
  ]);

function fileWith(...texts: ReturnType<typeof createText>[]): VctFile {
  const doc = createDocument({ width: 100, height: 100 } as never);
  doc.layers[0]!.children.push(...texts);
  return { document: doc, assets: new Map() };
}
const txt = (family: string, weight: number, style: "normal" | "italic" = "normal") =>
  createText({ font: { family, weight, style, size: 12 } });

describe("parseFcList", () => {
  it("parses entries, maps weights and slant, drops .ttc", () => {
    const e = parseFcList(OUT);
    expect(e.map((x) => x.path)).not.toContain("/usr/share/fonts/collection.ttc");
    expect(e).toContainEqual({ family: "Noto Sans", weight: 400, style: "normal", path: "/usr/share/fonts/noto/NotoSans-Regular.ttf" });
    expect(e).toContainEqual({ family: "Noto Sans", weight: 700, style: "normal", path: "/usr/share/fonts/noto/NotoSans-Bold.ttf" });
    expect(e).toContainEqual({ family: "Noto Sans", weight: 400, style: "italic", path: "/usr/share/fonts/noto/NotoSans-Italic.otf" });
    expect(e.find((x) => x.family === "Upper Font")?.weight).toBe(600);
    expect(e).toHaveLength(4);
  });
});

describe("SystemFonts.match", () => {
  it("is case-insensitive and exact on weight", () => {
    expect(system().match("noto sans", 700, "normal")?.path).toBe(BOLD);
  });
  it("picks the nearest weight", () => {
    expect(system().match("Noto Sans", 600, "normal")?.path).toBe(BOLD);
    expect(system().match("Noto Sans", 500, "normal")?.path).toBe(REG);
  });
  it("returns null for unknown family; families() sorted unique", () => {
    expect(system().match("Nope", 400, "normal")).toBeNull();
    expect(system().families()).toEqual(["Noto Sans"]);
  });
});

describe("ensureFontAssets", () => {
  it("adds one asset for a Bold text", async () => {
    const r = await ensureFontAssets(fileWith(txt("Noto Sans", 700)), system());
    expect(r.commands).toHaveLength(1);
    const c = r.commands[0]!;
    expect(c.type).toBe("addAsset");
    if (c.type !== "addAsset") throw new Error();
    expect(c.asset).toMatchObject({ kind: "font", family: "Noto Sans", weight: 700, style: "normal", mime: "font/ttf" });
    expect(c.asset.path).toBe(`assets/${c.asset.id}.ttf`);
    expect(r.assets.get(c.asset.id)?.byteLength).toBeGreaterThan(1000);
  });

  it("adds nothing when the family is already embedded", async () => {
    const f = fileWith(txt("Noto Sans", 700));
    const first = await ensureFontAssets(f, system());
    const c = first.commands[0]!;
    if (c.type !== "addAsset") throw new Error();
    f.document.assets[c.asset.id] = c.asset;
    f.assets = first.assets;
    const again = await ensureFontAssets(f, system());
    expect(again.commands).toHaveLength(0);
    expect(fontLibraryFor(f).match("Noto Sans", 700, "normal").assetId).toBe(c.asset.id);
  });

  it("dedupes, walks groups and hidden nodes, ignores references", async () => {
    const hidden = { ...txt("Noto Sans", 700), visible: false };
    const f = fileWith(txt("Noto Sans", 700), txt("Noto Sans", 400));
    f.document.layers[0]!.children.push(createGroup([hidden, txt("Noto Sans", 700)]), createReference({} as never));
    const r = await ensureFontAssets(f, system());
    expect(r.commands).toHaveLength(2);
  });

  it("embeds Bold when only Regular is embedded", async () => {
    const f = fileWith(txt("Noto Sans", 400), txt("Noto Sans", 700));
    const first = await ensureFontAssets(fileWith(txt("Noto Sans", 400)), system());
    const c = first.commands[0]!;
    if (c.type !== "addAsset") throw new Error();
    f.document.assets[c.asset.id] = c.asset;
    f.assets = first.assets;
    const r = await ensureFontAssets(f, system());
    expect(r.commands).toHaveLength(1);
    const b = r.commands[0]!;
    if (b.type !== "addAsset") throw new Error();
    expect(b.asset).toMatchObject({ family: "Noto Sans", weight: 700 });
  });

  it("is covered by the family when the system lacks it", async () => {
    const f = fileWith(txt("Noto Sans", 700));
    const first = await ensureFontAssets(fileWith(txt("Noto Sans", 400)), system());
    const c = first.commands[0]!;
    if (c.type !== "addAsset") throw new Error();
    f.document.assets[c.asset.id] = c.asset;
    f.assets = first.assets;
    const r = await ensureFontAssets(f, new SystemFonts([]));
    expect(r.commands).toHaveLength(0);
  });

  it("embeds once when Bold is requested by two nodes", async () => {
    const r = await ensureFontAssets(fileWith(txt("Noto Sans", 700), txt("Noto Sans", 700)), system());
    expect(r.commands).toHaveLength(1);
  });

  it("throws FONT_NOT_FOUND for an unknown family", async () => {
    await expect(ensureFontAssets(fileWith(txt("Nope Sans", 400)), system())).rejects.toMatchObject({
      name: "VectorError",
      code: "FONT_NOT_FOUND",
    });
    await expect(ensureFontAssets(fileWith(txt("Nope Sans", 400)), system())).rejects.toBeInstanceOf(VectorError);
  });

  it("throws FONT_NOT_FOUND when the file's own family differs from the requested one", async () => {
    const odd = new SystemFonts([{ family: "Rotulo", weight: 400, style: "normal", path: REG }]);
    await expect(ensureFontAssets(fileWith(txt("Rotulo", 400)), odd)).rejects.toMatchObject({ code: "FONT_NOT_FOUND" });
  });
});

describe("fontLibraryFor", () => {
  it("skips font assets without bytes", () => {
    const f = fileWith();
    f.document.assets["a"] = { id: "a", kind: "font", mime: "font/ttf", path: "assets/a.ttf", name: "a.ttf", family: "X", weight: 400, style: "normal" } as never;
    expect(fontLibraryFor(f)).toBeInstanceOf(FontLibrary);
    expect(fontLibraryFor(f).families()).toEqual([]);
  });
});

const hasFc = (() => {
  try {
    execFileSync("fc-list", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

describe("SystemFonts.load", () => {
  it.skipIf(!hasFc)("finds at least one family", async () => {
    const s = await SystemFonts.load();
    expect(s.families().length).toBeGreaterThan(0);
  });

  it("scans nested font directories with disk cache and works in darwin mode without fc-list", async () => {
    const root = await mkdtemp(join(tmpdir(), "vector-fonts-"));
    try {
      const sysDir = join(root, "SystemFonts");
      const subDir = join(sysDir, "Nested");
      const userDir = join(root, "UserFonts");
      const cacheFile = join(root, "cache", "fonts-cache.json");
      await mkdir(subDir, { recursive: true });
      await mkdir(userDir, { recursive: true });
      await copyFile(REG, join(sysDir, "NotoSans-Regular.ttf"));
      await copyFile(BOLD, join(subDir, "NotoSans-Bold.ttf"));
      await writeFile(join(sysDir, "corrupt.ttf"), "not a font");
      await writeFile(join(sysDir, "ignore.txt"), "text");

      const first = await scanFontDirs([sysDir], { cacheFile });
      expect(first.map((f) => `${f.family}:${f.weight}`).sort()).toEqual(["Noto Sans:400", "Noto Sans:700"]);

      const cacheRaw = JSON.parse(await readFile(cacheFile, "utf8")) as { version: number; entries: Record<string, unknown> };
      expect(cacheRaw.version).toBe(1);
      expect(Object.keys(cacheRaw.entries)).toHaveLength(3); // 2 valid + 1 cached corrupt null

      // Second run reuses cache and prunes removed files.
      await unlink(join(subDir, "NotoSans-Bold.ttf"));
      const second = await scanFontDirs([sysDir], { cacheFile });
      expect(second.map((f) => `${f.family}:${f.weight}`)).toEqual(["Noto Sans:400"]);
      const pruned = JSON.parse(await readFile(cacheFile, "utf8")) as { entries: Record<string, unknown> };
      expect(Object.keys(pruned.entries)).toHaveLength(2);

      // SystemFonts.load with darwin + systemDirs uses directory scan and prefers userFontsDir.
      await copyFile(BOLD, join(userDir, "NotoSans-Bold.ttf"));
      const loaded = await SystemFonts.load({
        platform: "darwin",
        systemDirs: [sysDir],
        userFontsDir: userDir,
        cacheFile,
      });
      expect(loaded.families()).toEqual(["Noto Sans"]);
      expect(loaded.match("Noto Sans", 700, "normal")?.path).toBe(join(userDir, "NotoSans-Bold.ttf"));
      expect(loaded.match("Noto Sans", 400, "normal")?.path).toContain("NotoSans-Regular.ttf");

      // createDeferred returns synchronously and populates entries once ready() resolves.
      const deferred = SystemFonts.createDeferred({
        platform: "darwin",
        systemDirs: [sysDir],
        userFontsDir: userDir,
        cacheFile,
      });
      await deferred.ready();
      expect(deferred.families()).toEqual(["Noto Sans"]);
      expect(deferred.match("Noto Sans", 700, "normal")?.path).toBe(join(userDir, "NotoSans-Bold.ttf"));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
