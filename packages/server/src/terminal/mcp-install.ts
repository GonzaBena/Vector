import { chmod, cp, lstat, mkdir, readFile, rename, rm, stat, symlink, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { resolveProjectDir } from "../runtime-paths";
import { builtinAgentProfiles, resolveExecutable } from "./agents";

export type SupportedMcpAgentId = "claude" | "antigravity" | "opencode" | "codex" | "pi";

export const SUPPORTED_MCP_AGENTS: readonly SupportedMcpAgentId[] = ["claude", "antigravity", "opencode", "codex", "pi"];

export function isSupportedMcpAgent(id: string): id is SupportedMcpAgentId {
  return (SUPPORTED_MCP_AGENTS as readonly string[]).includes(id);
}

export type AgentMcpStatus = {
  agentId: SupportedMcpAgentId;
  label: string;
  installed: boolean;
  mcpConfigured: boolean;
  configPath: string;
  skillInstalled?: boolean;
  skillPath?: string;
  detail?: string;
};

export type McpInstallOptions = {
  port?: number;
  projectDir?: string;
  home?: string;
  env?: NodeJS.ProcessEnv;
};

const DEFAULT_PORT = 7431;
const VECTOR_SKILL_NAME = "vector";

export function defaultProjectDir(): string {
  return resolveProjectDir(import.meta.url);
}

/** Resolves the canonical Vector skill folder (`.agents/skills/vector`) in `projectDir` or the package repo. */
export async function resolveVectorSkillSourceDir(projectDir: string = defaultProjectDir()): Promise<string | undefined> {
  const candidates = [
    join(projectDir, ".agents", "skills", VECTOR_SKILL_NAME),
    join(projectDir, "skills", VECTOR_SKILL_NAME),
    join(defaultProjectDir(), ".agents", "skills", VECTOR_SKILL_NAME),
    join(defaultProjectDir(), "skills", VECTOR_SKILL_NAME),
  ];
  for (const dir of candidates) {
    if (await fileExists(join(dir, "SKILL.md"))) return dir;
  }
  return undefined;
}

/** Returns the global skill directory(ies) that a given agent CLI discovers. */
export function skillPathsForAgent(
  agentId: SupportedMcpAgentId,
  home: string = homedir(),
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  switch (agentId) {
    case "claude":
      return [join(home, ".claude", "skills", VECTOR_SKILL_NAME)];
    case "antigravity":
      return [join(home, ".gemini", "config", "skills", VECTOR_SKILL_NAME)];
    case "opencode": {
      const xdg = env.XDG_CONFIG_HOME?.trim();
      const base = xdg && xdg.length > 0 ? xdg : join(home, ".config");
      return [join(base, "opencode", "skills", VECTOR_SKILL_NAME)];
    }
    case "codex":
      return [join(home, ".codex", "skills", VECTOR_SKILL_NAME)];
    case "pi": {
      const piDir = env.PI_CODING_AGENT_DIR?.trim();
      const base = piDir && piDir.length > 0 ? piDir : join(home, ".pi", "agent");
      return [join(base, "skills", VECTOR_SKILL_NAME)];
    }
  }
}

function customSkillPath(home: string = homedir()): string {
  return join(home, ".agents", "skills", VECTOR_SKILL_NAME);
}

async function isSkillInstalled(targetPaths: readonly string[]): Promise<boolean> {
  if (targetPaths.length === 0) return false;
  for (const p of targetPaths) {
    if (!(await fileExists(join(p, "SKILL.md")))) return false;
  }
  return true;
}

async function isVectorOwnedSkillDir(targetPath: string): Promise<boolean> {
  try {
    const raw = await readFile(join(targetPath, "SKILL.md"), "utf8");
    return /^name:\s*vector\s*$/m.test(raw);
  } catch {
    return false;
  }
}

async function installSkillAt(targetPath: string, sourceDir: string): Promise<void> {
  if (resolve(targetPath) === resolve(sourceDir)) return;
  await mkdir(dirname(targetPath), { recursive: true });
  try {
    const lst = await lstat(targetPath);
    if (lst.isSymbolicLink()) {
      await unlink(targetPath);
    } else if (lst.isDirectory()) {
      await rm(targetPath, { recursive: true, force: true });
    } else {
      await unlink(targetPath);
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  try {
    await symlink(sourceDir, targetPath, "dir");
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "EPERM" || code === "ENOSYS" || code === "EXDEV") {
      await cp(sourceDir, targetPath, { recursive: true });
    } else {
      throw e;
    }
  }
}

async function uninstallSkillAt(targetPath: string): Promise<void> {
  try {
    const lst = await lstat(targetPath);
    if (lst.isSymbolicLink()) {
      await unlink(targetPath);
    } else if (lst.isDirectory() && (await isVectorOwnedSkillDir(targetPath))) {
      await rm(targetPath, { recursive: true, force: true });
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
}

async function installVectorSkillForPaths(targetPaths: readonly string[], projectDir: string): Promise<void> {
  const sourceDir = await resolveVectorSkillSourceDir(projectDir);
  if (!sourceDir) return;
  for (const target of targetPaths) {
    await installSkillAt(target, sourceDir);
  }
}

async function uninstallVectorSkillForPaths(targetPaths: readonly string[]): Promise<void> {
  for (const target of targetPaths) {
    await uninstallSkillAt(target);
  }
}

/** Strips `//` and `/* ... *\/` comments and trailing commas from JSONC while keeping strings intact. */
export function parseJsonc(raw: string): unknown {
  let out = "";
  let inString = false;
  let escaped = false;
  let i = 0;
  while (i < raw.length) {
    const ch = raw[i]!;
    const next = raw[i + 1];
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      i++;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      i++;
      continue;
    }
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < raw.length && raw[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < raw.length && !(raw[i] === "*" && raw[i + 1] === "/")) i++;
      i += 2;
      continue;
    }
    out += ch;
    i++;
  }
  // Remove trailing commas before `}` or `]`.
  const noTrailing = out.replace(/,\s*([}\]])/g, "$1");
  return JSON.parse(noTrailing);
}

