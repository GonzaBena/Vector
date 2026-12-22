import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";

export type AgentProfile = {
  id: string;
  label: string;
  command: string;
  args: readonly string[];
  description: string;
  kind: "agent" | "shell";
};

export type DetectedAgent = {
  id: string;
  label: string;
  command: string;
  args: readonly string[];
  description: string;
  kind: "agent" | "shell";
  installed: boolean;
  resolvedPath?: string;
  mcpSupported?: boolean;
  mcpConfigured?: boolean;
  mcpConfigPath?: string;
  skillInstalled?: boolean;
  skillPath?: string;
};

function defaultShellPath(env: NodeJS.ProcessEnv = process.env): string {
  const s = env.SHELL?.trim();
  if (s && s.length > 0) return s;
  return process.platform === "darwin" ? "/bin/zsh" : "/bin/bash";
}

export function builtinAgentProfiles(env: NodeJS.ProcessEnv = process.env): AgentProfile[] {
  return [
    {
      id: "claude",
      label: "Claude Code",
      command: "claude",
      args: [],
      description: "Anthropic Claude Code CLI",
      kind: "agent",
    },
    {
      id: "antigravity",
      label: "Antigravity CLI",
      command: "agy",
      args: [],
      description: "Google Antigravity CLI",
      kind: "agent",
    },
    {
      id: "opencode",
      label: "OpenCode",
      command: "opencode",
      args: [],
      description: "OpenCode AI CLI",
      kind: "agent",
    },
    {
      id: "codex",
      label: "Codex CLI",
      command: "codex",
      args: [],
      description: "OpenAI Codex CLI",
      kind: "agent",
    },
    {
      id: "pi",
      label: "Pi",
      command: "pi",
      args: [],
      description: "Pi coding agent CLI",
      kind: "agent",
    },
    {
      id: "aider",
      label: "Aider",
      command: "aider",
      args: [],
      description: "Aider AI CLI",
      kind: "agent",
    },
    {
      id: "shell",
      label: "Terminal",
      command: defaultShellPath(env),
      args: [],
      description: "Shell interactiva del sistema",
      kind: "shell",
    },
  ];
}

/** Extra user/Homebrew bin directories to check when GUI/systemd starts Node with a minimal PATH. */
export function extraSearchDirs(home: string = homedir()): string[] {
  return [
    join(home, ".local", "bin"),
    join(home, ".opencode", "bin"),
    join(home, ".npm-global", "bin"),
    join(home, ".cargo", "bin"),
    "/opt/homebrew/bin",
    "/opt/homebrew/sbin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
  ];
}

export function buildSearchPath(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
  const current = (env.PATH ?? "").split(delimiter).filter((p) => p.length > 0);
  const seen = new Set(current);
  for (const dir of extraSearchDirs(home)) {
    if (!seen.has(dir)) {
      seen.add(dir);
      current.push(dir);
    }
  }
  return current.join(delimiter);
}

async function isExecutable(filePath: string): Promise<boolean> {
  try {
    await access(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Resolves an executable name (or absolute path) against PATH + common user bin folders. */
export async function resolveExecutable(
  cmd: string,
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): Promise<string | undefined> {
  const trimmed = cmd.trim();
  if (trimmed === "") return undefined;
  if (isAbsolute(trimmed) || trimmed.includes("/")) {
    return (await isExecutable(trimmed)) ? trimmed : undefined;
  }
  const dirs = buildSearchPath(env, home).split(delimiter);
  for (const dir of dirs) {
    if (!dir) continue;
    const candidate = join(dir, trimmed);
    if (await isExecutable(candidate)) return candidate;
  }
  return undefined;
}

/** Detects which built-in AI CLI agents and shells are installed on this machine. */
export async function detectAgents(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): Promise<DetectedAgent[]> {
  const profiles = builtinAgentProfiles(env);
  return Promise.all(
    profiles.map(async (p) => {
      const resolvedPath = await resolveExecutable(p.command, env, home);
      return {
        ...p,
        installed: resolvedPath !== undefined,
        ...(resolvedPath !== undefined ? { resolvedPath } : {}),
      };
    }),
  );
}

/**
 * Splits a user-entered command line into argv tokens supporting single/double quotes and backslash escapes.
 * Does not invoke a shell, preventing unintended shell expansion when launching custom CLIs.
 */
export function parseCommandLine(input: string): string[] {
  const tokens: string[] = [];
  let cur = "";
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  let hasToken = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (escaped) {
      cur += ch;
      hasToken = true;
      escaped = false;
      continue;
    }
    if (ch === "\\" && !inSingle) {
      escaped = true;
      hasToken = true;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      hasToken = true;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      hasToken = true;
      continue;
    }
    if (!inSingle && !inDouble && /\s/.test(ch)) {
      if (hasToken) {
        tokens.push(cur);
        cur = "";
        hasToken = false;
      }
      continue;
    }
    cur += ch;
    hasToken = true;
  }
  if (hasToken) tokens.push(cur);
  return tokens;
}
