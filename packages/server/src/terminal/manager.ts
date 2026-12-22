import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import type { Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { isUntitledPath } from "../paths";
import {
  buildSearchPath,
  builtinAgentProfiles,
  detectAgents,
  parseCommandLine,
  resolveExecutable,
  type DetectedAgent,
} from "./agents";
import {
  defaultProjectDir,
  getCustomMcpConfigStatus,
  installCustomMcpConfig,
  installMcpForAgent,
  isSupportedMcpAgent,
  listMcpAgentStatuses,
  resolveVectorSkillSourceDir,
  uninstallCustomMcpConfig,
  uninstallMcpForAgent,
  type AgentMcpStatus,
  type CustomMcpConfigStatus,
} from "./mcp-install";

export type TerminalSessionInfo = {
  id: string;
  title: string;
  agentId: string;
  agentLabel: string;
  command: string;
  cwd: string;
  createdAt: number;
  status: "running" | "exited";
  exitCode?: number;
  cols: number;
  rows: number;
};

export type CreateSessionOptions = {
  agentId?: string;
  /** Optional display label for custom agents (used as badge & base session title). */
  label?: string;
  /** Optional explicit command line (used when launching custom agents or overriding args). */
  command?: string;
  title?: string;
  cwd?: string;
  /** Active document path in the editor (if persisted, its folder is used as default cwd). */
  docPath?: string;
  cols?: number;
  rows?: number;
};

export type SessionListener = {
  onData(chunk: string): void;
  onExit(code: number): void;
  onClosed(): void;
};

type ManagedSession = {
  info: TerminalSessionInfo;
  proc: ChildProcess | null;
  ctrl: Writable | null;
  replay: string;
  listeners: Set<SessionListener>;
};

const MAX_SESSIONS = 24;
const MAX_REPLAY_CHARS = 200_000;
const DEFAULT_COLS = 80;
const DEFAULT_ROWS = 24;
const HELPER_PATH = fileURLToPath(new URL("./pty-helper.py", import.meta.url));

/** Builds compact system-prompt instructions injected when launching CLIs inside Vector's Agent Sidebar. */
function buildSidebarSkillPrompt(skillDir: string): string {
  const skillMd = join(skillDir, "SKILL.md");
  const schemaMd = join(skillDir, "references", "schema.md");
  return [
    "Estás ejecutándote dentro del panel lateral del editor vectorial Vector, conectado al servidor MCP `vector`.",
    `Antes de crear o editar nodos, efectos, trazados, texto, variables, calco o plantillas en Vector, leé obligatoriamente la skill de Vector en ${skillMd} (y ${schemaMd} para esquemas JSON exactos).`,
    "Reglas rápidas: medidas en mm salvo `font.size` en pt; posición siempre en `transform: { x, y }`; colores como objetos `{ space: 'rgb'|'cmyk', ... }` (nunca `#hex`); verificá visualmente con `render_preview`.",
  ].join(" ");
}

/** Appends CLI-native skill/system-prompt flags when launching interactive Claude Code or Pi sessions from Vector. */
export function injectSidebarSkillArgs(argv: readonly string[], skillDir: string | undefined): string[] {
  if (!skillDir || argv.length === 0) return [...argv];
  const bin = basename(argv[0]!).toLowerCase();
  const rest = argv.slice(1);
  if (rest.some((a) => a === "--help" || a === "-h" || a === "--version" || a === "-v")) {
    return [...argv];
  }

  if (bin === "claude") {
    const firstArg = rest[0];
    // Skip non-interactive subcommands (e.g. `claude mcp ...`, `claude auth ...`).
    if (firstArg !== undefined && !firstArg.startsWith("-")) return [...argv];
    const hasPromptFlag = rest.some(
      (a) =>
        a === "--system-prompt" ||
        a === "--append-system-prompt" ||
        a === "--append-system-prompt-file" ||
        a.startsWith("--system-prompt=") ||
        a.startsWith("--append-system-prompt="),
    );
    if (hasPromptFlag) return [...argv];
    return [...argv, "--append-system-prompt", buildSidebarSkillPrompt(skillDir)];
  }

  if (bin === "pi") {
    if (rest.some((a) => a === "--no-skills" || a === "-ns")) return [...argv];
    return [...argv, "--append-system-prompt", join(skillDir, "SKILL.md")];
  }

  return [...argv];
}

function clampDim(n: number | undefined, fallback: number, min: number, max: number): number {
  if (typeof n !== "number" || !Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

async function resolveWorkingDir(cwd?: string, docPath?: string, home: string = homedir()): Promise<string> {
  const expand = (p: string): string => {
    const t = p.trim();
    if (t === "~") return home;
    if (t.startsWith("~/")) return resolve(home, t.slice(2));
    return t;
  };
  const candidates: string[] = [];
  if (typeof cwd === "string" && cwd.trim() !== "") {
    const c = expand(cwd);
    if (isAbsolute(c)) candidates.push(resolve(c));
  }
  if (typeof docPath === "string" && docPath.trim() !== "" && !isUntitledPath(docPath)) {
    const d = expand(docPath);
    if (isAbsolute(d)) candidates.push(dirname(resolve(d)));
  }
  candidates.push(home);
  for (const dir of candidates) {
    try {
      if ((await stat(dir)).isDirectory()) return dir;
    } catch {
      // try next
    }
  }
  return process.cwd();
}

/**
 * Manages live PTY sessions for the local Vector editor's Agent / Terminal sidebar.
 * Sessions survive browser sidebar toggles, conversation switches, and page reloads until explicitly closed.
 */
export class TerminalManager {
  private readonly sessions = new Map<string, ManagedSession>();
  private port: number;
  private readonly env: NodeJS.ProcessEnv;
  private readonly home?: string;
  private readonly projectDir: string;

  constructor(opts: { port?: number; env?: NodeJS.ProcessEnv; home?: string; projectDir?: string } = {}) {
    this.port = opts.port ?? 7431;
    this.env = opts.env ?? process.env;
    if (opts.home !== undefined) this.home = opts.home;
    this.projectDir = opts.projectDir ?? defaultProjectDir();
  }

  setPort(port: number): void {
    this.port = port;
  }

  private mcpOpts() {
    return {
      port: this.port,
      projectDir: this.projectDir,
      env: this.env,
      ...(this.home !== undefined ? { home: this.home } : {}),
    };
  }

  async listMcpStatuses(): Promise<AgentMcpStatus[]> {
    return listMcpAgentStatuses(this.mcpOpts());
  }

  async installMcp(agentId: string): Promise<AgentMcpStatus> {
    if (!isSupportedMcpAgent(agentId)) {
      throw new Error(`instalación automática de MCP no soportada para: ${agentId}`);
    }
    return installMcpForAgent(agentId, this.mcpOpts());
  }

  async uninstallMcp(agentId: string): Promise<AgentMcpStatus> {
    if (!isSupportedMcpAgent(agentId)) {
      throw new Error(`desinstalación automática de MCP no soportada para: ${agentId}`);
    }
    return uninstallMcpForAgent(agentId, this.mcpOpts());
  }

  async customMcpStatus(configPath: string): Promise<CustomMcpConfigStatus> {
    return getCustomMcpConfigStatus(configPath, this.mcpOpts());
  }

  async installCustomMcp(configPath: string): Promise<CustomMcpConfigStatus> {
    return installCustomMcpConfig(configPath, this.mcpOpts());
  }

  async uninstallCustomMcp(configPath: string): Promise<CustomMcpConfigStatus> {
    return uninstallCustomMcpConfig(configPath, this.mcpOpts());
  }

  async listAgents(): Promise<DetectedAgent[]> {
    const [detected, mcpStatuses] = await Promise.all([
      detectAgents(this.env, this.home),
      this.listMcpStatuses(),
    ]);
    const byId = new Map(mcpStatuses.map((s) => [s.agentId as string, s]));
    return detected.map((a) => {
      const m = byId.get(a.id);
      if (!m) return a;
      return {
        ...a,
        mcpSupported: true,
        mcpConfigured: m.mcpConfigured,
        mcpConfigPath: m.configPath,
        ...(m.skillInstalled !== undefined ? { skillInstalled: m.skillInstalled } : {}),
        ...(m.skillPath !== undefined ? { skillPath: m.skillPath } : {}),
      };
    });
  }

  listSessions(): TerminalSessionInfo[] {
    return [...this.sessions.values()]
      .map((s) => ({ ...s.info }))
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  getSession(id: string): TerminalSessionInfo | undefined {
    const s = this.sessions.get(id);
    return s ? { ...s.info } : undefined;
  }

  private nextTitle(baseLabel: string): string {
    const existing = new Set([...this.sessions.values()].map((s) => s.info.title));
    if (!existing.has(baseLabel)) return baseLabel;
    for (let i = 2; i < 1000; i++) {
      const candidate = `${baseLabel} ${i}`;
      if (!existing.has(candidate)) return candidate;
    }
    return `${baseLabel} ${Date.now()}`;
  }

  async createSession(opts: CreateSessionOptions = {}): Promise<TerminalSessionInfo> {
    if (this.sessions.size >= MAX_SESSIONS) {
      throw new Error(`límite de ${MAX_SESSIONS} conversaciones alcanzado; cerrá alguna antes de abrir otra`);
    }

    const python = await resolveExecutable("python3", this.env);
    if (python === undefined) {
      throw new Error("no se encontró python3 para iniciar el PTY local");
    }

    const profiles = builtinAgentProfiles(this.env);
    let agentId = opts.agentId?.trim() || "auto";
    let agentLabel = "Terminal";
    let argv: string[];
    let displayCommand: string;

    if (opts.command && opts.command.trim() !== "") {
      const tokens = parseCommandLine(opts.command.trim());
      if (tokens.length === 0) throw new Error("comando vacío");
      const resolved = await resolveExecutable(tokens[0]!, this.env);
      argv = [resolved ?? tokens[0]!, ...tokens.slice(1)];
      displayCommand = opts.command.trim();
      const matched = profiles.find((p) => p.id === agentId);
      const customLabel = opts.label?.trim().slice(0, 48);
      agentLabel = customLabel && customLabel.length > 0 ? customLabel : (matched?.label ?? tokens[0]!);
      if (agentId === "auto") agentId = matched?.id ?? "custom";
    } else {
      if (agentId === "auto") {
        const detected = await detectAgents(this.env);
        const preferred = detected.find((a) => a.kind === "agent" && a.installed) ?? detected.find((a) => a.id === "shell");
        agentId = preferred?.id ?? "shell";
      }
      const profile = profiles.find((p) => p.id === agentId);
      if (profile === undefined) {
        throw new Error(`agente desconocido: ${agentId}`);
      }
      const resolved = await resolveExecutable(profile.command, this.env);
      argv = [resolved ?? profile.command, ...profile.args];
      displayCommand = [profile.command, ...profile.args].join(" ");
      agentLabel = profile.label;
    }

    const cols = clampDim(opts.cols, DEFAULT_COLS, 20, 400);
    const rows = clampDim(opts.rows, DEFAULT_ROWS, 5, 200);
    const cwd = await resolveWorkingDir(opts.cwd, opts.docPath, this.home ?? homedir());
    const skillDir = await resolveVectorSkillSourceDir(this.projectDir);
    const launchArgv = injectSidebarSkillArgs(argv, skillDir);
    const title = opts.title && opts.title.trim() !== "" ? opts.title.trim().slice(0, 64) : this.nextTitle(agentLabel);
    const id = randomUUID();

    const childEnv: NodeJS.ProcessEnv = {
      ...this.env,
      PATH: buildSearchPath(this.env, this.home ?? homedir()),
      PWD: cwd,
      TERM: "xterm-256color",
      COLORTERM: "truecolor",
      VECTOR_PORT: String(this.port),
      ...(skillDir ? { VECTOR_SKILL_PATH: join(skillDir, "SKILL.md") } : {}),
      ...(opts.docPath && !isUntitledPath(opts.docPath) ? { VECTOR_ACTIVE_DOC: opts.docPath } : {}),
    };
    delete childEnv.OLDPWD;

    const proc = spawn(python, [HELPER_PATH, JSON.stringify(launchArgv), String(cols), String(rows)], {
      cwd,
      env: childEnv,
      stdio: ["pipe", "pipe", "pipe", "pipe"],
    });
    const ctrl = (proc.stdio[3] as Writable | null) ?? null;
    proc.stdin?.on("error", () => {});
    proc.stdout?.on("error", () => {});
    proc.stderr?.on("error", () => {});
    ctrl?.on("error", () => {});

    const session: ManagedSession = {
      info: {
        id,
        title,
        agentId,
        agentLabel,
        command: displayCommand,
        cwd,
        createdAt: Date.now(),
        status: "running",
        cols,
        rows,
      },
      proc,
      ctrl,
      replay: "",
      listeners: new Set(),
    };
    this.sessions.set(id, session);

    const pushChunk = (raw: Buffer | string) => {
      const text = typeof raw === "string" ? raw : raw.toString("utf8");
      if (text.length === 0) return;
      session.replay += text;
      if (session.replay.length > MAX_REPLAY_CHARS) {
        session.replay = session.replay.slice(session.replay.length - MAX_REPLAY_CHARS);
      }
      for (const l of [...session.listeners]) l.onData(text);
    };

    proc.stdout?.on("data", pushChunk);
    proc.stderr?.on("data", pushChunk);
    proc.on("error", (err) => {
      pushChunk(`\r\n[Vector Terminal] Error al iniciar proceso: ${err.message}\r\n`);
    });
    proc.on("exit", (code) => {
      const exitCode = code ?? 0;
      session.info.status = "exited";
      session.info.exitCode = exitCode;
      session.proc = null;
      session.ctrl = null;
      for (const l of [...session.listeners]) l.onExit(exitCode);
    });

    return { ...session.info };
  }

  renameSession(id: string, title: string): TerminalSessionInfo | undefined {
    const s = this.sessions.get(id);
    if (!s) return undefined;
    const clean = title.trim().slice(0, 64);
    if (clean === "") return { ...s.info };
    s.info.title = clean;
    return { ...s.info };
  }

  attach(
    id: string,
    listener: SessionListener,
  ): { info: TerminalSessionInfo; replay: string; detach: () => void } | null {
    const s = this.sessions.get(id);
    if (!s) return null;
    s.listeners.add(listener);
    return {
      info: { ...s.info },
      replay: s.replay,
      detach: () => {
        s.listeners.delete(listener);
      },
    };
  }

  write(id: string, data: string): boolean {
    const s = this.sessions.get(id);
    if (!s || !s.proc || !s.proc.stdin || s.proc.stdin.destroyed) return false;
    try {
      s.proc.stdin.write(data);
      return true;
    } catch {
      return false;
    }
  }

  resize(id: string, cols: number, rows: number): boolean {
    const s = this.sessions.get(id);
    if (!s) return false;
    const nextCols = clampDim(cols, s.info.cols, 20, 400);
    const nextRows = clampDim(rows, s.info.rows, 5, 200);
    s.info.cols = nextCols;
    s.info.rows = nextRows;
    if (!s.ctrl || s.ctrl.destroyed) return true;
    try {
      s.ctrl.write(`${JSON.stringify({ type: "resize", cols: nextCols, rows: nextRows })}\n`);
      return true;
    } catch {
      return false;
    }
  }

  closeSession(id: string): boolean {
    const s = this.sessions.get(id);
    if (!s) return false;
    this.sessions.delete(id);
    this.terminateSessionProcess(s);
    for (const l of [...s.listeners]) l.onClosed();
    s.listeners.clear();
    return true;
  }

  private terminateSessionProcess(s: ManagedSession): void {
    const proc = s.proc;
    const ctrl = s.ctrl;
    s.proc = null;
    s.ctrl = null;
    if (ctrl && !ctrl.destroyed) {
      try {
        ctrl.write(`${JSON.stringify({ type: "kill" })}\n`);
        ctrl.end();
      } catch {
        // ignore
      }
    }
    if (proc && proc.exitCode === null && !proc.killed) {
      try {
        proc.kill("SIGTERM");
      } catch {
        // ignore
      }
    }
  }

  async disposeAll(): Promise<void> {
    const procs: ChildProcess[] = [];
    for (const s of this.sessions.values()) {
      if (s.proc) procs.push(s.proc);
      this.terminateSessionProcess(s);
      for (const l of [...s.listeners]) l.onClosed();
      s.listeners.clear();
    }
    this.sessions.clear();
    if (procs.length === 0) return;
    await Promise.race([
      Promise.all(
        procs.map(
          (p) =>
            new Promise<void>((r) => {
              if (p.exitCode !== null) r();
              else p.once("exit", () => r());
            }),
        ),
      ),
      new Promise<void>((r) => setTimeout(r, 800)),
    ]);
    for (const p of procs) {
      if (p.exitCode === null) {
        try {
          p.kill("SIGKILL");
        } catch {
          // ignore
        }
      }
    }
  }
}
