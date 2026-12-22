export const PREFS_KEY = "vector.prefs.v1";

export type AgentSide = "left" | "right";

export type CustomAgentProfile = {
  id: string;
  name: string;
  command: string;
  /** Optional JSON/JSONC config path (e.g. `~/.my-agent/mcp.json`) for 1-click `mcpServers.vector` installation. */
  mcpConfigPath?: string;
};

export type KnownMcpAgentId = "claude" | "antigravity" | "opencode" | "codex" | "pi";

const KNOWN_MCP_BINARIES: Readonly<Record<string, KnownMcpAgentId>> = {
  claude: "claude",
  agy: "antigravity",
  antigravity: "antigravity",
  opencode: "opencode",
  codex: "codex",
  pi: "pi",
};

/** Infers whether a custom command invokes one of the built-in MCP-aware CLIs (e.g. `agy --model ...` → `"antigravity"`). */
export function inferKnownMcpAgent(command: string): KnownMcpAgentId | null {
  const first = command.trim().split(/\s+/)[0]?.replace(/^["']|["']$/g, "") ?? "";
  if (!first) return null;
  const base = first.slice(first.lastIndexOf("/") + 1).toLowerCase();
  return KNOWN_MCP_BINARIES[base] ?? null;
}

export const DEFAULT_AGENT_FONT_FAMILY =
  'ui-monospace, "SF Mono", Menlo, Monaco, "JetBrains Mono", "Cascadia Mono", Consolas, monospace';

export const AGENT_FONT_PRESETS: readonly { label: string; value: string }[] = [
  { label: "Monospace del sistema", value: DEFAULT_AGENT_FONT_FAMILY },
  { label: "SF Mono", value: '"SF Mono", ui-monospace, Menlo, monospace' },
  { label: "JetBrains Mono", value: '"JetBrains Mono", ui-monospace, Menlo, monospace' },
  { label: "Fira Code", value: '"Fira Code", ui-monospace, Menlo, monospace' },
  { label: "Cascadia Mono", value: '"Cascadia Mono", "Cascadia Code", ui-monospace, Consolas, monospace' },
  { label: "Menlo", value: 'Menlo, Monaco, ui-monospace, monospace' },
  { label: "Consolas", value: 'Consolas, "Liberation Mono", ui-monospace, monospace' },
];

export type AgentPreferences = {
  /** Which side of the workspace the Agent / Terminal sidebar docks to (default `"left"`, VS Code style). */
  side: AgentSide;
  /** CSS font-family stack for the embedded xterm terminal. */
  fontFamily: string;
  /** Terminal font size in px (10..24, default 13). */
  fontSize: number;
  /** Terminal line height multiplier (1.0..2.0, default 1.25). */
  lineHeight: number;
  /** Default agent profile id (`"auto"`, built-in id, or custom profile id). */
  defaultAgentId: string;
  /** Named custom agent profiles (e.g. `{ id, name: "Claude Sonnet", command: "claude --model sonnet" }`). */
  customAgents: readonly CustomAgentProfile[];
  /** Persisted sidebar width in px (260..900, default 420). */
  sidebarWidth: number;
};

export const DEFAULT_AGENT_PREFS: AgentPreferences = {
  side: "left",
  fontFamily: DEFAULT_AGENT_FONT_FAMILY,
  fontSize: 13,
  lineHeight: 1.25,
  defaultAgentId: "auto",
  customAgents: [],
  sidebarWidth: 420,
};

export type PreferencesData = {
  /** Arrow-key nudge distance in mm (default 0.5). */
  nudgeMm: number;
  /** Shift+Arrow nudge distance in mm (default 5). */
  nudgeShiftMm: number;
  /** Grid spacing in mm (default 5). */
  gridMm: number;
  /** Draw a darker major grid line every N cells (default 2 -> every 10 mm at 5 mm grid). */
  gridMajorEvery: number;
  /** Embedded Agent / Terminal sidebar settings. */
  agent: AgentPreferences;
};

export const DEFAULT_PREFS: PreferencesData = {
  nudgeMm: 0.5,
  nudgeShiftMm: 5,
  gridMm: 5,
  gridMajorEvery: 2,
  agent: DEFAULT_AGENT_PREFS,
};

function clampNum(v: unknown, fallback: number, min: number, max: number, integer = false): number {
  if (typeof v !== "number" || !Number.isFinite(v)) return fallback;
  const n = integer ? Math.round(v) : v;
  if (n < min || n > max) return fallback;
  return n;
}

function sanitizeCustomAgents(raw: unknown, legacyCommand: unknown, base: readonly CustomAgentProfile[]): CustomAgentProfile[] {
  if (Array.isArray(raw)) {
    const out: CustomAgentProfile[] = [];
    const seen = new Set<string>();
    for (const item of raw) {
      if (typeof item !== "object" || item === null || Array.isArray(item)) continue;
      const r = item as Record<string, unknown>;
      const id = typeof r.id === "string" && r.id.trim() !== "" ? r.id.trim().slice(0, 64) : "";
      const name = typeof r.name === "string" ? r.name.trim().slice(0, 48) : "";
      const command = typeof r.command === "string" ? r.command.trim().slice(0, 400) : "";
      const mcpConfigPath =
        typeof r.mcpConfigPath === "string" && r.mcpConfigPath.trim() !== ""
          ? r.mcpConfigPath.trim().slice(0, 300)
          : undefined;
      if (!id || !name || !command || seen.has(id)) continue;
      seen.add(id);
      out.push({ id, name, command, ...(mcpConfigPath !== undefined ? { mcpConfigPath } : {}) });
      if (out.length >= 20) break;
    }
    return out;
  }
  // Migrate legacy single `customCommand` into a named profile if present.
  if (typeof legacyCommand === "string" && legacyCommand.trim() !== "") {
    const cmd = legacyCommand.trim().slice(0, 400);
    const firstToken = cmd.split(/\s+/)[0] || "Agente";
    return [{ id: "custom-migrated", name: firstToken.slice(0, 48), command: cmd }];
  }
  return base.map((p) => ({ ...p }));
}

function sameCustomAgents(a: readonly CustomAgentProfile[], b: readonly CustomAgentProfile[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (
      a[i]!.id !== b[i]!.id ||
      a[i]!.name !== b[i]!.name ||
      a[i]!.command !== b[i]!.command ||
      (a[i]!.mcpConfigPath ?? "") !== (b[i]!.mcpConfigPath ?? "")
    ) {
      return false;
    }
  }
  return true;
}

function sanitizeAgent(raw: unknown, base: AgentPreferences): AgentPreferences {
  const obj = typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const side: AgentSide = obj.side === "left" || obj.side === "right" ? obj.side : base.side;
  const fontFamily =
    typeof obj.fontFamily === "string" && obj.fontFamily.trim() !== "" ? obj.fontFamily.trim().slice(0, 240) : base.fontFamily;
  const fontSize = clampNum(obj.fontSize, base.fontSize, 10, 24, true);
  const lineHeight = Math.round(clampNum(obj.lineHeight, base.lineHeight, 1.0, 2.0) * 100) / 100;
  const customAgents = sanitizeCustomAgents(obj.customAgents, obj.customCommand, base.customAgents);
  let defaultAgentId =
    typeof obj.defaultAgentId === "string" && obj.defaultAgentId.trim() !== ""
      ? obj.defaultAgentId.trim().slice(0, 64)
      : base.defaultAgentId;
  if (defaultAgentId === "gemini") {
    defaultAgentId = "antigravity";
  }
  if (defaultAgentId === "custom" && customAgents.length > 0) {
    defaultAgentId = customAgents[0]!.id;
  }
  const sidebarWidth = clampNum(obj.sidebarWidth, base.sidebarWidth, 260, 900, true);
  return { side, fontFamily, fontSize, lineHeight, defaultAgentId, customAgents, sidebarWidth };
}

function sameAgent(a: AgentPreferences, b: AgentPreferences): boolean {
  return (
    a.side === b.side &&
    a.fontFamily === b.fontFamily &&
    a.fontSize === b.fontSize &&
    a.lineHeight === b.lineHeight &&
    a.defaultAgentId === b.defaultAgentId &&
    sameCustomAgents(a.customAgents, b.customAgents) &&
    a.sidebarWidth === b.sidebarWidth
  );
}

function sanitize(raw: Partial<Record<keyof PreferencesData, unknown>>, base: PreferencesData): PreferencesData {
  return {
    nudgeMm: clampNum(raw.nudgeMm, base.nudgeMm, 0.01, 100),
    nudgeShiftMm: clampNum(raw.nudgeShiftMm, base.nudgeShiftMm, 0.01, 500),
    gridMm: clampNum(raw.gridMm, base.gridMm, 0.5, 100),
    gridMajorEvery: clampNum(raw.gridMajorEvery, base.gridMajorEvery, 2, 20, true),
    agent: sanitizeAgent(raw.agent, base.agent),
  };
}

function storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function loadPrefs(store: Storage | null): PreferencesData {
  try {
    const raw = store?.getItem(PREFS_KEY);
    if (!raw) return DEFAULT_PREFS;
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return DEFAULT_PREFS;
    return sanitize(parsed as Partial<Record<keyof PreferencesData, unknown>>, DEFAULT_PREFS);
  } catch {
    return DEFAULT_PREFS;
  }
}

/**
 * User preferences persisted in `localStorage` (`vector.prefs.v1`). Follows the
 * `subscribe`/`getSnapshot` pattern so React and canvas helpers react immediately.
 */
export class Preferences {
  private snap: PreferencesData;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly store: Storage | null = storage()) {
    this.snap = loadPrefs(this.store);
  }

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };

  getSnapshot = (): PreferencesData => this.snap;

  set(patch: Partial<PreferencesData>): void {
    const next = sanitize(patch, this.snap);
    if (
      next.nudgeMm === this.snap.nudgeMm &&
      next.nudgeShiftMm === this.snap.nudgeShiftMm &&
      next.gridMm === this.snap.gridMm &&
      next.gridMajorEvery === this.snap.gridMajorEvery &&
      sameAgent(next.agent, this.snap.agent)
    ) {
      return;
    }
    this.snap = next;
    try {
      this.store?.setItem(PREFS_KEY, JSON.stringify(next));
    } catch {
      // storage full or disabled
    }
    for (const fn of [...this.listeners]) fn();
  }

  setAgent(patch: Partial<AgentPreferences>): void {
    this.set({ agent: { ...this.snap.agent, ...patch } });
  }

  reset(): void {
    this.set(DEFAULT_PREFS);
  }

  resetAgent(): void {
    this.set({ agent: DEFAULT_AGENT_PREFS });
  }
}
