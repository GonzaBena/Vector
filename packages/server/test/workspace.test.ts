import { describe, it, expect } from "vitest";
import * as nodeFs from "node:fs/promises";
import { mkdtemp, readFile, readdir, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createDocument, createText, readVct, writeVct, type SceneNode } from "@vector/core";
import { SystemFonts } from "../src/fonts/system";
import { Workspace } from "../src/workspace";
import type { FsFacade } from "../src/fs";
import { VectorError } from "../src/protocol";

const fontFx = (n: string) => fileURLToPath(new URL(`../../core/test/fixtures/fonts/${n}`, import.meta.url));

const systemFonts = () =>
  new SystemFonts([
    { family: "Noto Sans", weight: 400, style: "normal", path: fontFx("NotoSans-Regular.ttf") },
    { family: "Noto Sans", weight: 700, style: "normal", path: fontFx("NotoSans-Bold.ttf") },
  ]);

const fonts = systemFonts();
const workspace = (fs?: Partial<FsFacade>, log?: (m: string) => void) =>
  new Workspace({
    systemFonts: fonts,
    ...(fs ? { fs: { ...nodeFs, ...fs } as FsFacade } : {}),
    ...(log ? { log } : {}),
  });

const tmp = () => mkdtemp(join(tmpdir(), "vector-ws-"));
const exists = (p: string) =>
  stat(p).then(
    () => true,
    () => false,
  );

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

const createOp = (path: string) =>
  ({ op: "create", path, name: "Caja", width: 300, height: 200, colorMode: "cmyk" }) as const;

function allNodes(nodes: SceneNode[]): SceneNode[] {
  return nodes.flatMap((n) => [n, ...(n.type === "group" ? allNodes(n.children) : [])]);
}

async function nodesOnDisk(path: string): Promise<SceneNode[]> {
  const f = readVct(new Uint8Array(await readFile(path)));
  return f.document.layers.flatMap((l) => allNodes(l.children));
}

/** Pushes the autosave's mtime clearly past the file's, so the test does not depend on clock resolution. */
async function ageFile(path: string) {
  const old = new Date(Date.now() - 60_000);
  await utimes(path, old, old);
}

describe("create", () => {
  it("writes a .vct with one layer and opens it", async () => {
    const dir = await tmp();
    const p = join(dir, "a.vct");
    const w = workspace();
    const r = await w.handle(createOp(p));
    expect(r.recoveredAvailable).toBe(false);
    expect(r.summary.name).toBe("Caja");
    const f = readVct(new Uint8Array(await readFile(p)));
    expect(f.document.layers).toHaveLength(1);
    expect(f.document.layers[0]!.name).toBe("Capa 1");
    expect(f.preview).toBeDefined();
    expect(w.isOpen(p)).toBe(true);
    expect(w.isDirty(p)).toBe(false);
    expect(w.openPaths()).toEqual([p]);
  });

  it("twice → FILE_EXISTS", async () => {
    const p = join(await tmp(), "a.vct");
    await workspace().handle(createOp(p));
    await rejects(workspace().handle(createOp(p)), "FILE_EXISTS");
  });
});

