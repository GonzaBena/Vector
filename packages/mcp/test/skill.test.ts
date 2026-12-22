import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { Workspace } from "@vector/server";
import { LocalBackend } from "../src/backend";
import { cleanups, connect, fonts, runCleanups } from "./helpers";

const skillFile = (rel: string) => fileURLToPath(new URL(`../../../.agents/skills/vector/${rel}`, import.meta.url));

afterEach(runCleanups);

describe("vector skill", () => {
  it("mentions every MCP tool, so adding a tool without documenting it fails", async () => {
    const client = await connect(new LocalBackend(new Workspace({ systemFonts: fonts() })));
    const names = (await client.listTools()).tools.map((t) => t.name);
    const docs = (await readFile(skillFile("SKILL.md"), "utf8")) + (await readFile(skillFile("references/schema.md"), "utf8"));
    expect(names.filter((n) => !docs.includes(n))).toEqual([]);
  });
});
