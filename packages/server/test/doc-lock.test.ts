import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SystemFonts } from "../src/fonts/system";
import { parseOperation } from "../src/protocol";
import { Workspace } from "../src/workspace";

const dirs: string[] = [];
async function tmp(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), "vector-lock-"));
  dirs.push(d);
  return d;
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

const fonts = () => new SystemFonts([]);

describe("cross-process document lock", () => {
  it("blocks another live process with FILE_LOCKED until closed, and cleans dead pid locks", async () => {
    const dir = await tmp();
    const p = join(dir, "caja.vct");
    const alive = new Set([1001, 1002]);
    const isPidAlive = (pid: number) => alive.has(pid);

    const w1 = new Workspace({ systemFonts: fonts(), pid: 1001, isPidAlive });
    const w2 = new Workspace({ systemFonts: fonts(), pid: 1002, isPidAlive });

    await w1.handle({ op: "create", path: p, name: "Caja", width: 100, height: 100, colorMode: "rgb" });
    await expect(stat(`${p}.lock`)).resolves.toBeDefined();

    // Another live process cannot open it.
    await expect(w2.handle({ op: "open", path: p })).rejects.toMatchObject({ code: "FILE_LOCKED" });

    // Once w1 closes it, the lock is gone and w2 opens cleanly.
    await w1.handle({ op: "close", path: p });
    await expect(stat(`${p}.lock`)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(w2.handle({ op: "open", path: p })).resolves.toBeDefined();

    // Simulate crash of w2 (process 1002 dies without closing): w3 with pid 1003 recovers the orphan lock.
    alive.delete(1002);
    alive.add(1003);
    const w3 = new Workspace({ systemFonts: fonts(), pid: 1003, isPidAlive });
    await expect(w3.handle({ op: "open", path: p })).resolves.toBeDefined();
    await w3.closeAll();
    await expect(stat(`${p}.lock`)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("transfers the lock on saveAs and refuses exporting onto .lock", async () => {
    const dir = await tmp();
    const a = join(dir, "a.vct");
    const b = join(dir, "b.vct");
    const w = new Workspace({ systemFonts: fonts(), pid: 2001, isPidAlive: () => true });
    await w.handle({ op: "create", path: a, name: "A", width: 50, height: 50, colorMode: "rgb" });
    await w.handle({ op: "save", path: a, saveAs: b });
    await expect(stat(`${a}.lock`)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(`${b}.lock`)).resolves.toBeDefined();
    await w.closeAll();
    await expect(stat(`${b}.lock`)).rejects.toMatchObject({ code: "ENOENT" });

    expect(() => parseOperation({ op: "export", path: a, format: "pdf", outPath: `${a}.lock` })).toThrow(
      expect.objectContaining({ code: "INVALID_PATH" }),
    );
  });

  it("ignores corrupt orphan lock files left on disk", async () => {
    const dir = await tmp();
    const p = join(dir, "c.vct");
    const w1 = new Workspace({ systemFonts: fonts(), pid: 3001, isPidAlive: () => true });
    await w1.handle({ op: "create", path: p, name: "C", width: 50, height: 50, colorMode: "rgb" });
    await w1.closeAll();
    await writeFile(`${p}.lock`, "not-json");
    const w2 = new Workspace({ systemFonts: fonts(), pid: 3002, isPidAlive: () => true });
    await expect(w2.handle({ op: "open", path: p })).resolves.toBeDefined();
    await w2.closeAll();
  });
});
