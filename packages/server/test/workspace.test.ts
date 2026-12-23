import { afterEach, describe, it, expect, vi } from "vitest";
import * as nodeFs from "node:fs/promises";
import { mkdtemp, mkdir, readFile, readdir, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createDocument, createGroup, createRect, createText, readVct, writeVct, type SceneNode } from "@vector/core";
import { SystemFonts } from "../src/fonts/system";
import { Workspace, type WorkspaceEvent } from "../src/workspace";
import { canonicalPath } from "../src/paths";
import type { FsFacade } from "../src/fs";
import { vctEncoder } from "../src/vct-encoder";
import { VectorError } from "../src/protocol";

const fontFx = (n: string) => fileURLToPath(new URL(`../../core/test/fixtures/fonts/${n}`, import.meta.url));

const systemFonts = () =>
  new SystemFonts([
    { family: "Noto Sans", weight: 400, style: "normal", path: fontFx("NotoSans-Regular.ttf") },
    { family: "Noto Sans", weight: 700, style: "normal", path: fontFx("NotoSans-Bold.ttf") },
  ]);

const fonts = systemFonts();
const open: Workspace[] = [];
const workspace = (fs?: Partial<FsFacade>, log?: (m: string) => void) => {
  const w = new Workspace({
    systemFonts: fonts,
    autosaveDelayMs: 0,
    ...(fs ? { fs: { ...nodeFs, ...fs } as FsFacade } : {}),
    ...(log ? { log } : {}),
  });
  open.push(w);
  return w;
};

const dirs: string[] = [];
afterEach(async () => {
  // Before the folders go, so that no autosave on its way finds them gone.
  await Promise.all(open.splice(0).map((w) => w.closeAll()));
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});
const tmp = async () => {
  const dir = await mkdtemp(join(tmpdir(), "vector-ws-"));
  dirs.push(dir);
  return dir;
};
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

/** Resolves with the next autosave of `w` (they are written a moment after the edit). */
const autosaved = (w: Workspace) =>
  new Promise<Extract<WorkspaceEvent, { type: "autosaved" }>>((resolve) => {
    const off = w.onEvent((e) => {
      if (e.type !== "autosaved") return;
      off();
      resolve(e);
    });
  });

const createOp = (path: string) =>
  ({ op: "create", path, name: "Caja", width: 300, height: 200, colorMode: "cmyk" }) as const;

function allNodes(nodes: SceneNode[]): SceneNode[] {
  return nodes.flatMap((n) => [n, ...(n.type === "group" ? allNodes(n.children) : [])]);
}

async function nodesOnDisk(path: string): Promise<SceneNode[]> {
  const f = readVct(new Uint8Array(await readFile(path)));
  return f.document.layers.flatMap((l) => allNodes(l.children));
}

/** Creates a file, edits it (autosave written) and abandons the workspace without saving. */
async function crash(): Promise<{ p: string; id: string }> {
  const p = join(await tmp(), "a.vct");
  const w = workspace();
  await w.handle(createOp(p));
  const id = (await w.handle({ op: "createNode", path: p, node: { type: "rect" } })).ids![0]!;
  await autosaved(w);
  await ageFile(p);
  return { p, id };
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

  it("never overwrites a file that appears during the write (link EEXIST → FILE_EXISTS)", async () => {
    const dir = await tmp();
    const p = join(dir, "a.vct");
    const w = workspace({
      link: async () => {
        throw Object.assign(new Error("EEXIST: file already exists"), { code: "EEXIST" });
      },
    });
    await rejects(w.handle(createOp(p)), "FILE_EXISTS");
    expect(await readdir(dir)).toEqual([]);
    expect(w.isOpen(p)).toBe(false);
  });

  it("writes through a unique tmp that is removed afterwards", async () => {
    const dir = await tmp();
    const p = join(dir, "a.vct");
    const tmps: string[] = [];
    const w = workspace({
      writeFile: async (path, data) => {
        if (String(path).endsWith(".tmp")) tmps.push(String(path));
        return nodeFs.writeFile(path, data);
      },
    });
    await w.handle(createOp(p));
    expect(tmps).toHaveLength(1);
    expect(tmps[0]).not.toBe(`${p}.tmp`);
    expect(tmps[0]!.startsWith(`${p}.${process.pid}.`)).toBe(true);
    expect((await readdir(dir)).sort()).toEqual(["a.vct", "a.vct.lock"]);
  });

  it("falls back to check + rename where link is unsupported (EPERM)", async () => {
    const dir = await tmp();
    const p = join(dir, "a.vct");
    const eperm = async () => {
      throw Object.assign(new Error("EPERM: operation not permitted"), { code: "EPERM" });
    };
    const w = workspace({ link: eperm });
    await w.handle(createOp(p));
    expect(readVct(new Uint8Array(await readFile(p))).document.layers).toHaveLength(1);
    expect((await readdir(dir)).sort()).toEqual(["a.vct", "a.vct.lock"]);
    await rejects(workspace({ link: eperm }).handle(createOp(p)), "FILE_EXISTS");
    expect((await readdir(dir)).sort()).toEqual(["a.vct", "a.vct.lock"]);
  });

  it("moves an orphaned autosave to .discarded before writing", async () => {
    const dir = await tmp();
    const p = join(dir, "a.vct");
    await writeFile(`${p}.autosave`, "orphan");
    const w = workspace();
    await w.handle(createOp(p));
    expect(await readFile(`${p}.autosave.discarded`, "utf8")).toBe("orphan");
    expect(await exists(`${p}.autosave`)).toBe(false);
    expect(w.isDirty(p)).toBe(false);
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
    await autosaved(w);
    expect(await exists(`${p}.autosave`)).toBe(true);
    expect((await readdir(dirname(p))).filter((n) => n.endsWith(".tmp"))).toEqual([]);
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
    await vi.waitFor(async () => {
      const auto = readVct(new Uint8Array(await readFile(`${p}.autosave`)));
      expect(auto.document.layers[0]!.children).toHaveLength(0);
    });
  });

  it("a successful autosave adds no warning", async () => {
    const p = join(await tmp(), "a.vct");
    const w = workspace();
    await w.handle(createOp(p));
    expect(await w.handle({ op: "createNode", path: p, node: { type: "rect" } })).not.toHaveProperty("warning");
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
    expect((await autosaved(w)).warning).toMatch(/^No se pudo escribir el autosave: .*disk full/);
    const r2 = await w.handle({ op: "createNode", path: p, node: { type: "rect" } });
    expect(r2.warning).toMatch(/^No se pudo escribir el autosave: /);
    await autosaved(w);
    const read = await w.handle({ op: "summary", path: p });
    expect(read).not.toHaveProperty("warning");
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain("disk full");
    expect((await readdir(dirname(p))).filter((n) => n.endsWith(".tmp"))).toEqual([]);
  });
});