async function fileExists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

async function atomicWriteText(filePath: string, content: string, defaultMode = 0o644): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  let mode = defaultMode;
  try {
    const st = await stat(filePath);
    mode = st.mode & 0o777;
  } catch {
    // new file
  }
  const tmp = `${filePath}.vector-tmp-${process.pid}-${Date.now()}`;
  await writeFile(tmp, content, { encoding: "utf8", mode });
  await chmod(tmp, mode).catch(() => undefined);
  await rename(tmp, filePath);
}

export async function configPathForAgent(
  agentId: SupportedMcpAgentId,
  home: string = homedir(),
  env: NodeJS.ProcessEnv = process.env,
): Promise<string> {
  switch (agentId) {
    case "claude":
      return join(home, ".claude.json");
    case "antigravity":
      return join(home, ".gemini", "config", "mcp_config.json");
    case "opencode": {
      const xdg = env.XDG_CONFIG_HOME?.trim();
      const base = xdg && xdg.length > 0 ? xdg : join(home, ".config");
      const jsonc = join(base, "opencode", "opencode.jsonc");
      if (await fileExists(jsonc)) return jsonc;
      return join(base, "opencode", "opencode.json");
    }
    case "codex":
      return join(home, ".codex", "config.toml");
    case "pi": {
      const piDir = env.PI_CODING_AGENT_DIR?.trim();
      const base = piDir && piDir.length > 0 ? piDir : join(home, ".pi", "agent");
      return join(base, "mcp.json");
    }
  }
}

function asRecord(v: unknown): Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? { ...(v as Record<string, unknown>) } : {};
}

function vectorMcpArgs(projectDir: string): string[] {
  return ["--dir", projectDir, "vector-mcp"];
}

function vectorMcpEnv(port: number): Record<string, string> | undefined {
  return port !== DEFAULT_PORT ? { VECTOR_PORT: String(port) } : undefined;
}

/** Removes `[mcp_servers.vector]` and `[mcp_servers.vector.env]` sections from a Codex TOML string. */
function stripCodexVectorSection(toml: string): string {
  const lines = toml.split(/\r?\n/);
  const kept: string[] = [];
  let skipping = false;
  for (const line of lines) {
    const header = line.match(/^\s*\[([^\]]+)\]\s*$/);
    if (header) {
      const section = header[1]!.trim();
      skipping = section === "mcp_servers.vector" || section.startsWith("mcp_servers.vector.");
    }
    if (!skipping) kept.push(line);
  }
  return kept.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd();
}

