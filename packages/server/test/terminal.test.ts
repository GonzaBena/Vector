import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { SystemFonts } from "../src/fonts/system";
import { startServer } from "../src/hub";
import { parseCommandLine } from "../src/terminal/agents";
import { injectSidebarSkillArgs, TerminalManager } from "../src/terminal/manager";
import {
  installCustomMcpConfig,
  installMcpForAgent,
  listMcpAgentStatuses,
  uninstallCustomMcpConfig,
  uninstallMcpForAgent,
} from "../src/terminal/mcp-install";
import { Workspace } from "../src/workspace";

const fontFx = (n: string) => fileURLToPath(new URL(`../../core/test/fixtures/fonts/${n}`, import.meta.url));
const fonts = new SystemFonts([
  { family: "Noto Sans", weight: 400, style: "normal", path: fontFx("NotoSans-Regular.ttf") },
]);

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

async function serve() {
  const workspace = new Workspace({ systemFonts: fonts, log: () => {} });
  const server = await startServer({ port: 0, workspace });
  cleanups.push(() => server.close());
  return { server, workspace };
}

function rawGet(port: number, path: string, headers: Record<string, string> = {}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port, path, method: "GET", headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
    req.end();
  });
}

describe("Local PTY Terminal API & WebSocket", () => {
  it("parseCommandLine splits commands with quotes and escapes", () => {
    expect(parseCommandLine('claude --model "claude sonnet" --flag \'a b\' plain\\ arg')).toEqual([
      "claude",
      "--model",
      "claude sonnet",
      "--flag",
      "a b",
      "plain arg",
    ]);
    expect(parseCommandLine("   ")).toEqual([]);
  });

  it("lists agents, spawns a PTY session, streams I/O + resize over WS, replays on reattach, and closes", async () => {
    const { server } = await serve();
    const base = `http://127.0.0.1:${server.port}`;

    // 1. Detect agents (shell must always be present)
    const agentsRes = await fetch(`${base}/api/terminal/agents`);
    expect(agentsRes.status).toBe(200);
    const { agents } = (await agentsRes.json()) as { agents: { id: string; installed: boolean }[] };
    expect(agents.some((a) => a.id === "shell" && a.installed)).toBe(true);

    // 2. Spawn interactive sh session via custom command
    const createRes = await fetch(`${base}/api/terminal/sessions/create`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        agentId: "custom",
        command: "/bin/sh -c 'echo PORT=$VECTOR_PORT; read line; echo GOT:$line; stty size'",
        cols: 90,
        rows: 28,
      }),
    });
    expect(createRes.status).toBe(200);
    const { session } = (await createRes.json()) as { session: { id: string; title: string; status: string } };
    expect(session.status).toBe("running");

    // 3. Connect WS, verify VECTOR_PORT injection, send input + resize, receive output and exit
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws/terminal?id=${encodeURIComponent(session.id)}`);
    cleanups.push(() => ws.close());

    let output = "";
    let exitCode: number | null = null;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timeout, output so far: ${JSON.stringify(output)}`)), 5000);
      let sent = false;
      ws.on("error", reject);
      ws.on("message", (raw) => {
        const msg = JSON.parse(String(raw)) as { type: string; replay?: string; data?: string; code?: number };
        if (msg.type === "ready" && msg.replay) output += msg.replay;
        if (msg.type === "data" && msg.data) output += msg.data;
        if (!sent && output.includes(`PORT=${server.port}`)) {
          sent = true;
          ws.send(JSON.stringify({ type: "resize", cols: 100, rows: 32 }));
          ws.send(JSON.stringify({ type: "input", data: "hola-vector\n" }));
        }
        if (msg.type === "exit") {
          exitCode = msg.code ?? -1;
          clearTimeout(timer);
          resolve();
        }
      });
    });

    expect(output).toContain(`PORT=${server.port}`);
    expect(output).toContain("GOT:hola-vector");
    expect(output).toMatch(/32\s+100/);
    expect(exitCode).toBe(0);

    // 4. Rename session
    const renameRes = await fetch(`${base}/api/terminal/sessions/rename`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: session.id, title: "Mi conversación" }),
    });
    expect(renameRes.status).toBe(200);
    const renamed = (await renameRes.json()) as { session: { title: string } };
    expect(renamed.session.title).toBe("Mi conversación");

    // 5. Reattach replays previous output
    const ws2 = new WebSocket(`ws://127.0.0.1:${server.port}/ws/terminal?id=${encodeURIComponent(session.id)}`);
    cleanups.push(() => ws2.close());
    const ready2 = await new Promise<{ type: string; replay?: string }>((resolve, reject) => {
      ws2.once("error", reject);
      ws2.once("message", (raw) => resolve(JSON.parse(String(raw)) as { type: string; replay?: string }));
    });
    expect(ready2.type).toBe("ready");
    expect(ready2.replay).toContain("GOT:hola-vector");

    // 6. Close session removes it from list
    const closeRes = await fetch(`${base}/api/terminal/sessions/close`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: session.id }),
    });
    expect(closeRes.status).toBe(200);

    const listRes = await fetch(`${base}/api/terminal/sessions`);
    const listed = (await listRes.json()) as { sessions: unknown[] };
    expect(listed.sessions).toHaveLength(0);
  });

  it("enforces loopback Host and Origin checks on /api/terminal/* and /ws/terminal", async () => {
    const { server } = await serve();

    const badHost = await rawGet(server.port, "/api/terminal/agents", { Host: "evil.example.com" });
    expect(badHost.status).toBe(403);

    const badOrigin = await rawGet(server.port, "/api/terminal/agents", {
      Host: `127.0.0.1:${server.port}`,
      Origin: "https://evil.example.com",
    });
    expect(badOrigin.status).toBe(403);

    const wsStatus = await new Promise<number>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws/terminal?id=test`, {
        headers: { Origin: "https://evil.example.com" },
      });
      ws.once("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
      ws.once("error", () => {});
    });
    expect(wsStatus).toBe(403);
  });

  it("installs and uninstalls Vector MCP cleanly across Claude, Antigravity, OpenCode (JSONC), Codex (TOML), and Pi preserving existing config", async () => {
    const fakeHome = await mkdtemp(join(tmpdir(), "vector-mcp-home-"));
    cleanups.push(() => rm(fakeHome, { recursive: true, force: true }));
    const xdgConfig = join(fakeHome, ".config");
    const env = { ...process.env, XDG_CONFIG_HOME: xdgConfig };
    const projectDir = "/tmp/vector-repo";

    // Seed pre-existing configs with other settings/servers and JSONC comments
    await writeFile(join(fakeHome, ".claude.json"), JSON.stringify({ theme: "dark", mcpServers: { other: { command: "foo" } } }), "utf8");
    await mkdir(join(fakeHome, ".gemini", "config"), { recursive: true });
    await writeFile(join(fakeHome, ".gemini", "config", "mcp_config.json"), JSON.stringify({ mcpServers: { obsidian: { command: "obs" } } }), "utf8");
    await mkdir(join(xdgConfig, "opencode"), { recursive: true });
    await writeFile(
      join(xdgConfig, "opencode", "opencode.jsonc"),
      `{\n  // user comment\n  "$schema": "https://opencode.ai/config.json",\n  "model": "gpt-5",\n}\n`,
      "utf8",
    );
    await mkdir(join(fakeHome, ".codex"), { recursive: true });
    await writeFile(
      join(fakeHome, ".codex", "config.toml"),
      `model = "o3"\n\n[mcp_servers.other]\ncommand = "node"\nargs = ["x.js"]\n`,
      "utf8",
    );

    const opts = { home: fakeHome, env, projectDir, port: 7431 };
    const initial = await listMcpAgentStatuses(opts);
    expect(initial.every((s) => !s.mcpConfigured && !s.skillInstalled)).toBe(true);

    // Install into all 5 (including Pi) — installs both MCP config and Vector skill
    for (const id of ["claude", "antigravity", "opencode", "codex", "pi"] as const) {
      const res = await installMcpForAgent(id, opts);
      expect(res.mcpConfigured).toBe(true);
      expect(res.skillInstalled).toBe(true);
      expect(res.skillPath).toBeTruthy();
      const skillMd = await readFile(join(res.skillPath!, "SKILL.md"), "utf8");
      expect(skillMd).toContain("name: vector");
      const schemaMd = await readFile(join(res.skillPath!, "references", "schema.md"), "utf8");
      expect(schemaMd).toContain("create_node");
    }

    // Verify exact skill install locations per agent
    expect(await readFile(join(fakeHome, ".claude", "skills", "vector", "SKILL.md"), "utf8")).toContain("name: vector");
    expect(await readFile(join(fakeHome, ".gemini", "config", "skills", "vector", "SKILL.md"), "utf8")).toContain("name: vector");
    expect(await readFile(join(xdgConfig, "opencode", "skills", "vector", "SKILL.md"), "utf8")).toContain("name: vector");
    expect(await readFile(join(fakeHome, ".codex", "skills", "vector", "SKILL.md"), "utf8")).toContain("name: vector");
    expect(await readFile(join(fakeHome, ".pi", "agent", "skills", "vector", "SKILL.md"), "utf8")).toContain("name: vector");

    const piCfg = JSON.parse(await readFile(join(fakeHome, ".pi", "agent", "mcp.json"), "utf8")) as Record<string, any>;
    expect(piCfg.mcpServers.vector).toEqual({
      command: "pnpm",
      args: ["--dir", projectDir, "vector-mcp"],
      exposure: "direct",
    });

    const claudeCfg = JSON.parse(await readFile(join(fakeHome, ".claude.json"), "utf8")) as Record<string, any>;
    expect(claudeCfg.theme).toBe("dark");
    expect(claudeCfg.mcpServers.other).toEqual({ command: "foo" });
    expect(claudeCfg.mcpServers.vector).toEqual({
      type: "stdio",
      command: "pnpm",
      args: ["--dir", projectDir, "vector-mcp"],
    });

    const agyCfg = JSON.parse(await readFile(join(fakeHome, ".gemini", "config", "mcp_config.json"), "utf8")) as Record<string, any>;
    expect(agyCfg.mcpServers.obsidian).toEqual({ command: "obs" });
    expect(agyCfg.mcpServers.vector.args).toEqual(["--dir", projectDir, "vector-mcp"]);

    const opencodeCfg = JSON.parse(await readFile(join(xdgConfig, "opencode", "opencode.jsonc"), "utf8")) as Record<string, any>;
    expect(opencodeCfg.model).toBe("gpt-5");
    expect(opencodeCfg.mcp.vector).toEqual({
      type: "local",
      command: ["pnpm", "--dir", projectDir, "vector-mcp"],
      enabled: true,
    });

    const codexToml = await readFile(join(fakeHome, ".codex", "config.toml"), "utf8");
    expect(codexToml).toContain('[mcp_servers.other]');
    expect(codexToml).toContain('[mcp_servers.vector]');
    expect(codexToml).toContain('args = ["--dir", "/tmp/vector-repo", "vector-mcp"]');

    // Custom JSON MCP path works inside home and refuses paths outside home or non-JSON
    const customRes = await installCustomMcpConfig("~/.my-agent/mcp.json", opts);
    expect(customRes.mcpConfigured).toBe(true);
    expect(customRes.skillInstalled).toBe(true);
    expect(await readFile(join(fakeHome, ".agents", "skills", "vector", "SKILL.md"), "utf8")).toContain("name: vector");
    const customJson = JSON.parse(await readFile(join(fakeHome, ".my-agent", "mcp.json"), "utf8")) as Record<string, any>;
    expect(customJson.mcpServers.vector.args).toEqual(["--dir", projectDir, "vector-mcp"]);
    const customRemoved = await uninstallCustomMcpConfig("~/.my-agent/mcp.json", opts);
    expect(customRemoved.mcpConfigured).toBe(false);
    expect(customRemoved.skillInstalled).toBe(false);
    await expect(installCustomMcpConfig("/etc/passwd", opts)).rejects.toThrow();
    await expect(installCustomMcpConfig("~/.my-agent/config.txt", opts)).rejects.toThrow();

    // Uninstall from all 5 preserves everything else and removes Vector skill links
    for (const id of ["claude", "antigravity", "opencode", "codex", "pi"] as const) {
      const res = await uninstallMcpForAgent(id, opts);
      expect(res.mcpConfigured).toBe(false);
      expect(res.skillInstalled).toBe(false);
    }

    const claudeAfter = JSON.parse(await readFile(join(fakeHome, ".claude.json"), "utf8")) as Record<string, any>;
    expect(claudeAfter.mcpServers.other).toEqual({ command: "foo" });
    expect(claudeAfter.mcpServers.vector).toBeUndefined();

    const codexAfter = await readFile(join(fakeHome, ".codex", "config.toml"), "utf8");
    expect(codexAfter).toContain("[mcp_servers.other]");
    expect(codexAfter).not.toContain("[mcp_servers.vector]");
  });

  it("supports custom agent label on session creation and HTTP /api/terminal/mcp/* endpoints", async () => {
    const fakeHome = await mkdtemp(join(tmpdir(), "vector-mcp-http-"));
    cleanups.push(() => rm(fakeHome, { recursive: true, force: true }));
    const workspace = new Workspace({ systemFonts: fonts, log: () => {} });
    const terminal = new TerminalManager({ home: fakeHome, projectDir: "/tmp/vector-proj" });
    const server = await startServer({ port: 0, workspace, terminal });
    cleanups.push(() => server.close());
    const base = `http://127.0.0.1:${server.port}`;

    // Custom label becomes session agentLabel and title
    const createRes = await fetch(`${base}/api/terminal/sessions/create`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ agentId: "custom-sonnet", label: "Claude Sonnet", command: "/bin/sh -c 'exit 0'" }),
    });
    expect(createRes.status).toBe(200);
    const created = (await createRes.json()) as { session: { title: string; agentLabel: string } };
    expect(created.session.agentLabel).toBe("Claude Sonnet");
    expect(created.session.title).toBe("Claude Sonnet");

    // HTTP MCP install + status + uninstall (installs and removes skill too)
    const installRes = await fetch(`${base}/api/terminal/mcp/install`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ agentId: "claude" }),
    });
    expect(installRes.status).toBe(200);
    const installed = (await installRes.json()) as {
      status: { agentId: string; mcpConfigured: boolean; skillInstalled?: boolean };
    };
    expect(installed.status.mcpConfigured).toBe(true);
    expect(installed.status.skillInstalled).toBe(true);

    const statusRes = await fetch(`${base}/api/terminal/mcp/status`);
    const statusJson = (await statusRes.json()) as {
      agents: { agentId: string; mcpConfigured: boolean; skillInstalled?: boolean }[];
    };
    expect(statusJson.agents.find((a) => a.agentId === "claude")?.mcpConfigured).toBe(true);
    expect(statusJson.agents.find((a) => a.agentId === "claude")?.skillInstalled).toBe(true);

    const uninstallRes = await fetch(`${base}/api/terminal/mcp/uninstall`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ agentId: "claude" }),
    });
    expect(uninstallRes.status).toBe(200);
    const uninstalled = (await uninstallRes.json()) as { status: { mcpConfigured: boolean; skillInstalled?: boolean } };
    expect(uninstalled.status.mcpConfigured).toBe(false);
    expect(uninstalled.status.skillInstalled).toBe(false);
  });

  it("starts agent sessions in the active document directory with matching PWD and VECTOR_ACTIVE_DOC", async () => {
    const docDir = await mkdtemp(join(tmpdir(), "vector-doc-cwd-"));
    cleanups.push(() => rm(docDir, { recursive: true, force: true }));
    const docPath = join(docDir, "caja.vct");

    const workspace = new Workspace({ systemFonts: fonts, log: () => {} });
    workspace.syncEditorContext({ editorConnected: true, activePath: docPath });
    const terminal = new TerminalManager({
      env: { ...process.env, PWD: "/tmp" },
    });
    const server = await startServer({ port: 0, workspace, terminal });
    cleanups.push(() => server.close());
    const base = `http://127.0.0.1:${server.port}`;

    // Explicit docPath sets cwd, PWD, and VECTOR_ACTIVE_DOC
    const res1 = await fetch(`${base}/api/terminal/sessions/create`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        command: `${process.execPath} -e "console.log(JSON.stringify({cwd:process.cwd(),pwd:process.env.PWD,doc:process.env.VECTOR_ACTIVE_DOC}))"`,
        docPath,
      }),
    });
    expect(res1.status).toBe(200);
    const { session: s1 } = (await res1.json()) as { session: { id: string; cwd: string } };
    expect(s1.cwd).toBe(docDir);

    const output = await new Promise<string>((resolve, reject) => {
      let buf = "";
      const timer = setTimeout(() => reject(new Error(`timeout waiting for output: ${buf}`)), 5000);
      const attached = terminal.attach(s1.id, {
        onData: (chunk) => {
          buf += chunk;
          if (buf.includes(docPath)) {
            clearTimeout(timer);
            attached?.detach();
            resolve(buf);
          }
        },
        onExit: () => {
          clearTimeout(timer);
          attached?.detach();
          resolve(buf);
        },
        onClosed: () => {},
      });
      if (attached && attached.replay.includes(docPath)) {
        clearTimeout(timer);
        attached.detach();
        resolve(attached.replay);
      }
    });
    expect(output).toContain(`"cwd":"${docDir}"`);
    expect(output).toContain(`"pwd":"${docDir}"`);
    expect(output).toContain(`"doc":"${docPath}"`);

    // Omitting docPath falls back to workspace.activePath()
    const res2 = await fetch(`${base}/api/terminal/sessions/create`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ command: "/bin/sh -c 'exit 0'" }),
    });
    expect(res2.status).toBe(200);
    const { session: s2 } = (await res2.json()) as { session: { cwd: string } };
    expect(s2.cwd).toBe(docDir);
  });

  it("injects Vector skill prompt flags for interactive Claude and Pi launches without overriding explicit flags", () => {
    const skillDir = "/repo/.agents/skills/vector";
    const claudeArgs = injectSidebarSkillArgs(["/usr/local/bin/claude", "--model", "sonnet"], skillDir);
    expect(claudeArgs).toContain("--append-system-prompt");
    expect(claudeArgs.at(-1)).toContain("/repo/.agents/skills/vector/SKILL.md");

    // Does not override user-specified system prompt or subcommands
    expect(injectSidebarSkillArgs(["claude", "--append-system-prompt", "custom"], skillDir)).toEqual([
      "claude",
      "--append-system-prompt",
      "custom",
    ]);
    expect(injectSidebarSkillArgs(["claude", "mcp", "list"], skillDir)).toEqual(["claude", "mcp", "list"]);

    // Pi gets SKILL.md directly via --append-system-prompt
    expect(injectSidebarSkillArgs(["/usr/bin/pi"], skillDir)).toEqual([
      "/usr/bin/pi",
      "--append-system-prompt",
      "/repo/.agents/skills/vector/SKILL.md",
    ]);
    expect(injectSidebarSkillArgs(["pi", "--no-skills"], skillDir)).toEqual(["pi", "--no-skills"]);

    // Other CLIs (agy, codex, opencode) are left untouched (they load via MCP instructions + skill)
    expect(injectSidebarSkillArgs(["agy"], skillDir)).toEqual(["agy"]);
    expect(injectSidebarSkillArgs(["codex"], skillDir)).toEqual(["codex"]);
  });
});