describe("deferred autosave", () => {
  const LATER = 60_000; // never within a test: only what forces it writes
  const slow = (fs?: Partial<FsFacade>) =>
    new Workspace({ systemFonts: fonts, autosaveDelayMs: LATER, log: () => {}, ...(fs ? { fs: { ...nodeFs, ...fs } as FsFacade } : {}) });
  const nodesIn = async (path: string) =>
    readVct(new Uint8Array(await readFile(path))).document.layers[0]!.children.map((n) => n.type);
  const add = (w: Workspace, path: string, type: "rect" | "ellipse") => w.handle({ op: "createNode", path, node: { type } });

  it("an edit does not wait for the autosave; several edits in a row are one write, with the last state", async () => {
    const p = join(await tmp(), "a.vct");
    let writes = 0;
    const w = new Workspace({
      systemFonts: fonts,
      autosaveDelayMs: 50,
      fs: { ...nodeFs, writeFile: async (path: string, d: Uint8Array) => (path.includes(".autosave") && writes++, nodeFs.writeFile(path, d)) } as FsFacade,
    });
    await w.handle(createOp(p));
    const done = autosaved(w);
    await add(w, p, "rect");
    expect(writes).toBe(0);
    await add(w, p, "ellipse");
    const e = await done;
    expect(e).toEqual({ type: "autosaved", path: p, version: 2 });
    expect(writes).toBe(1);
    expect(await nodesIn(`${p}.autosave`)).toEqual(["rect", "ellipse"]);
  });

  it("later edits do not postpone it", async () => {
    const p = join(await tmp(), "a.vct");
    const w = new Workspace({ systemFonts: fonts, autosaveDelayMs: 60 });
    await w.handle(createOp(p));
    let written = false;
    void autosaved(w).then(() => (written = true));
    const start = Date.now();
    while (!written && Date.now() - start < 2000) {
      await add(w, p, "rect");
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(written).toBe(true);
    await w.closeAll();
  });

  it("closing writes what is pending; closeAll too", async () => {
    const dir = await tmp();
    const [p, q] = [join(dir, "a.vct"), join(dir, "b.vct")];
    const w = slow();
    await w.handle(createOp(p));
    await w.handle(createOp(q));
    await add(w, p, "rect");
    await add(w, q, "ellipse");
    expect(await w.handle({ op: "close", path: p })).toEqual({ path: p });
    expect(await nodesIn(`${p}.autosave`)).toEqual(["rect"]);
    await w.closeAll();
    expect(await nodesIn(`${q}.autosave`)).toEqual(["ellipse"]);
  });

  it("closing with discard keeps the last edits in .discarded", async () => {
    const p = join(await tmp(), "a.vct");
    const w = slow();
    await w.handle(createOp(p));
    await add(w, p, "rect");
    await w.handle({ op: "close", path: p, discard: true });
    expect(await exists(`${p}.autosave`)).toBe(false);
    expect(await nodesIn(`${p}.autosave.discarded`)).toEqual(["rect"]);
  });

  it("closing with edits that cannot be written fails once, instead of losing them silently", async () => {
    const p = join(await tmp(), "a.vct");
    const w = slow({
      writeFile: async (path, d) => {
        if (path.includes(".autosave")) throw new Error("disk full");
        return nodeFs.writeFile(path, d);
      },
    });
    await w.handle(createOp(p));
    await add(w, p, "rect");
    expect((await rejects(w.handle({ op: "close", path: p }), "WRITE_FAILED")).detail).toContain("disk full");
    expect(w.isDirty(p)).toBe(true);
    await w.handle({ op: "close", path: p });
    expect(w.isOpen(p)).toBe(false);
  });

  it("a save cancels it: no autosave appears after the file is saved", async () => {
    const dir = await tmp();
    const [p, q] = [join(dir, "a.vct"), join(dir, "b.vct")];
    const w = new Workspace({ systemFonts: fonts, autosaveDelayMs: 30 });
    const events: WorkspaceEvent[] = [];
    w.onEvent((e) => events.push(e));
    await w.handle(createOp(p));
    await add(w, p, "rect");
    await w.handle({ op: "save", path: p });
    await add(w, p, "rect");
    await w.handle({ op: "save", path: p, saveAs: q });
    await new Promise((r) => setTimeout(r, 80));
    expect(events.filter((e) => e.type === "autosaved")).toEqual([]);
    expect((await readdir(dir)).filter((n) => n.includes(".autosave"))).toEqual([]);
  });

  /** A workspace whose autosave writes wait for `release()`; `started` resolves when one begins. */
  function held() {
    let release!: () => void;
    let begin!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const started = new Promise<void>((r) => (begin = r));
    const w = workspace({
      writeFile: async (path, d) => {
        if (path.includes(".autosave")) {
          begin();
          await gate;
        }
        return nodeFs.writeFile(path, d);
      },
    });
    return { w, started, release };
  }
  const leftovers = async (p: string) => (await readdir(dirname(p))).filter((n) => n.endsWith(".tmp"));

  it("edits made while it is being written do not wait for it, and get their own", async () => {
    const p = join(await tmp(), "a.vct");
    const { w, started, release } = held();
    await w.handle(createOp(p));
    await add(w, p, "rect");
    await started;
    await add(w, p, "ellipse"); // would hang here if it waited
    const first = autosaved(w);
    release();
    expect((await first).version).toBe(1);
    expect((await autosaved(w)).version).toBe(2);
    expect(await nodesIn(`${p}.autosave`)).toEqual(["rect", "ellipse"]);
    expect(await leftovers(p)).toEqual([]);
  });

  it("a save while it is being written wins: no autosave nor tmp is left", async () => {
    const p = join(await tmp(), "a.vct");
    const { w, started, release } = held();
    await w.handle(createOp(p));
    await add(w, p, "rect");
    await started;
    await w.handle({ op: "save", path: p });
    release();
    await w.handle({ op: "close", path: p });
    expect((await readdir(dirname(p))).filter((n) => n !== "a.vct")).toEqual([]);
  });

  it("closing while it is being written leaves the last edits and no tmp", async () => {
    const p = join(await tmp(), "a.vct");
    const { w, started, release } = held();
    await w.handle(createOp(p));
    await add(w, p, "rect");
    await started;
    await add(w, p, "ellipse");
    const closed = w.handle({ op: "close", path: p });
    release();
    await closed;
    expect(await nodesIn(`${p}.autosave`)).toEqual(["rect", "ellipse"]);
    expect(await leftovers(p)).toEqual([]);
  });

  it("the warning goes away once an autosave is written", async () => {
    const p = join(await tmp(), "a.vct");
    let full = true;
    const w = workspace(
      {
        writeFile: async (path, d) => {
          if (full && path.includes(".autosave")) throw new Error("disk full");
          return nodeFs.writeFile(path, d);
        },
      },
      () => {},
    );
    await w.handle(createOp(p));
    await add(w, p, "rect");
    await autosaved(w);
    full = false;
    expect((await add(w, p, "rect")).warning).toMatch(/disk full/);
    expect(await autosaved(w)).not.toHaveProperty("warning");
    expect(await add(w, p, "rect")).not.toHaveProperty("warning");
    await autosaved(w);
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

  it("builds the file with the shared encoder, off the server's thread", async () => {
    const p = join(await tmp(), "a.vct");
    const w = workspace();
    await w.handle(createOp(p));
    const encode = vi.spyOn(vctEncoder(), "encode");
    try {
      await w.handle({ op: "save", path: p });
      expect(encode).toHaveBeenCalledTimes(1);
      expect(encode.mock.calls[0]![0].preview).toBeDefined();
      expect(vctEncoder().usingWorker).toBe(true);
    } finally {
      encode.mockRestore();
    }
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
    await w.handle(createOp(p)); // create links, it does not rename
    const before = await readFile(p);
    const written = autosaved(w);
    await w.handle({ op: "createNode", path: p, node: { type: "rect" } });
    const e = await rejects(w.handle({ op: "save", path: p }), "WRITE_FAILED");
    expect(e.detail).toContain("rename failed");
    await written;
    expect(Buffer.compare(await readFile(p), before)).toBe(0);
    expect(await exists(`${p}.tmp`)).toBe(false);
    expect(await exists(`${p}.autosave`)).toBe(true);
    expect(w.isDirty(p)).toBe(true);
    expect((await readdir(dir)).sort()).toEqual(["a.vct", "a.vct.autosave", "a.vct.lock"]);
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
    await autosaved(w);
    expect(await exists(`${q}.autosave`)).toBe(true);
    expect(await exists(`${p}.autosave`)).toBe(false);
    await w.handle({ op: "save", path: q });
    expect(await nodesOnDisk(q)).toHaveLength(2);
  });

  it("operations queued on the old path during saveAs reopen it from disk", async () => {
    const dir = await tmp();
    const p = join(dir, "a.vct");
    const q = join(dir, "b.vct");
    const w = workspace();
    await w.handle(createOp(p));
    await w.handle({ op: "createNode", path: p, node: { type: "rect" } });
    const [, queued] = await Promise.all([
      w.handle({ op: "save", path: p, saveAs: q }),
      w.handle({ op: "createNode", path: p, node: { type: "ellipse" } }),
    ]);
    // The ellipse went to a fresh session of a.vct as it is on disk (no rect), not to b.vct.
    expect(w.openPaths().sort()).toEqual([p, q].sort());
    expect(queued.summary.layers[0]!.children!.map((n) => n.type)).toEqual(["ellipse"]);
    const qs = await w.handle({ op: "summary", path: q });
    expect(qs.summary.layers[0]!.children!.map((n) => n.type)).toEqual(["rect"]);
  });

  it("saveAs overwrite:true onto a file with its own autosave moves that autosave to .discarded", async () => {
    const { p: q } = await crash();
    const qAuto = await readFile(`${q}.autosave`);
    const p = join(dirname(q), "other.vct");
    const w = workspace();
    await w.handle(createOp(p));
    await w.handle({ op: "save", path: p, saveAs: q, overwrite: true });
    expect(Buffer.compare(await readFile(`${q}.autosave.discarded`), qAuto)).toBe(0);
    expect(await exists(`${q}.autosave`)).toBe(false);
    expect(w.isOpen(q)).toBe(true);
  });

  it("saveAs onto an existing file that is not open → FILE_EXISTS, target and its autosave untouched", async () => {
    const { p: q } = await crash();
    const qBytes = await readFile(q);
    const qAuto = await readFile(`${q}.autosave`);
    const p = join(dirname(q), "other.vct");
    const w = workspace();
    await w.handle(createOp(p));
    await w.handle({ op: "createNode", path: p, node: { type: "rect" } });
    await rejects(w.handle({ op: "save", path: p, saveAs: q }), "FILE_EXISTS");
    expect(Buffer.compare(await readFile(q), qBytes)).toBe(0);
    expect(Buffer.compare(await readFile(`${q}.autosave`), qAuto)).toBe(0);
    expect(w.isOpen(p)).toBe(true);
    expect(w.isOpen(q)).toBe(false);
    expect(w.isDirty(p)).toBe(true);
  });

  it("saveAs onto a new path with an orphaned autosave moves it to .discarded (regression)", async () => {
    const dir = await tmp();
    const p = join(dir, "a.vct");
    const q = join(dir, "b.vct");
    await writeFile(`${q}.autosave`, "ORPHAN RECOVERY DATA");
    const w = workspace();
    await w.handle(createOp(p));
    await w.handle({ op: "save", path: p, saveAs: q });
    await w.handle({ op: "createNode", path: q, node: { type: "rect" } });
    expect(await readFile(`${q}.autosave.discarded`, "utf8")).toBe("ORPHAN RECOVERY DATA");
  });

  it("saveAs that loses the exclusive-create race → FILE_EXISTS (no overwrite)", async () => {
    const dir = await tmp();
    const p = join(dir, "a.vct");
    const q = join(dir, "b.vct");
    const w = workspace({
      link: async (from, to) => {
        if (String(to) === q) await writeFile(q, "other process");
        return nodeFs.link(from, to);
      },
    });
    await w.handle(createOp(p));
    await rejects(w.handle({ op: "save", path: p, saveAs: q }), "FILE_EXISTS");
    expect(await readFile(q, "utf8")).toBe("other process");
    expect(w.isOpen(p)).toBe(true);
  });

  it("saveAs overwrite:true replaces a file that is not open", async () => {
    const dir = await tmp();
    const p = join(dir, "a.vct");
    const q = join(dir, "b.vct");
    await workspace().handle(createOp(q));
    const w = workspace();
    await w.handle(createOp(p));
    await w.handle({ op: "createNode", path: p, node: { type: "rect" } });
    await w.handle({ op: "save", path: p, saveAs: q, overwrite: true });
    expect(await nodesOnDisk(q)).toHaveLength(1);
    expect((await readdir(dir)).filter((n) => n.endsWith(".tmp"))).toEqual([]);
  });

  it("a file rewritten on disk by another process → FILE_CHANGED; nothing written, still dirty", async () => {
    const dir = await tmp();
    const p = join(dir, "a.vct");
    const w = workspace();
    await w.handle(createOp(p));
    // Another process opens the same file and saves its own version (different size and mtime).
    const other = workspace();
    await other.handle({ op: "open", path: p });
    await w.handle({ op: "createNode", path: p, node: { type: "rect" } });
    await other.handle({ op: "createNode", path: p, node: { type: "ellipse" } });
    await other.handle({ op: "createNode", path: p, node: { type: "ellipse" } });
    await other.handle({ op: "save", path: p });
    const theirs = await readFile(p);
    const e = await rejects(w.handle({ op: "save", path: p }), "FILE_CHANGED");
    expect(e.detail).toBe("el archivo cambió en disco desde que se abrió (otro proceso lo guardó)");
    expect(Buffer.compare(await readFile(p), theirs)).toBe(0);
    expect(w.isDirty(p)).toBe(true);
    expect((await readdir(dir)).filter((n) => n.endsWith(".tmp"))).toEqual([]);
  });

  it("an mtime-only change on disk is also FILE_CHANGED", async () => {
    const p = join(await tmp(), "a.vct");
    const w = workspace();
    await w.handle(createOp(p));
    await ageFile(p);
    await rejects(w.handle({ op: "save", path: p }), "FILE_CHANGED");
  });

  it("force:true saves over another process's version", async () => {
    const p = join(await tmp(), "a.vct");
    const w = workspace();
    await w.handle(createOp(p));
    await w.handle({ op: "createNode", path: p, node: { type: "rect" } });
    await writeFile(p, "someone else");
    await w.handle({ op: "save", path: p, force: true });
    expect((await nodesOnDisk(p)).map((n) => n.type)).toEqual(["rect"]);
    expect(w.isDirty(p)).toBe(false);
  });

  it("two consecutive saves from the same session work; a file deleted on disk is recreated", async () => {
    const p = join(await tmp(), "a.vct");
    const w = workspace();
    await w.handle(createOp(p));
    await w.handle({ op: "createNode", path: p, node: { type: "rect" } });
    await w.handle({ op: "save", path: p });
    await w.handle({ op: "createNode", path: p, node: { type: "ellipse" } });
    await w.handle({ op: "save", path: p });
    expect(await nodesOnDisk(p)).toHaveLength(2);
    await nodeFs.unlink(p);
    await w.handle({ op: "save", path: p });
    expect(await nodesOnDisk(p)).toHaveLength(2);
    await w.handle({ op: "save", path: p });
  });

  it("an opened file can be saved; save writes through a unique tmp", async () => {
    const p = join(await tmp(), "a.vct");
    await workspace().handle(createOp(p));
    const tmps: string[] = [];
    const w = workspace({
      writeFile: async (path, data) => {
        if (String(path).endsWith(".tmp")) tmps.push(String(path));
        return nodeFs.writeFile(path, data);
      },
    });
    await w.handle({ op: "open", path: p });
    await w.handle({ op: "save", path: p });
    expect(tmps).toHaveLength(1);
    expect(tmps[0]).not.toBe(`${p}.tmp`);
    expect(tmps[0]!.startsWith(`${p}.${process.pid}.`)).toBe(true);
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

describe("export guards", () => {
  it("export onto the document's own path is INVALID_PATH and leaves the file untouched", async () => {
    const p = join(await tmp(), "a.vct");
    const w = workspace();
    await w.handle(createOp(p));
    await w.handle({ op: "createNode", path: p, node: { type: "rect" } });
    const before = await readFile(p);
    for (const format of ["pdf", "png", "svg"] as const) {
      await rejects(w.handle({ op: "export", path: p, format, outPath: p }), "INVALID_PATH");
    }
    await rejects(w.handle({ op: "export", path: p, format: "pdf", outPath: `${p}.autosave` }), "INVALID_PATH");
    expect(Buffer.compare(await readFile(p), before)).toBe(0);
    expect(readVct(new Uint8Array(await readFile(p))).document.name).toBe("Caja");
  });

  it("export with an extension that does not match the format is INVALID_PATH and writes nothing", async () => {
    const dir = await tmp();
    const p = join(dir, "a.vct");
    const w = workspace();
    await w.handle(createOp(p));
    const e = await rejects(w.handle({ op: "export", path: p, format: "png", outPath: join(dir, "out.pdf") }), "INVALID_PATH");
    expect(e.detail).toContain(".png");
    expect(await exists(join(dir, "out.pdf"))).toBe(false);
  });
});

describe("open and recovery", () => {
  it("after a crash: open recover:true has the node and starts dirty", async () => {
    const { p, id } = await crash();
    const w = workspace();
    const rec = await w.handle({ op: "open", path: p, recover: true });
    expect(rec.recoveredAvailable).toBe(true);
    expect(w.isDirty(p)).toBe(true);
    const node = await w.handle({ op: "getNode", path: p, id });
    expect(node.node.id).toBe(id);
  });

  it("after a crash: open with no recover flag → RECOVERY_AVAILABLE; then recover:true restores the work", async () => {
    const { p, id } = await crash();
    const auto = await readFile(`${p}.autosave`);
    const w = workspace();
    const e = await rejects(w.handle({ op: "open", path: p }), "RECOVERY_AVAILABLE");
    expect(e.detail).toContain(p);
    expect(e.detail).toContain("recover: false");
    expect(w.isOpen(p)).toBe(false);
    expect(Buffer.compare(await readFile(`${p}.autosave`), auto)).toBe(0);
    expect(await exists(`${p}.autosave.discarded`)).toBe(false);
    const r = await w.handle({ op: "open", path: p, recover: true });
    expect(r.recoveredAvailable).toBe(true);
    expect(w.isDirty(p)).toBe(true);
    expect((await w.handle({ op: "getNode", path: p, id })).node.id).toBe(id);
  });

  it("after a crash: an edit without open → RECOVERY_AVAILABLE and the autosave is untouched", async () => {
    const { p } = await crash();
    const auto = await readFile(`${p}.autosave`);
    const w = workspace();
    const e = await rejects(w.handle({ op: "createNode", path: p, node: { type: "rect" } }), "RECOVERY_AVAILABLE");
    expect(e.detail).toContain(p);
    expect(e.detail).toContain("recover: true");
    expect(w.isOpen(p)).toBe(false);
    expect(Buffer.compare(await readFile(`${p}.autosave`), auto)).toBe(0);
  });

  it("after a crash: save without open → RECOVERY_AVAILABLE and the autosave is untouched", async () => {
    const { p } = await crash();
    const auto = await readFile(`${p}.autosave`);
    const before = await readFile(p);
    const w = workspace();
    await rejects(w.handle({ op: "save", path: p }), "RECOVERY_AVAILABLE");
    expect(w.isOpen(p)).toBe(false);
    expect(Buffer.compare(await readFile(`${p}.autosave`), auto)).toBe(0);
    expect(Buffer.compare(await readFile(p), before)).toBe(0);
  });

  it("after a crash: open recover:false preserves an older .discarded using a timestamped name", async () => {
    const { p } = await crash();
    const auto = await readFile(`${p}.autosave`);
    await writeFile(`${p}.autosave.discarded`, "older discard");
    const w = workspace();
    const r = await w.handle({ op: "open", path: p, recover: false });
    expect(r.recoveredAvailable).toBe(true);
    expect(r.summary.layers[0]!.children ?? []).toHaveLength(0);
    expect(w.isDirty(p)).toBe(false);
    // Older discard is kept intact; the new discard gets a timestamped .discarded filename.
    expect(await readFile(`${p}.autosave.discarded`, "utf8")).toBe("older discard");
    const { readdir } = await import("node:fs/promises");
    const { dirname, basename } = await import("node:path");
    const siblings = (await readdir(dirname(p))).filter(
      (n) => n.startsWith(`${basename(p)}.autosave.`) && n.endsWith(".discarded") && n !== `${basename(p)}.autosave.discarded`,
    );
    expect(siblings).toHaveLength(1);
    expect(Buffer.compare(await readFile(join(dirname(p), siblings[0]!)), auto)).toBe(0);
    expect(await exists(`${p}.autosave`)).toBe(false);
    await w.handle({ op: "createNode", path: p, node: { type: "ellipse" } });
    await autosaved(w);
    expect(await exists(`${p}.autosave`)).toBe(true);
  });

  it("a failed discard → WRITE_FAILED naming the autosave, nothing opened", async () => {
    const { p } = await crash();
    const w = workspace({
      rename: async (from, to) => {
        if (String(to).endsWith(".discarded")) throw new Error("EACCES: permission denied");
        return nodeFs.rename(from, to);
      },
    });
    const e = await rejects(w.handle({ op: "open", path: p, recover: false }), "WRITE_FAILED");
    expect(e.detail).toContain(`${p}.autosave`);
    expect(w.isOpen(p)).toBe(false);
    expect(await exists(`${p}.autosave`)).toBe(true);
  });

  it("recover:true works when the main file is corrupt but the autosave is good", async () => {
    const { p, id } = await crash();
    await writeFile(p, "corrupt");
    await ageFile(p);
    const w = workspace();
    const r = await w.handle({ op: "open", path: p, recover: true });
    expect(r.recoveredAvailable).toBe(true);
    expect(w.isDirty(p)).toBe(true);
    expect((await w.handle({ op: "getNode", path: p, id })).node.id).toBe(id);
    // recover:false still parses the main file and keeps the autosave when it is corrupt.
    const { p: p2 } = await crash();
    await writeFile(p2, "corrupt");
    await ageFile(p2);
    await rejects(workspace().handle({ op: "open", path: p2, recover: false }), "INVALID_VCT");
    expect(await exists(`${p2}.autosave`)).toBe(true);
  });

  it("an autosave with the same mtime as the file is offered", async () => {
    const { p } = await crash();
    const t = new Date(Date.now() - 30_000);
    await utimes(p, t, t);
    await utimes(`${p}.autosave`, t, t);
    const r = await workspace().handle({ op: "open", path: p, recover: true });
    expect(r.recoveredAvailable).toBe(true);
  });

  it("a corrupt autosave with recover:true → INVALID_VCT naming the autosave", async () => {
    const { p } = await crash();
    await writeFile(`${p}.autosave`, "garbage");
    const w = workspace();
    const e = await rejects(w.handle({ op: "open", path: p, recover: true }), "INVALID_VCT");
    expect(e.detail).toContain(`${p}.autosave`);
    expect(e.detail).toContain("recover: false");
    expect(w.isOpen(p)).toBe(false);
  });

  it("paths are normalized: /a/./b.vct and /a/b.vct are one session", async () => {
    const dir = await tmp();
    const w = workspace();
    await w.handle(createOp(`${dir}/./a.vct`));
    await w.handle({ op: "createNode", path: `${dir}/./a.vct`, node: { type: "rect" } });
    const r = await w.handle({ op: "summary", path: join(dir, "a.vct") });
    expect(r.summary.layers[0]!.children).toHaveLength(1);
    expect(w.openPaths()).toEqual([join(dir, "a.vct")]);
  });

  it("an autosave older than the file is not offered", async () => {
    const p = join(await tmp(), "a.vct");
    const w = workspace();
    await w.handle(createOp(p));
    await w.handle({ op: "createNode", path: p, node: { type: "rect" } });
    await autosaved(w);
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
    await autosaved(w);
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

describe("canonical paths", () => {
  it("resolves symlinks, and a missing file through its directory", async () => {
    const dir = await tmp();
    const real = join(dir, "real");
    await mkdir(real);
    await symlink(real, join(dir, "link"));
    const w = workspace();
    await w.handle(createOp(join(real, "a.vct")));
    await symlink(join(real, "a.vct"), join(dir, "a-link.vct"));
    const base = await canonicalPath(real);
    expect(await canonicalPath(join(dir, "a-link.vct"))).toBe(join(base, "a.vct"));
    expect(await canonicalPath(join(dir, "link", "nope.vct"))).toBe(join(base, "nope.vct"));
    expect(await canonicalPath("/nonexistent-dir-xyz/q.vct")).toBe("/nonexistent-dir-xyz/q.vct");
  });

  it("opening through a symlink and through the real path is one session", async () => {
    const dir = await tmp();
    const p = join(dir, "a.vct");
    const w = workspace();
    await w.handle(createOp(p));
    await w.handle({ op: "close", path: p });
    await symlink(p, join(dir, "l.vct"));
    await w.handle({ op: "open", path: join(dir, "l.vct") });
    await w.handle({ op: "open", path: p });
    expect(w.openPaths()).toHaveLength(1);
  });
});

describe("state and commands", () => {
  const rectCmd = (parentId: string, id = "r1") => ({
    type: "createNode",
    parentId,
    node: { ...createRect({}, "cmyk"), id },
  });

  async function setup() {
    const p = join(await tmp(), "a.vct");
    const w = workspace();
    await w.handle(createOp(p));
    const st = await w.handle({ op: "state", path: p });
    return { p, w, layer: st.document.layers[0]?.id ?? "" };
  }

  it("state reports version, dirty and undo flags", async () => {
    const { p, w } = await setup();
    // a new document has no layer yet: the first command creates it
    const s0 = await w.handle({ op: "state", path: p });
    expect(s0).toMatchObject({ path: p, version: 0, dirty: false, canUndo: false, canRedo: false });
    await w.handle({ op: "createNode", path: p, node: { type: "rect" } });
    const layer = (await w.handle({ op: "state", path: p })).document.layers[0]!.id;
    const r = await w.handle({ op: "commands", path: p, label: "rect", commands: [rectCmd(layer)] });
    expect(r.version).toBe(2);
    expect(await w.handle({ op: "state", path: p })).toMatchObject({ version: 2, dirty: true, canUndo: true });
  });

  it("a fresh document is at version 1 after one commands call", async () => {
    const { p, w } = await setup();
    await w.handle({ op: "createNode", path: p, node: { type: "rect" } });
    await w.handle({ op: "undo", path: p });
    await w.handle({ op: "save", path: p });
    const w2 = workspace();
    await w2.handle({ op: "open", path: p });
    expect(await w2.handle({ op: "state", path: p })).toMatchObject({ version: 0, dirty: false, canUndo: false });
    const layer = (await w2.handle({ op: "state", path: p })).document.layers[0]!.id;
    await w2.handle({ op: "commands", path: p, label: "r", commands: [rectCmd(layer)] });
    expect(await w2.handle({ op: "state", path: p })).toMatchObject({ version: 1, dirty: true, canUndo: true });
  });

  it("ruler guides travel through commands, undo, save and reopen", async () => {
    const { p, w } = await setup();
    const add = { type: "updateDocument", patch: { guides: [{ id: "g1", axis: "x", at: 42.5 }] } };
    await w.handle({ op: "commands", path: p, label: "Añadir guía", commands: [add] });
    expect((await w.handle({ op: "state", path: p })).document.guides).toEqual([{ id: "g1", axis: "x", at: 42.5 }]);
    await w.handle({ op: "save", path: p });
    const w2 = workspace();
    await w2.handle({ op: "open", path: p });
    expect((await w2.handle({ op: "state", path: p })).document.guides).toEqual([{ id: "g1", axis: "x", at: 42.5 }]);
    await w.handle({ op: "undo", path: p });
    expect("guides" in (await w.handle({ op: "state", path: p })).document).toBe(false);
  });

  it("several commands are one undo step", async () => {
    const { p, w } = await setup();
    await w.handle({ op: "createNode", path: p, node: { type: "rect" } });
    const layer = (await w.handle({ op: "state", path: p })).document.layers[0]!.id;
    const before = (await w.handle({ op: "state", path: p })).document;
    await w.handle({
      op: "commands",
      path: p,
      label: "two",
      commands: [rectCmd(layer), { type: "updateNode", id: "r1", patch: { opacity: 0.5 } }],
    });
    const mid = await w.handle({ op: "state", path: p });
    expect(mid.document).not.toEqual(before);
    await w.handle({ op: "undo", path: p });
    expect((await w.handle({ op: "state", path: p })).document).toEqual(before);
  });

  it("a malformed command is INVALID_COMMAND and changes nothing", async () => {
    const { p, w } = await setup();
    const s0 = await w.handle({ op: "state", path: p });
    await rejects(
      w.handle({ op: "commands", path: p, label: "x", commands: [{ type: "updateNode" }] }),
      "INVALID_COMMAND",
    );
    const s1 = await w.handle({ op: "state", path: p });
    expect(s1.version).toBe(s0.version);
    expect(s1.canUndo).toBe(false);
  });

  it("rejects an empty or too long label", async () => {
    const { p, w } = await setup();
    const commands = [{ type: "deleteNode", id: "x" }];
    await rejects(w.handle({ op: "commands", path: p, label: "", commands }), "INVALID_OPERATION");
    await rejects(w.handle({ op: "commands", path: p, label: "x".repeat(81), commands }), "INVALID_OPERATION");
  });

  it("embeds fonts of texts inside a created group in the same undo step", async () => {
    const { p, w } = await setup();
    await w.handle({ op: "createNode", path: p, node: { type: "rect" } });
    const layer = (await w.handle({ op: "state", path: p })).document.layers[0]!.id;
    const before = await w.handle({ op: "state", path: p });
    const node = { ...createGroup([{ ...createText({}, "cmyk"), id: "t1" }]), id: "g1" };
    await w.handle({ op: "commands", path: p, label: "grupo", commands: [{ type: "createNode", parentId: layer, node }] });
    const after = await w.handle({ op: "state", path: p });
    expect(Object.values(after.document.assets).some((a) => a.kind === "font")).toBe(true);
    expect(after.version).toBe(before.version + 1);
    await w.handle({ op: "undo", path: p });
    const undone = await w.handle({ op: "state", path: p });
    expect(undone.document).toEqual(before.document);
    expect(Object.values(undone.document.assets).some((a) => a.kind === "font")).toBe(false);
  });

  it("embeds the font of a text created by commands", async () => {
    const { p, w } = await setup();
    await w.handle({ op: "createNode", path: p, node: { type: "rect" } });
    const layer = (await w.handle({ op: "state", path: p })).document.layers[0]!.id;
    const text = { ...createText({}, "cmyk"), id: "t1" };
    await w.handle({
      op: "commands",
      path: p,
      label: "text",
      commands: [{ type: "batch", commands: [{ type: "createNode", parentId: layer, node: text }] }],
    });
    const { document } = await w.handle({ op: "state", path: p });
    expect(Object.values(document.assets).some((a) => a.kind === "font")).toBe(true);
  });
});

describe("events", () => {
  async function setup() {
    const p = join(await tmp(), "a.vct");
    const w = workspace();
    const events: WorkspaceEvent[] = [];
    w.onEvent((e) => e.type !== "autosaved" && events.push(e));
    await w.handle(createOp(p), { source: "editor" });
    await w.handle({ op: "createNode", path: p, node: { type: "rect" } });
    events.length = 0;
    return { p, w, events };
  }

  it("commands emits changed with label, source and the new version", async () => {
    const { p, w, events } = await setup();
    const { document } = await w.handle({ op: "state", path: p });
    await w.handle(
      {
        op: "commands",
        path: p,
        label: "borrar",
        commands: [{ type: "deleteNode", id: document.layers[0]!.children[0]!.id }],
      },
      { source: "editor" },
    );
    const v = (await w.handle({ op: "state", path: p })).version;
    expect(events).toEqual([
      { type: "changed", path: p, version: v, dirty: true, op: "commands", label: "borrar", source: "editor" },
    ]);
  });

  it("save emits changed with dirty false; saveAs moved; close closed; summary nothing", async () => {
    const { p, w, events } = await setup();
    await w.handle({ op: "summary", path: p });
    await w.handle({ op: "state", path: p });
    expect(events).toEqual([]);
    await w.handle({ op: "save", path: p });
    expect(events).toMatchObject([{ type: "changed", path: p, dirty: false, op: "save" }]);
    events.length = 0;
    await w.handle({ op: "createNode", path: p, node: { type: "rect" } });
    events.length = 0;
    const to = join(dirname(p), "b.vct");
    await w.handle({ op: "save", path: p, saveAs: to });
    expect(events.map((e) => e.type)).toEqual(["moved", "changed"]);
    expect(events[0]).toEqual({ type: "moved", from: p, to });
    events.length = 0;
    await w.handle({ op: "close", path: to });
    expect(events).toEqual([{ type: "closed", path: to }]);
  });

  it("openedBy returns the source of the open", async () => {
    const dir = await tmp();
    const p = join(dir, "a.vct");
    const w = workspace();
    await w.handle(createOp(p));
    await w.handle({ op: "close", path: p });
    await w.handle({ op: "open", path: p }, { source: "editor" });
    expect(w.openedBy(p)).toBe("editor");
    await w.handle({ op: "close", path: p });
    expect(w.openedBy(p)).toBeUndefined();
  });

  it("unsubscribing stops events", async () => {
    const p = join(await tmp(), "a.vct");
    const w = workspace();
    const events: WorkspaceEvent[] = [];
    const off = w.onEvent((e) => events.push(e));
    off();
    await w.handle(createOp(p));
    await w.handle({ op: "close", path: p });
    expect(events).toEqual([]);
  });
});

describe("close with discard", () => {
  it("moves the autosave to .discarded so the next open does not offer recovery", async () => {
    const p = join(await tmp(), "a.vct");
    const w = workspace();
    await w.handle(createOp(p));
    await w.handle({ op: "createNode", path: p, node: { type: "rect" } });
    await autosaved(w);
    expect(await exists(`${p}.autosave`)).toBe(true);
    await w.handle({ op: "close", path: p, discard: true });
    expect(await exists(`${p}.autosave`)).toBe(false);
    expect(await exists(`${p}.autosave.discarded`)).toBe(true);
    const r = await w.handle({ op: "open", path: p });
    expect(r.recoveredAvailable).toBe(false);
  });

  it("failed saveAs leaves the target's autosave untouched", async () => {
    const dir = await tmp();
    const p = join(dir, "a.vct");
    const q = join(dir, "b.vct");
    await writeFile(`${q}.autosave`, "TARGET AUTOSAVE");
    let failWrite = false;
    const w = workspace({
      writeFile: async (path, data) => {
        if (failWrite && String(path).includes("b.vct")) throw new Error("EACCES: denied");
        return nodeFs.writeFile(path, data);
      },
    });
    await w.handle(createOp(p));
    failWrite = true;
    await rejects(w.handle({ op: "save", path: p, saveAs: q, overwrite: true }), "WRITE_FAILED");
    expect(await readFile(`${q}.autosave`, "utf8")).toBe("TARGET AUTOSAVE");
    expect(await exists(`${q}.autosave.discarded`)).toBe(false);
  });
});

describe("templates (.vctt) and save copy", () => {
  it("save with copy:true writes a .vctt template without changing the active document or dirty state", async () => {
    const dir = await tmp();
    const docPath = join(dir, "caja.vct");
    const tplPath = join(dir, "funko.vctt");
    const w = workspace();
    await w.handle(createOp(docPath));
    await w.handle({ op: "createNode", path: docPath, node: { type: "rect" } });
    expect(w.isDirty(docPath)).toBe(true);

    const saved = await w.handle({ op: "save", path: docPath, saveAs: tplPath, copy: true });
    expect(saved.path).toBe(tplPath);
    expect(await exists(tplPath)).toBe(true);
    // Active document stays at docPath, remains dirty, and template is not locked/open.
    expect(w.isOpen(docPath)).toBe(true);
    expect(w.isOpen(tplPath)).toBe(false);
    expect(w.isDirty(docPath)).toBe(true);
    expect(await exists(`${tplPath}.lock`)).toBe(false);

    // Creating a new document from the .vctt template clones its content.
    const nextPath = join(dir, "otra.vct");
    const created = await w.handle({ op: "newFromTemplate", path: nextPath, templatePath: tplPath, name: "Otra" });
    expect(created.summary.name).toBe("Otra");
    expect(created.summary.layers[0]!.children).toHaveLength(1);

    // Overwriting an existing .vctt copy requires overwrite:true.
    await rejects(w.handle({ op: "save", path: docPath, saveAs: tplPath, copy: true }), "FILE_EXISTS");
    await w.handle({ op: "save", path: docPath, saveAs: tplPath, copy: true, overwrite: true });
  });

  it("can explicitly open and save a .vctt template, rejects copy without saveAs, and blocks export to .vctt", async () => {
    const dir = await tmp();
    const tplPath = join(dir, "base.vctt");
    const w = workspace();
    await w.handle(createOp(tplPath));
    await w.handle({ op: "createNode", path: tplPath, node: { type: "ellipse" } });
    await w.handle({ op: "save", path: tplPath });
    expect(w.isDirty(tplPath)).toBe(false);

    await rejects(w.handle({ op: "save", path: tplPath, copy: true }), "INVALID_OPERATION");
    await rejects(w.handle({ op: "export", path: tplPath, format: "pdf", outPath: join(dir, "x.vctt") }), "INVALID_PATH");
  });
});

describe("in-RAM untitled sessions", () => {
  it("create with untitled:<id> keeps everything in RAM (dirty, not persisted, zero files on disk) until saveAs", async () => {
    const dir = await tmp();
    const key = "untitled:doc_1";
    const w = workspace();
    const events: WorkspaceEvent[] = [];
    w.onEvent((e) => events.push(e));

    const created = await w.handle({
      op: "create",
      path: key,
      name: "Borrador 1",
      width: 210,
      height: 297,
      colorMode: "rgb",
    });
    expect(created.summary.name).toBe("Borrador 1");
    expect(w.isOpen(key)).toBe(true);
    expect(w.isDirty(key)).toBe(true);
    expect(w.isPersisted(key)).toBe(false);
    expect(w.documentName(key)).toBe("Borrador 1");

    const st0 = await w.handle({ op: "state", path: key });
    expect(st0).toMatchObject({ path: key, dirty: true, persisted: false, version: 0 });

    // Editing in RAM works without creating any autosave or lock files on disk.
    await w.handle({ op: "createNode", path: key, node: { type: "rect" } });
    expect(w.isDirty(key)).toBe(true);
    expect(w.isPersisted(key)).toBe(false);

    // Save without saveAs is rejected for an unsaved RAM session.
    await rejects(w.handle({ op: "save", path: key }), "INVALID_OPERATION");

    // Save with copy:true writes a template/copy on disk while leaving the RAM session untouched.
    const tplPath = join(dir, "mi-plantilla.vctt");
    await w.handle({ op: "save", path: key, saveAs: tplPath, copy: true });
    expect(await exists(tplPath)).toBe(true);
    expect(w.isOpen(key)).toBe(true);
    expect(w.isPersisted(key)).toBe(false);
    expect(w.isDirty(key)).toBe(true);

    // Save with saveAs persists the RAM session to disk, re-keys it, emits moved, and clears dirty.
    const destPath = join(dir, "borrador.vct");
    const saved = await w.handle({ op: "save", path: key, saveAs: destPath });
    expect(saved.path).toBe(destPath);
    expect(await exists(destPath)).toBe(true);
    expect(w.isOpen(key)).toBe(false);
    expect(w.isOpen(destPath)).toBe(true);
    expect(w.isPersisted(destPath)).toBe(true);
    expect(w.isDirty(destPath)).toBe(false);
    expect(events.some((e) => e.type === "moved" && e.from === key && e.to === destPath)).toBe(true);
    const stSaved = await w.handle({ op: "state", path: destPath });
    expect(stSaved).toMatchObject({ path: destPath, dirty: false, persisted: true });
  });

  it("newFromTemplate into untitled:<id> clones the template into RAM and close frees it cleanly", async () => {
    const dir = await tmp();
    const tplPath = join(dir, "base.vctt");
    const w = workspace();
    await w.handle(createOp(tplPath));
    await w.handle({ op: "createNode", path: tplPath, node: { type: "ellipse" } });
    await w.handle({ op: "save", path: tplPath });
    await w.handle({ op: "close", path: tplPath });

    const key = "untitled:from_tpl";
    const created = await w.handle({ op: "newFromTemplate", path: key, templatePath: tplPath, name: "Copia RAM" });
    expect(created.summary.name).toBe("Copia RAM");
    expect(created.summary.layers[0]!.children).toHaveLength(1);
    expect(w.isPersisted(key)).toBe(false);
    expect(w.isDirty(key)).toBe(true);

    // Closing drops the RAM session without error; subsequent ops report NOT_OPEN.
    await w.handle({ op: "close", path: key, discard: true });
    expect(w.isOpen(key)).toBe(false);
    await rejects(w.handle({ op: "state", path: key }), "NOT_OPEN");
  });

  it("rejects open on untitled:<id> and saveAs to untitled:<id>", async () => {
    const dir = await tmp();
    const diskPath = join(dir, "real.vct");
    const w = workspace();
    await w.handle(createOp(diskPath));
    await rejects(w.handle({ op: "open", path: "untitled:nope" }), "INVALID_PATH");
    await rejects(w.handle({ op: "save", path: diskPath, saveAs: "untitled:nope" }), "INVALID_PATH");
  });
});
