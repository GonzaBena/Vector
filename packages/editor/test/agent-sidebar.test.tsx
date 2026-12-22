import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDocument } from "@vector/core";

// Mock xterm.js in jsdom (no real canvas/WebSocket PTY needed for UI unit tests).
vi.mock("../src/ui/AgentTerminalView", () => ({
  AgentTerminalView: ({ sessionId, fullscreen, prefs }: { sessionId: string; fullscreen: boolean; prefs: { fontSize: number; fontFamily: string } }) => (
    <div
      className="agent-terminal"
      data-testid="agent-terminal"
      data-session-id={sessionId}
      data-fullscreen={String(fullscreen)}
      data-font-size={String(prefs.fontSize)}
      data-font-family={prefs.fontFamily}
    >
      <textarea aria-label="Entrada de terminal" />
    </div>
  ),
}));

import { App } from "../src/App";
import type { AgentMcpStatus, DetectedAgent, FileApi, TerminalApi, TerminalSessionInfo } from "../src/net/api";
import { PREFS_KEY } from "../src/view/preferences";
import { FakeDocStore } from "./fake-doc-store";
import { idleApi } from "./fake-hub";

afterEach(() => {
  cleanup();
  localStorage.removeItem(PREFS_KEY);
});

function fakeTerminalApi(initialSessions: TerminalSessionInfo[] = []): TerminalApi {
  let seq = 1;
  const sessions = [...initialSessions];
  const mcpState: AgentMcpStatus[] = [
    { agentId: "claude", label: "Claude Code", installed: true, mcpConfigured: false, configPath: "/Users/test/.claude.json", skillInstalled: false, skillPath: "/Users/test/.claude/skills/vector" },
    { agentId: "antigravity", label: "Antigravity CLI", installed: true, mcpConfigured: true, configPath: "/Users/test/.gemini/config/mcp_config.json", skillInstalled: true, skillPath: "/Users/test/.gemini/config/skills/vector" },
  ];
  const agents: DetectedAgent[] = [
    { id: "claude", label: "Claude Code", command: "claude", args: [], description: "Anthropic Claude Code CLI", kind: "agent", installed: true, resolvedPath: "/usr/local/bin/claude", mcpSupported: true, mcpConfigured: false, mcpConfigPath: "/Users/test/.claude.json", skillInstalled: false, skillPath: "/Users/test/.claude/skills/vector" },
    { id: "antigravity", label: "Antigravity CLI", command: "agy", args: [], description: "Google Antigravity CLI", kind: "agent", installed: true, resolvedPath: "/usr/bin/agy", mcpSupported: true, mcpConfigured: true, mcpConfigPath: "/Users/test/.gemini/config/mcp_config.json", skillInstalled: true, skillPath: "/Users/test/.gemini/config/skills/vector" },
    { id: "shell", label: "Terminal", command: "/bin/zsh", args: [], description: "Shell interactiva del sistema", kind: "shell", installed: true, resolvedPath: "/bin/zsh" },
  ];
  return {
    listAgents: vi.fn(async () => agents.map((a) => ({ ...a }))),
    listMcpStatus: vi.fn(async () => mcpState.map((s) => ({ ...s }))),
    installMcp: vi.fn(async (agentId: string) => {
      const s = mcpState.find((x) => x.agentId === agentId)!;
      s.mcpConfigured = true;
      s.skillInstalled = true;
      const a = agents.find((x) => x.id === agentId);
      if (a) {
        a.mcpConfigured = true;
        a.skillInstalled = true;
      }
      return { ...s };
    }),
    uninstallMcp: vi.fn(async (agentId: string) => {
      const s = mcpState.find((x) => x.agentId === agentId)!;
      s.mcpConfigured = false;
      s.skillInstalled = false;
      const a = agents.find((x) => x.id === agentId);
      if (a) {
        a.mcpConfigured = false;
        a.skillInstalled = false;
      }
      return { ...s };
    }),
    customMcpStatus: vi.fn(async (configPath: string) => ({ configPath, mcpConfigured: false })),
    installCustomMcp: vi.fn(async (configPath: string) => ({ configPath, mcpConfigured: true })),
    uninstallCustomMcp: vi.fn(async (configPath: string) => ({ configPath, mcpConfigured: false })),
    listSessions: vi.fn(async () => [...sessions]),
    createSession: vi.fn(async (input = {}) => {
      const id = `sess-${seq++}`;
      const found = agents.find((a) => a.id === input.agentId);
      const label = input.label ?? found?.label ?? "Agente";
      const created: TerminalSessionInfo = {
        id,
        title: `${label} ${seq - 1}`,
        agentId: input.agentId ?? found?.id ?? "claude",
        agentLabel: label,
        command: input.command ?? found?.command ?? "claude",
        cwd: "/Users/test",
        createdAt: Date.now(),
        status: "running",
        cols: 80,
        rows: 24,
      };
      sessions.unshift(created);
      return created;
    }),
    renameSession: vi.fn(async (id, title) => {
      const s = sessions.find((x) => x.id === id)!;
      s.title = title;
      return { ...s };
    }),
    closeSession: vi.fn(async (id) => {
      const idx = sessions.findIndex((x) => x.id === id);
      if (idx >= 0) sessions.splice(idx, 1);
    }),
    wsUrl: (id) => `ws://127.0.0.1:7431/ws/terminal?id=${id}`,
  };
}