describe("autosave", () => {
  it("createNode writes .autosave and leaves the .vct untouched", async () => {
    const p = join(await tmp(), "a.vct");
    const w = workspace();
    await w.handle(createOp(p));
    const before = await readFile(p);
    await w.handle({ op: "createNode", path: p, node: { type: "rect" } });
    expect(await exists(`${p}.autosave`)).toBe(true);
    expect(await exists(`${p}.autosave.tmp`)).toBe(false);
    expect(Buffer.compare(await readFile(p), before)).toBe(0);
    expect(w.isDirty(p)).toBe(true);
    const auto = readVct(new Uint8Array(await readFile(`${p}.autosave`)));
    expect(auto.document.layers[0]!.children).toHaveLength(1);
  });

  it("undo also autosaves", async () => {
    const p = join(await tmp(), "a.vct");
    const w = workspace();
    await w.handle(createOp(p));
    await w.handle({ op: "createNode", path: p, node: { type: "rect" } });
    await w.handle({ op: "undo", path: p });
    const auto = readVct(new Uint8Array(await readFile(`${p}.autosave`)));
    expect(auto.document.layers[0]!.children).toHaveLength(0);
  });

  it("read operations do not write an autosave", async () => {
    const p = join(await tmp(), "a.vct");
    const w = workspace();
    await w.handle(createOp(p));
    await w.handle({ op: "summary", path: p });
    expect(await exists(`${p}.autosave`)).toBe(false);
  });

  it("an autosave failure does not fail the operation", async () => {
    const p = join(await tmp(), "a.vct");
    const logs: string[] = [];
    const w = workspace(
      {
        writeFile: async (path, data) => {
          if (String(path).includes(".autosave")) throw new Error("disk full");
          return nodeFs.writeFile(path, data);
        },
      },
      (m) => logs.push(m),
    );
    await w.handle(createOp(p));
    const r = await w.handle({ op: "createNode", path: p, node: { type: "rect" } });
    expect(r.ids).toHaveLength(1);
    await w.handle({ op: "createNode", path: p, node: { type: "rect" } });
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain("disk full");
    expect(await exists(`${p}.autosave.tmp`)).toBe(false);
  });
});