function buildCodexVectorSection(projectDir: string, port: number): string {
  const argsToml = vectorMcpArgs(projectDir)
    .map((a) => JSON.stringify(a))
    .join(", ");
  const lines = [
    "[mcp_servers.vector]",
    `command = "pnpm"`,
    `args = [${argsToml}]`,
  ];
  const env = vectorMcpEnv(port);
  if (env) {
    lines.push("", "[mcp_servers.vector.env]");
    for (const [k, v] of Object.entries(env)) {
      lines.push(`${k} = ${JSON.stringify(v)}`);
    }
  }
  return lines.join("\n");
}

function hasCodexVectorSection(toml: string): boolean {
  return /^\s*\[mcp_servers\.vector\]\s*$/m.test(toml);
}

async function readJsonConfig(filePath: string, allowJsonc: boolean): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; error: string }> {
  let raw: string;
  try {
    raw = await readFile(filePath, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { ok: true, data: {} };
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
  if (raw.trim() === "") return { ok: true, data: {} };
  try {
    const parsed = allowJsonc ? parseJsonc(raw) : JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return { ok: false, error: "el archivo de configuración no contiene un objeto JSON" };
    }
    return { ok: true, data: parsed as Record<string, unknown> };
  } catch (e) {
    return { ok: false, error: `JSON inválido: ${e instanceof Error ? e.message : String(e)}` };
  }
}

export async function getMcpAgentStatus(
  agentId: SupportedMcpAgentId,
  opts: McpInstallOptions = {},
): Promise<AgentMcpStatus> {
  const home = opts.home ?? homedir();
  const env = opts.env ?? process.env;
  const profile = builtinAgentProfiles(env).find((p) => p.id === agentId);
  const label = profile?.label ?? agentId;
  const installed = profile ? (await resolveExecutable(profile.command, env, home)) !== undefined : false;
  const configPath = await configPathForAgent(agentId, home, env);
  const skillPaths = skillPathsForAgent(agentId, home, env);
  const skillPath = skillPaths[0]!;
  const skillInstalled = await isSkillInstalled(skillPaths);

  if (agentId === "codex") {
    try {
      const raw = await readFile(configPath, "utf8");
      return { agentId, label, installed, mcpConfigured: hasCodexVectorSection(raw), configPath, skillInstalled, skillPath };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") {
        return { agentId, label, installed, mcpConfigured: false, configPath, skillInstalled, skillPath };
      }
      return {
        agentId,
        label,
        installed,
        mcpConfigured: false,
        configPath,
        skillInstalled,
        skillPath,
        detail: e instanceof Error ? e.message : String(e),
      };
    }
  }

  const parsed = await readJsonConfig(configPath, agentId === "opencode");
  if (!parsed.ok) {
    return { agentId, label, installed, mcpConfigured: false, configPath, skillInstalled, skillPath, detail: parsed.error };
  }
  const data = parsed.data;
  let mcpConfigured = false;
  if (agentId === "claude" || agentId === "antigravity" || agentId === "pi") {
    const servers = asRecord(data.mcpServers);
    mcpConfigured = servers.vector !== undefined && servers.vector !== null;
  } else if (agentId === "opencode") {
    const mcp = asRecord(data.mcp);
    const nested = asRecord(mcp.servers);
    mcpConfigured = (mcp.vector !== undefined && mcp.vector !== null) || (nested.vector !== undefined && nested.vector !== null);
  }

  return { agentId, label, installed, mcpConfigured, configPath, skillInstalled, skillPath };
}

export async function listMcpAgentStatuses(opts: McpInstallOptions = {}): Promise<AgentMcpStatus[]> {
  return Promise.all(SUPPORTED_MCP_AGENTS.map((id) => getMcpAgentStatus(id, opts)));
}