function renderEditor(terminal: TerminalApi = fakeTerminalApi()) {
  const doc = createDocument({ name: "Caja", width: 200, height: 150, colorMode: "rgb" });
  const store = new FakeDocStore(doc);
  const api: FileApi = { ...idleApi, terminal };
  render(<App store={store as never} api={api} />);
  return { store, terminal };
}

describe("Agent / Terminal Sidebar", () => {
  it("opens on the left by default, creates conversations, lists/switches, toggles fullscreen, and closes", async () => {
    const { terminal } = renderEditor();

    // Closed by default
    expect(screen.queryByRole("complementary", { name: "Agente / Terminal" })).toBeNull();

    // Open via MenuBar pill button
    fireEvent.click(screen.getByRole("button", { name: "Agente" }));
    const sidebar = screen.getByRole("complementary", { name: "Agente / Terminal" });
    expect(sidebar.className).toContain("side-left");

    // Quick-launch Claude Code card appears once agents load
    await waitFor(() => expect(within(sidebar).getByText("Claude Code")).toBeTruthy());
    fireEvent.click(within(sidebar).getByText("Claude Code").closest("button")!);

    // Inside active conversation: terminal mounted and fullscreen button appears
    await waitFor(() => expect(within(sidebar).getByTestId("agent-terminal")).toBeTruthy());
    expect(within(sidebar).getByTestId("agent-terminal").getAttribute("data-session-id")).toBe("sess-1");

    // Toggle fullscreen ON and OFF
    const fsBtn = within(sidebar).getByRole("button", { name: "Pantalla completa" });
    fireEvent.click(fsBtn);
    expect(sidebar.className).toContain("is-fullscreen");
    expect(within(sidebar).getByTestId("agent-terminal").getAttribute("data-fullscreen")).toBe("true");

    fireEvent.click(within(sidebar).getByRole("button", { name: "Salir de pantalla completa" }));
    expect(sidebar.className).not.toContain("is-fullscreen");

    // Add a second conversation via + menu
    fireEvent.click(within(sidebar).getByRole("button", { name: "Nueva conversación" }));
    const picker = within(sidebar).getByRole("menu", { name: "Elegir agente" });
    fireEvent.click(within(picker).getByRole("menuitem", { name: /Antigravity CLI/ }));
    await waitFor(() => expect(within(sidebar).getByTestId("agent-terminal").getAttribute("data-session-id")).toBe("sess-2"));

    // Go back to conversation list: both conversations are listed
    fireEvent.click(within(sidebar).getByRole("button", { name: "Ver listado de conversaciones" }));
    expect(within(sidebar).getByText("Claude Code 1")).toBeTruthy();
    expect(within(sidebar).getByText("Antigravity CLI 2")).toBeTruthy();

    // Close one conversation from the list
    fireEvent.click(within(sidebar).getByRole("button", { name: "Cerrar Antigravity CLI 2" }));
    await waitFor(() => expect(terminal.closeSession).toHaveBeenCalledWith("sess-2"));
    expect(within(sidebar).queryByText("Antigravity CLI 2")).toBeNull();
    expect(within(sidebar).getByText("Claude Code 1")).toBeTruthy();
  });

  it("opens Agent preferences from the sidebar, moves sidebar to right, and updates fontSize live", async () => {
    renderEditor();

    // Open via Ctrl+J
    fireEvent.keyDown(window, { key: "j", code: "KeyJ", ctrlKey: true });
    const sidebar = screen.getByRole("complementary", { name: "Agente / Terminal" });
    expect(sidebar.className).toContain("side-left");

    // Start a conversation so we verify live fontSize propagation and no unmount on side switch
    await waitFor(() => expect(within(sidebar).getByText("Claude Code")).toBeTruthy());
    fireEvent.click(within(sidebar).getByText("Claude Code").closest("button")!);
    await waitFor(() => expect(within(sidebar).getByTestId("agent-terminal")).toBeTruthy());

    // Click gear icon → opens Preferencias on Agente / Terminal tab
    fireEvent.click(within(sidebar).getByRole("button", { name: "Configuración del agente" }));
    const dialog = screen.getByRole("dialog", { name: "Preferencias" });
    expect(within(dialog).getByRole("tab", { name: "Agente / Terminal" }).getAttribute("aria-selected")).toBe("true");

    // Move sidebar to right
    fireEvent.click(within(dialog).getByRole("button", { name: "Derecha" }));
    expect(sidebar.className).toContain("side-right");

    // Change font size to 16 px
    const fontSizeInput = within(dialog).getByLabelText("Tamaño de fuente") as HTMLInputElement;
    fireEvent.change(fontSizeInput, { target: { value: "16" } });
    fireEvent.blur(fontSizeInput);

    // Terminal stays mounted on the same conversation and updates fontSize live
    const term = within(sidebar).getByTestId("agent-terminal");
    expect(term.getAttribute("data-session-id")).toBe("sess-1");
    expect(term.getAttribute("data-font-size")).toBe("16");

    // Persisted in localStorage
    const stored = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}");
    expect(stored.agent.side).toBe("right");
    expect(stored.agent.fontSize).toBe(16);
  });

  it("does not intercept editor shortcuts while typing inside the terminal, except Ctrl+J", async () => {
    const { store } = renderEditor();
    const undoSpy = vi.spyOn(store, "undo");

    fireEvent.keyDown(window, { key: "j", code: "KeyJ", ctrlKey: true });
    const sidebar = screen.getByRole("complementary", { name: "Agente / Terminal" });
    await waitFor(() => expect(within(sidebar).getByText("Claude Code")).toBeTruthy());
    fireEvent.click(within(sidebar).getByText("Claude Code").closest("button")!);
    await waitFor(() => expect(within(sidebar).getByLabelText("Entrada de terminal")).toBeTruthy());

    const input = within(sidebar).getByLabelText("Entrada de terminal");
    input.focus();

    // Editor shortcuts like Ctrl+Z or M should NOT trigger while focused in terminal
    fireEvent.keyDown(input, { key: "z", code: "KeyZ", ctrlKey: true });
    fireEvent.keyDown(input, { key: "m", code: "KeyM" });
    expect(undoSpy).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /Rectángulo/ }).getAttribute("aria-pressed")).toBe("false");

    // Ctrl+J still toggles the sidebar closed cleanly
    fireEvent.keyDown(input, { key: "j", code: "KeyJ", ctrlKey: true });
    expect(screen.queryByRole("complementary", { name: "Agente / Terminal" })).toBeNull();
  });

  it("expands and collapses the agent panel with Cmd+J (metaKey) and ignores key repeat", () => {
    renderEditor();
    expect(screen.queryByRole("complementary", { name: "Agente / Terminal" })).toBeNull();

    // Expand with Cmd+J
    fireEvent.keyDown(window, { key: "j", code: "KeyJ", metaKey: true });
    expect(screen.getByRole("complementary", { name: "Agente / Terminal" })).toBeTruthy();

    // Holding Cmd+J (repeat: true) does not flicker it closed
    fireEvent.keyDown(window, { key: "j", code: "KeyJ", metaKey: true, repeat: true });
    expect(screen.getByRole("complementary", { name: "Agente / Terminal" })).toBeTruthy();

    // Collapse with Cmd+J
    fireEvent.keyDown(window, { key: "j", code: "KeyJ", metaKey: true });
    expect(screen.queryByRole("complementary", { name: "Agente / Terminal" })).toBeNull();
  });

  it("lets users create named custom agents and install Vector MCP in 1 click", async () => {
    const { terminal } = renderEditor();

    fireEvent.click(screen.getByRole("button", { name: "Agente" }));
    const sidebar = screen.getByRole("complementary", { name: "Agente / Terminal" });
    await waitFor(() => expect(within(sidebar).getByText("Claude Code")).toBeTruthy());

    // Open Preferencias › Agente / Terminal from sidebar gear
    fireEvent.click(within(sidebar).getByRole("button", { name: "Configuración del agente" }));
    const dialog = screen.getByRole("dialog", { name: "Preferencias" });

    // Add a custom named agent
    fireEvent.change(within(dialog).getByLabelText("Nombre del agente personalizado"), { target: { value: "Claude Sonnet" } });
    fireEvent.change(within(dialog).getByLabelText("Comando del agente personalizado"), { target: { value: "claude --model sonnet" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Agregar" }));

    expect(within(dialog).getByLabelText("Nombre de Claude Sonnet")).toBeTruthy();

    // Install MCP + skill into Claude Code from Preferences (first "Instalar MCP" button in dialog)
    await waitFor(() => expect(within(dialog).getAllByRole("button", { name: "Instalar MCP" }).length).toBeGreaterThan(0));
    fireEvent.click(within(dialog).getAllByRole("button", { name: "Instalar MCP" })[0]!);
    await waitFor(() => expect(terminal.installMcp).toHaveBeenCalledWith("claude"));
    await waitFor(() => expect(within(dialog).getByRole("status").textContent).toContain("MCP y skill de Vector instalados"));
    expect(within(dialog).getAllByText("Skill").length).toBe(2);

    // Close dialog and launch the custom named agent from the sidebar quick card
    fireEvent.click(within(dialog).getByRole("button", { name: "Cerrar" }));
    const customCard = within(sidebar).getByText("Claude Sonnet").closest("button")!;
    fireEvent.click(customCard);

    await waitFor(() =>
      expect(terminal.createSession).toHaveBeenCalledWith(
        expect.objectContaining({
          label: "Claude Sonnet",
          command: "claude --model sonnet",
        }),
      ),
    );
    expect(within(sidebar).getByText("Claude Sonnet 1")).toBeTruthy();
  });
});