describe("save", () => {
  it("writes the node and a preview, and removes the autosave", async () => {
    const p = join(await tmp(), "a.vct");
    const w = workspace();
    await w.handle(createOp(p));
    const id = (await w.handle({ op: "createNode", path: p, node: { type: "rect" } })).ids![0]!;
    const r = await w.handle({ op: "save", path: p });
    expect(r.path).toBe(p);
    expect(r.bytes).toBe((await stat(p)).size);
    const f = readVct(new Uint8Array(await readFile(p)));
    expect(f.document.layers[0]!.children.map((n) => n.id)).toEqual([id]);
    expect(f.preview).toBeDefined();
    const preview = Buffer.from(f.preview!);
    expect([...preview.subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
    expect(preview.readUInt32BE(16)).toBe(256); // 300 × 200 mm page → 256 px wide
    expect(await exists(`${p}.autosave`)).toBe(false);
    expect(await exists(`${p}.tmp`)).toBe(false);
    expect(w.isDirty(p)).toBe(false);
  });

  it("embeds the fonts the text nodes need", async () => {
    const p = join(await tmp(), "a.vct");
    const file = { document: createDocument({ name: "T", width: 100, height: 100 }), assets: new Map() };
    file.document.layers[0]!.children.push(createText({ content: "Hola" }));
    await writeFile(p, writeVct(file));
    const w = workspace();
    await w.handle({ op: "open", path: p });
    await w.handle({ op: "save", path: p });
    const f = readVct(new Uint8Array(await readFile(p)));
    expect(Object.values(f.document.assets).filter((a) => a.kind === "font")).toHaveLength(1);
  });

  it("if the rename fails, the original is intact and no .tmp is left", async () => {
    const dir = await tmp();
    const p = join(dir, "a.vct");
    const w = workspace({
      rename: async (from, to) => {
        if (String(to) === p) throw new Error("EIO: rename failed");
        return nodeFs.rename(from, to);
      },
    });
    await w.handle(createOp(p)).catch(() => undefined); // create also fails: write it with a plain workspace
    await workspace().handle(createOp(p));
    const before = await readFile(p);
    await w.handle({ op: "createNode", path: p, node: { type: "rect" } });
    await expect(w.handle({ op: "save", path: p })).rejects.toBeInstanceOf(VectorError);
    expect(Buffer.compare(await readFile(p), before)).toBe(0);
    expect(await exists(`${p}.tmp`)).toBe(false);
    expect(await exists(`${p}.autosave`)).toBe(true);
    expect(w.isDirty(p)).toBe(true);
    expect((await readdir(dir)).sort()).toEqual(["a.vct", "a.vct.autosave"]);
  });

  it("saveAs writes the new file and later operations go to the new path", async () => {
    const dir = await tmp();
    const p = join(dir, "a.vct");
    const q = join(dir, "b.vct");
    const w = workspace();
    await w.handle(createOp(p));
    await w.handle({ op: "createNode", path: p, node: { type: "rect" } });
    const r = await w.handle({ op: "save", path: p, saveAs: q });
    expect(r.path).toBe(q);
    expect(await nodesOnDisk(q)).toHaveLength(1);
    expect(await nodesOnDisk(p)).toHaveLength(0);
    expect(await exists(`${p}.autosave`)).toBe(false);
    expect(w.isOpen(p)).toBe(false);
    expect(w.isOpen(q)).toBe(true);
    await w.handle({ op: "createNode", path: q, node: { type: "ellipse" } });
    expect(await exists(`${q}.autosave`)).toBe(true);
    expect(await exists(`${p}.autosave`)).toBe(false);
    await w.handle({ op: "save", path: q });
    expect(await nodesOnDisk(q)).toHaveLength(2);
  });

  it("saveAs may overwrite a file that is not open", async () => {
    const dir = await tmp();
    const p = join(dir, "a.vct");
    const q = join(dir, "b.vct");
    await workspace().handle(createOp(q));
    const w = workspace();
    await w.handle(createOp(p));
    await w.handle({ op: "createNode", path: p, node: { type: "rect" } });
    await w.handle({ op: "save", path: p, saveAs: q });
    expect(await nodesOnDisk(q)).toHaveLength(1);
  });

  it("saveAs onto another open document → FILE_EXISTS", async () => {
    const dir = await tmp();
    const p = join(dir, "a.vct");
    const q = join(dir, "b.vct");
    const w = workspace();
    await w.handle(createOp(p));
    await w.handle(createOp(q));
    await rejects(w.handle({ op: "save", path: p, saveAs: q }), "FILE_EXISTS");
    expect(w.isOpen(p)).toBe(true);
  });
});

describe("open and recovery", () => {
  it("after a crash: recoveredAvailable, and recover:true has the node and starts dirty", async () => {
    const p = join(await tmp(), "a.vct");
    const w1 = workspace();
    await w1.handle(createOp(p));
    const id = (await w1.handle({ op: "createNode", path: p, node: { type: "rect" } })).ids![0]!;
    await ageFile(p);
    // crash: w1 is abandoned without saving.
    const w2 = workspace();
    const plain = await w2.handle({ op: "open", path: p });
    expect(plain.recoveredAvailable).toBe(true);
    expect(w2.isDirty(p)).toBe(false);
    await w2.handle({ op: "close", path: p });

    const w3 = workspace();
    const rec = await w3.handle({ op: "open", path: p, recover: true });
    expect(rec.recoveredAvailable).toBe(true);
    expect(w3.isDirty(p)).toBe(true);
    const node = await w3.handle({ op: "getNode", path: p, id });
    expect(node.node.id).toBe(id);
  });

  it("an autosave older than the file is not offered", async () => {
    const p = join(await tmp(), "a.vct");
    const w = workspace();
    await w.handle(createOp(p));
    await w.handle({ op: "createNode", path: p, node: { type: "rect" } });
    await ageFile(`${p}.autosave`);
    const r = await workspace().handle({ op: "open", path: p });
    expect(r.recoveredAvailable).toBe(false);
  });

  it("recover:true without an autosave opens normally", async () => {
    const p = join(await tmp(), "a.vct");
    await workspace().handle(createOp(p));
    const w = workspace();
    const r = await w.handle({ op: "open", path: p, recover: true });
    expect(r.recoveredAvailable).toBe(false);
    expect(w.isDirty(p)).toBe(false);
  });

  it("re-opening an open path keeps unsaved edits", async () => {
    const p = join(await tmp(), "a.vct");
    const w = workspace();
    await w.handle(createOp(p));
    await w.handle({ op: "createNode", path: p, node: { type: "rect" } });
    const r = await w.handle({ op: "open", path: p });
    expect(r.summary.layers[0]!.children).toHaveLength(1);
    expect(w.isDirty(p)).toBe(true);
  });

  it("any operation opens the path implicitly", async () => {
    const p = join(await tmp(), "a.vct");
    await workspace().handle(createOp(p));
    const w = workspace();
    const r = await w.handle({ op: "createNode", path: p, node: { type: "rect" } });
    expect(r.ids).toHaveLength(1);
    expect(w.isOpen(p)).toBe(true);
  });

  it("a file that is not a zip → INVALID_VCT", async () => {
    const p = join(await tmp(), "bad.vct");
    await writeFile(p, "not a zip");
    await rejects(workspace().handle({ op: "open", path: p }), "INVALID_VCT");
  });

  it("a missing path → FILE_NOT_FOUND", async () => {
    const p = join(await tmp(), "missing.vct");
    await rejects(workspace().handle({ op: "open", path: p }), "FILE_NOT_FOUND");
    await rejects(workspace().handle({ op: "summary", path: p }), "FILE_NOT_FOUND");
  });

  it("validates untyped input", async () => {
    await rejects(workspace().handle({ op: "open", path: "relative.vct" }), "INVALID_PATH");
  });
});

describe("newFromTemplate", () => {
  it("creates a non-template copy with a new id", async () => {
    const dir = await tmp();
    const t = join(dir, "t.vct");
    const p = join(dir, "n.vct");
    const tpl = { document: createDocument({ name: "Plantilla" }), assets: new Map() };
    tpl.document.isTemplate = true;
    await writeFile(t, writeVct(tpl));
    const w = workspace();
    const r = await w.handle({ op: "newFromTemplate", path: p, templatePath: t, name: "Nueva" });
    expect(r.summary.name).toBe("Nueva");
    const f = readVct(new Uint8Array(await readFile(p)));
    expect(f.document.isTemplate).toBe(false);
    expect(f.document.id).not.toBe(tpl.document.id);
    expect(w.isOpen(p)).toBe(true);
    await rejects(w.handle({ op: "newFromTemplate", path: p, templatePath: t }), "FILE_EXISTS");
  });
});

describe("close", () => {
  it("drops the session and keeps the autosave", async () => {
    const p = join(await tmp(), "a.vct");
    const w = workspace();
    await w.handle(createOp(p));
    await w.handle({ op: "createNode", path: p, node: { type: "rect" } });
    expect(await w.handle({ op: "close", path: p })).toEqual({ path: p });
    expect(w.isOpen(p)).toBe(false);
    expect(await exists(`${p}.autosave`)).toBe(true);
  });

  it("a path that is not open → NOT_OPEN", async () => {
    const p = join(await tmp(), "a.vct");
    await rejects(workspace().handle({ op: "close", path: p }), "NOT_OPEN");
  });

  it("closeAll closes everything", async () => {
    const dir = await tmp();
    const w = workspace();
    await w.handle(createOp(join(dir, "a.vct")));
    await w.handle(createOp(join(dir, "b.vct")));
    await w.closeAll();
    expect(w.openPaths()).toEqual([]);
  });
});

describe("concurrency", () => {
  it("serializes operations on one path", async () => {
    const p = join(await tmp(), "a.vct");
    const w = workspace();
    await w.handle(createOp(p));
    await Promise.all([
      w.handle({ op: "createNode", path: p, node: { type: "rect" } }),
      w.handle({ op: "save", path: p }),
      w.handle({ op: "createNode", path: p, node: { type: "ellipse" } }),
    ]);
    expect(await nodesOnDisk(p)).toHaveLength(1);
    const auto = readVct(new Uint8Array(await readFile(`${p}.autosave`)));
    expect(auto.document.layers[0]!.children).toHaveLength(2);
  });

  it("concurrent opens of one path share one session", async () => {
    const p = join(await tmp(), "a.vct");
    await workspace().handle(createOp(p));
    const w = workspace();
    await Promise.all([w.handle({ op: "open", path: p }), w.handle({ op: "createNode", path: p, node: { type: "rect" } })]);
    const r = await w.handle({ op: "summary", path: p });
    expect(r.summary.layers[0]!.children).toHaveLength(1);
  });
});
