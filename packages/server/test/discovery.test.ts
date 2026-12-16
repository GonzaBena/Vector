import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readHubDiscovery, removeHubDiscovery, writeHubDiscovery } from "../src/discovery";

const dirs: string[] = [];
async function tmp(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), "vector-disc-"));
  dirs.push(d);
  return d;
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe("hub discovery", () => {
  it("writes, reads for a live pid, and removes only when pid matches", async () => {
    const file = join(await tmp(), "sub", "hub.json");
    await writeHubDiscovery(7499, { file, pid: 1001 });
    expect(await readHubDiscovery({ file, isAlive: (p) => p === 1001 })).toEqual({ pid: 1001, port: 7499 });

    // Different pid does not delete our discovery file.
    await removeHubDiscovery({ file, pid: 2002 });
    expect(await readHubDiscovery({ file, isAlive: (p) => p === 1001 })).toEqual({ pid: 1001, port: 7499 });

    // Matching pid deletes it.
    await removeHubDiscovery({ file, pid: 1001 });
    expect(await readHubDiscovery({ file, isAlive: () => true })).toBeNull();
  });

  it("cleans up a stale discovery file whose pid is dead", async () => {
    const file = join(await tmp(), "hub.json");
    await writeHubDiscovery(7500, { file, pid: 999999 });
    expect(await readHubDiscovery({ file, isAlive: () => false })).toBeNull();
    await expect(stat(file)).rejects.toMatchObject({ code: "ENOENT" });
  });
});