export async function installMcpForAgent(
  agentId: SupportedMcpAgentId,
  opts: McpInstallOptions = {},
): Promise<AgentMcpStatus> {
  const home = opts.home ?? homedir();
  const env = opts.env ?? process.env;
  const port = opts.port ?? DEFAULT_PORT;
  const projectDir = opts.projectDir ?? defaultProjectDir();
  const configPath = await configPathForAgent(agentId, home, env);
  const skillPaths = skillPathsForAgent(agentId, home, env);
  const args = vectorMcpArgs(projectDir);
  const mcpEnv = vectorMcpEnv(port);

  if (agentId === "codex") {
    let existing = "";
    try {
      existing = await readFile(configPath, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    const stripped = stripCodexVectorSection(existing);
    const section = buildCodexVectorSection(projectDir, port);
    const next = stripped.length > 0 ? `${stripped}\n\n${section}\n` : `${section}\n`;
    await atomicWriteText(configPath, next, 0o600);
    await installVectorSkillForPaths(skillPaths, projectDir);
    return getMcpAgentStatus(agentId, opts);
  }

  const parsed = await readJsonConfig(configPath, agentId === "opencode");
  if (!parsed.ok) {
    throw new Error(`No se pudo leer ${configPath}: ${parsed.error}`);
  }
  const data = { ...parsed.data };

  if (agentId === "claude") {
    const servers = asRecord(data.mcpServers);
    servers.vector = {
      type: "stdio",
      command: "pnpm",
      args,
      ...(mcpEnv ? { env: mcpEnv } : {}),
    };
    data.mcpServers = servers;
    await atomicWriteText(configPath, `${JSON.stringify(data, null, 2)}\n`, 0o600);
  } else if (agentId === "antigravity" || agentId === "pi") {
    const servers = asRecord(data.mcpServers);
    servers.vector = {
      command: "pnpm",
      args,
      ...(mcpEnv ? { env: mcpEnv } : {}),
      ...(agentId === "pi" ? { exposure: "direct" } : {}),
    };
    data.mcpServers = servers;
    await atomicWriteText(configPath, `${JSON.stringify(data, null, 2)}\n`, 0o644);
  } else if (agentId === "opencode") {
    if (data.$schema === undefined) data.$schema = "https://opencode.ai/config.json";
    const mcp = asRecord(data.mcp);
    mcp.vector = {
      type: "local",
      command: ["pnpm", ...args],
      enabled: true,
      ...(mcpEnv ? { environment: mcpEnv } : {}),
    };
    data.mcp = mcp;
    await atomicWriteText(configPath, `${JSON.stringify(data, null, 2)}\n`, 0o644);
  }

  await installVectorSkillForPaths(skillPaths, projectDir);
  return getMcpAgentStatus(agentId, opts);
}

export async function uninstallMcpForAgent(
  agentId: SupportedMcpAgentId,
  opts: McpInstallOptions = {},
): Promise<AgentMcpStatus> {
  const home = opts.home ?? homedir();
  const env = opts.env ?? process.env;
  const configPath = await configPathForAgent(agentId, home, env);
  const skillPaths = skillPathsForAgent(agentId, home, env);

  if (agentId === "codex") {
    let existing = "";
    try {
      existing = await readFile(configPath, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") {
        await uninstallVectorSkillForPaths(skillPaths);
        return getMcpAgentStatus(agentId, opts);
      }
      throw e;
    }
    const stripped = stripCodexVectorSection(existing);
    await atomicWriteText(configPath, stripped.length > 0 ? `${stripped}\n` : "", 0o600);
    await uninstallVectorSkillForPaths(skillPaths);
    return getMcpAgentStatus(agentId, opts);
  }

  if (!(await fileExists(configPath))) {
    await uninstallVectorSkillForPaths(skillPaths);
    return getMcpAgentStatus(agentId, opts);
  }
  const parsed = await readJsonConfig(configPath, agentId === "opencode");
  if (!parsed.ok) {
    throw new Error(`No se pudo leer ${configPath}: ${parsed.error}`);
  }
  const data = { ...parsed.data };

  if (agentId === "claude" || agentId === "antigravity" || agentId === "pi") {
    const servers = asRecord(data.mcpServers);
    delete servers.vector;
    data.mcpServers = servers;
    await atomicWriteText(configPath, `${JSON.stringify(data, null, 2)}\n`, agentId === "claude" ? 0o600 : 0o644);
  } else if (agentId === "opencode") {
    const mcp = asRecord(data.mcp);
    delete mcp.vector;
    if (typeof mcp.servers === "object" && mcp.servers !== null && !Array.isArray(mcp.servers)) {
      const nested = asRecord(mcp.servers);
      delete nested.vector;
      mcp.servers = nested;
    }
    data.mcp = mcp;
    await atomicWriteText(configPath, `${JSON.stringify(data, null, 2)}\n`, 0o644);
  }

  await uninstallVectorSkillForPaths(skillPaths);
  return getMcpAgentStatus(agentId, opts);
}

/** Resolves and validates a user-provided custom MCP JSON config path (must reside inside `home` and end with `.json`/`.jsonc`). */
export function resolveCustomMcpConfigPath(rawPath: string, home: string = homedir()): string {
  const trimmed = rawPath.trim();
  if (trimmed === "") throw new Error("falta la ruta del archivo de configuración MCP");
  const expanded = trimmed === "~" ? home : trimmed.startsWith("~/") ? join(home, trimmed.slice(2)) : trimmed;
  if (!isAbsolute(expanded)) {
    throw new Error("la ruta debe ser absoluta o empezar con ~/");
  }
  const abs = resolve(expanded);
  const absHome = resolve(home);
  const rel = relative(absHome, abs);
  if (rel.startsWith(`..${sep}`) || rel === ".." || isAbsolute(rel)) {
    throw new Error("por seguridad, la ruta MCP personalizada debe estar dentro de tu carpeta de usuario (~/)");
  }
  if (!/\.jsonc?$/i.test(abs)) {
    throw new Error("el archivo de configuración MCP personalizado debe ser .json o .jsonc");
  }
  return abs;
}

export type CustomMcpConfigStatus = {
  configPath: string;
  mcpConfigured: boolean;
  skillInstalled?: boolean;
  skillPath?: string;
  detail?: string;
};

export async function getCustomMcpConfigStatus(rawPath: string, opts: McpInstallOptions = {}): Promise<CustomMcpConfigStatus> {
  const home = opts.home ?? homedir();
  const configPath = resolveCustomMcpConfigPath(rawPath, home);
  const skillPath = customSkillPath(home);
  const skillInstalled = await isSkillInstalled([skillPath]);
  const parsed = await readJsonConfig(configPath, /\.jsonc$/i.test(configPath));
  if (!parsed.ok) {
    return { configPath, mcpConfigured: false, skillInstalled, skillPath, detail: parsed.error };
  }
  const servers = asRecord(parsed.data.mcpServers);
  return { configPath, mcpConfigured: servers.vector !== undefined && servers.vector !== null, skillInstalled, skillPath };
}

export async function installCustomMcpConfig(rawPath: string, opts: McpInstallOptions = {}): Promise<CustomMcpConfigStatus> {
  const home = opts.home ?? homedir();
  const port = opts.port ?? DEFAULT_PORT;
  const projectDir = opts.projectDir ?? defaultProjectDir();
  const configPath = resolveCustomMcpConfigPath(rawPath, home);
  const parsed = await readJsonConfig(configPath, /\.jsonc$/i.test(configPath));
  if (!parsed.ok) {
    throw new Error(`No se pudo leer ${configPath}: ${parsed.error}`);
  }
  const data = { ...parsed.data };
  const servers = asRecord(data.mcpServers);
  const mcpEnv = vectorMcpEnv(port);
  servers.vector = {
    command: "pnpm",
    args: vectorMcpArgs(projectDir),
    ...(mcpEnv ? { env: mcpEnv } : {}),
  };
  data.mcpServers = servers;
  await atomicWriteText(configPath, `${JSON.stringify(data, null, 2)}\n`, 0o644);
  await installVectorSkillForPaths([customSkillPath(home)], projectDir);
  return getCustomMcpConfigStatus(configPath, opts);
}

export async function uninstallCustomMcpConfig(rawPath: string, opts: McpInstallOptions = {}): Promise<CustomMcpConfigStatus> {
  const home = opts.home ?? homedir();
  const configPath = resolveCustomMcpConfigPath(rawPath, home);
  const skillPath = customSkillPath(home);
  if (!(await fileExists(configPath))) {
    await uninstallVectorSkillForPaths([skillPath]);
    return { configPath, mcpConfigured: false, skillInstalled: await isSkillInstalled([skillPath]), skillPath };
  }
  const parsed = await readJsonConfig(configPath, /\.jsonc$/i.test(configPath));
  if (!parsed.ok) {
    throw new Error(`No se pudo leer ${configPath}: ${parsed.error}`);
  }
  const data = { ...parsed.data };
  const servers = asRecord(data.mcpServers);
  delete servers.vector;
  data.mcpServers = servers;
  await atomicWriteText(configPath, `${JSON.stringify(data, null, 2)}\n`, 0o644);
  await uninstallVectorSkillForPaths([skillPath]);
  return getCustomMcpConfigStatus(configPath, opts);
}
