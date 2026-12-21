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
import { TerminalManager } from "../src/terminal/manager";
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

  it("installs and uninstalls Vector MCP cleanly across Claude, Gemini, OpenCode (JSONC), Codex (TOML), and Pi preserving existing config", async () => {
    const fakeHome = await mkdtemp(join(tmpdir(), "vector-mcp-home-"));
    cleanups.push(() => rm(fakeHome, { recursive: true, force: true }));
    const xdgConfig = join(fakeHome, ".config");
    const env = { ...process.env, XDG_CONFIG_HOME: xdgConfig };
    const projectDir = "/tmp/vector-repo";

    // Seed pre-existing configs with other settings/servers and JSONC comments
    await writeFile(join(fakeHome, ".claude.json"), JSON.stringify({ theme: "dark", mcpServers: { other: { command: "foo" } } }), "utf8");
    await mkdir(join(fakeHome, ".gemini"), { recursive: true });
    await writeFile(join(fakeHome, ".gemini", "settings.json"), JSON.stringify({ general: { ok: true }, mcpServers: { obsidian: { command: "obs" } } }), "utf8");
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
    expect(initial.every((s) => !s.mcpConfigured)).toBe(true);

    // Install into all 5 (including Pi)
    for (const id of ["claude", "gemini", "opencode", "codex", "pi"] as const) {
      const res = await installMcpForAgent(id, opts);
      expect(res.mcpConfigured).toBe(true);
    }

    const piCfg = JSON.parse(await readFile(join(fakeHome, ".pi", "agent", "mcp.json"), "utf8")) as Record<string, any>;
    expect(piCfg.mcpServers.vector).toEqual({
      command: "pnpm",
      args: ["--dir", projectDir, "vector-mcp"],
    });

    const claudeCfg = JSON.parse(await readFile(join(fakeHome, ".claude.json"), "utf8")) as Record<string, any>;
    expect(claudeCfg.theme).toBe("dark");
    expect(claudeCfg.mcpServers.other).toEqual({ command: "foo" });
    expect(claudeCfg.mcpServers.vector).toEqual({
      type: "stdio",
      command: "pnpm",
      args: ["--dir", projectDir, "vector-mcp"],
    });

    const geminiCfg = JSON.parse(await readFile(join(fakeHome, ".gemini", "settings.json"), "utf8")) as Record<string, any>;
    expect(geminiCfg.mcpServers.obsidian).toEqual({ command: "obs" });
    expect(geminiCfg.mcpServers.vector.args).toEqual(["--dir", projectDir, "vector-mcp"]);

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
    const customJson = JSON.parse(await readFile(join(fakeHome, ".my-agent", "mcp.json"), "utf8")) as Record<string, any>;
    expect(customJson.mcpServers.vector.args).toEqual(["--dir", projectDir, "vector-mcp"]);
    const customRemoved = await uninstallCustomMcpConfig("~/.my-agent/mcp.json", opts);
    expect(customRemoved.mcpConfigured).toBe(false);
    await expect(installCustomMcpConfig("/etc/passwd", opts)).rejects.toThrow();
    await expect(installCustomMcpConfig("~/.my-agent/config.txt", opts)).rejects.toThrow();

    // Uninstall from all 5 preserves everything else
    for (const id of ["claude", "gemini", "opencode", "codex", "pi"] as const) {
      const res = await uninstallMcpForAgent(id, opts);
      expect(res.mcpConfigured).toBe(false);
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

    // HTTP MCP install + status + uninstall
    const installRes = await fetch(`${base}/api/terminal/mcp/install`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ agentId: "claude" }),
    });
    expect(installRes.status).toBe(200);
    const installed = (await installRes.json()) as { status: { agentId: string; mcpConfigured: boolean } };
    expect(installed.status.mcpConfigured).toBe(true);

    const statusRes = await fetch(`${base}/api/terminal/mcp/status`);
    const statusJson = (await statusRes.json()) as { agents: { agentId: string; mcpConfigured: boolean }[] };
    expect(statusJson.agents.find((a) => a.agentId === "claude")?.mcpConfigured).toBe(true);

    const uninstallRes = await fetch(`${base}/api/terminal/mcp/uninstall`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ agentId: "claude" }),
    });
    expect(uninstallRes.status).toBe(200);
    const uninstalled = (await uninstallRes.json()) as { status: { mcpConfigured: boolean } };
    expect(uninstalled.status.mcpConfigured).toBe(false);
  });
});
