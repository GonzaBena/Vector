import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDocument, createRect, createText, type HistorySnapshot } from "@vector/core";

vi.mock("../src/ui/AgentTerminalView", () => ({
  AgentTerminalView: ({
    sessionId,
    onDropSnippet,
  }: {
    sessionId: string;
    onDropSnippet?: (text: string, label?: string) => void;
  }) => (
    <div
      className="agent-terminal-wrap"
      data-agent-dropzone="true"
      data-testid="agent-terminal"
      data-session-id={sessionId}
      onDrop={(e) => {
        const text = e.dataTransfer?.getData("application/x-vector-agent-mention") || e.dataTransfer?.getData("text/plain") || "";
        if (text) onDropSnippet?.(text);
      }}
    />
  ),
}));

import { App } from "../src/App";
import { agentMentionBus } from "../src/edit/agent-context";
import type { DetectedAgent, FileApi, TerminalApi, TerminalSessionInfo } from "../src/net/api";
import { PREFS_KEY } from "../src/view/preferences";
import { fakeStore, idleApi } from "./fake-hub";

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  localStorage.removeItem(PREFS_KEY);
});

function makeTerminalApi() {
  const sent: Array<{ id: string; data: string }> = [];
  const agents: DetectedAgent[] = [
    {
      id: "claude",
      label: "Claude Code",
      command: "claude",
      args: [],
      description: "Anthropic Claude Code CLI",
      kind: "agent",
      installed: true,
      mcpSupported: true,
      mcpConfigured: true,
    },
  ];
  const sessions: TerminalSessionInfo[] = [
    {
      id: "sess-1",
      title: "Claude Code",
      agentId: "claude",
      agentLabel: "Claude Code",
      command: "claude",
      cwd: "/tmp",
      createdAt: Date.now(),
      status: "running",
      cols: 80,
      rows: 24,
    },
  ];
  const api: TerminalApi = {
    listAgents: vi.fn(async () => agents),
    listSessions: vi.fn(async () => sessions),
    createSession: vi.fn(async () => sessions[0]!),
    renameSession: vi.fn(async () => sessions[0]!),
    closeSession: vi.fn(async () => {}),
    sendInput: vi.fn(async (id: string, data: string) => {
      sent.push({ id, data });
    }),
    capturePreview: vi.fn(async () => ({
      pngPath: "/tmp/vector-agent-previews/caja-123.png",
      width: 800,
      height: 600,
      dpi: 144,
    })),
    wsUrl: (id) => `ws://127.0.0.1:7431/ws/terminal?id=${id}`,
  };
  return { api, sent };
}

describe("AI ↔ Canvas Synergy (Quick Context Bar, Mentions, History Panel, Selection Sync)", () => {
  it("sends document path, live selection, PNG preview, @ mentions, and bus mentions to the active terminal", async () => {
    const { hub, store } = fakeStore();
    const doc = createDocument({ name: "Caja Funko", width: 200, height: 150, colorMode: "cmyk" });
    const rect = createRect({ name: "Fondo", width: 80, height: 120, transform: { x: 10, y: 15, rotation: 0, scaleX: 1, scaleY: 1 } });
    const txt = createText({ name: "Título", content: "{{heroe}}", transform: { x: 20, y: 25, rotation: 0, scaleX: 1, scaleY: 1 } });
    doc.layers[0]!.children.push(rect, txt);
    doc.variables.push({ name: "heroe", type: "text", value: "Batman" });
    hub.document = doc;

    const { api: terminal, sent } = makeTerminalApi();
    const fileApi: FileApi = { ...idleApi, terminal };
    render(<App store={store} api={fileApi} />);
    await act(async () => {
      await store.open(hub.path);
    });

    // Open Agent sidebar and enter existing conversation
    fireEvent.click(screen.getByRole("button", { name: "Agente" }));
    const sidebar = screen.getByRole("complementary", { name: "Agente / Terminal" });
    await waitFor(() => expect(within(sidebar).getByRole("list")).toBeTruthy());
    const convList = within(sidebar).getByRole("list");
    fireEvent.click(within(convList).getAllByRole("button")[0]!);

    // Quick context toolbar appears
    const ctxBar = await within(sidebar).findByRole("toolbar", { name: "Contexto rápido del lienzo" });

    // 1. Send active document context
    fireEvent.click(within(ctxBar).getByRole("button", { name: "Doc" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]!.data).toContain("/tmp/caja.vct");
    expect(sent[0]!.data).toContain("200×150 mm");

    // 2. Remote MCP selection event selects `rect` live, enabling Selection button with count badge
    act(() => {
      hub.emit({ type: "selection", path: hub.path, ids: [rect.id], scope: null, layers: [], source: "mcp" });
    });
    const selBtn = within(ctxBar).getByRole("button", { name: /Selección/ });
    expect((selBtn as HTMLButtonElement).disabled).toBe(false);
    expect(selBtn.textContent).toContain("1");
    fireEvent.click(selBtn);
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]!.data).toContain(rect.id);
    expect(sent[1]!.data).toContain("x: 10mm");
    expect(sent[1]!.data).toContain("an: 80mm");

    // 3. Send PNG preview
    fireEvent.click(within(ctxBar).getByRole("button", { name: "Vista PNG" }));
    await waitFor(() => expect(sent).toHaveLength(3));
    expect(sent[2]!.data).toContain("/tmp/vector-agent-previews/caja-123.png");

    // 4. Use @ Mencionar popover to filter & insert a variable
    fireEvent.click(within(ctxBar).getByRole("button", { name: /Mencionar/ }));
    const filter = within(sidebar).getByRole("textbox", { name: "Filtrar capas, objetos o variables" });
    fireEvent.change(filter, { target: { value: "heroe" } });
    fireEvent.click(within(sidebar).getByRole("menuitem", { name: /heroe/ }));
    await waitFor(() => expect(sent).toHaveLength(4));
    expect(sent[3]!.data).toContain("{{heroe}}");
    expect(sent[3]!.data).toContain("Batman");

    // 5. Cross-panel mention bus injects into terminal
    act(() => {
      agentMentionBus.emitMention("capa «Capa 1»", "[Capa «Capa 1» (id: l1)] ");
    });
    await waitFor(() => expect(sent).toHaveLength(5));
    expect(sent[4]!.data).toContain("Capa 1");
  });

  it("renders Visual History panel with grouped AI turns, jumpTo, and 1-click undoAiTurn", async () => {
    const { hub, store } = fakeStore();
    const history: HistorySnapshot = {
      entries: [
        { id: 1, label: "Crear rectángulo", source: "editor", op: "commands", timestamp: 1_700_000_001_000 },
        { id: 2, label: "Crear texto «Título»", source: "mcp", clientName: "Claude Code", op: "createNode", timestamp: 1_700_000_005_000 },
        { id: 3, label: "Editar «Título»", source: "mcp", clientName: "Claude Code", op: "updateNode", timestamp: 1_700_000_007_000 },
        { id: 4, label: "Cambiar variable {{heroe}}", source: "mcp", clientName: "Claude Code", op: "setVariable", timestamp: 1_700_000_009_000 },
      ],
      cursor: 4,
      lastAiTurnCount: 3,
    };

    const origReq = hub.request.bind(hub);
    hub.request = (async <T,>(op: Record<string, unknown>): Promise<T> => {
      if (op.op === "state") {
        const base = await origReq<Record<string, unknown>>(op);
        return { ...base, canUndo: history.cursor > 0, canRedo: history.cursor < history.entries.length, history } as T;
      }
      if (op.op === "undoAiTurn") {
        hub.requests.push(op);
        return { summary: {}, undone: 3, cursor: 1 } as T;
      }
      if (op.op === "historyJump") {
        hub.requests.push(op);
        return { summary: {}, cursor: op.index as number, steps: 1 } as T;
      }
      return origReq<T>(op);
    }) as typeof hub.request;

    render(<App store={store} api={idleApi} />);
    await act(async () => {
      await store.open(hub.path);
    });

    // MenuBar shows 1-click "Deshacer turno (3)" pill
    const topTurnBtn = screen.getByRole("button", { name: "Deshacer turno (3)" });
    expect(topTurnBtn).toBeTruthy();

    // Open Historial flyout from the compact secondary rail
    const secondary = document.querySelector<HTMLElement>('[data-dock-column="secondary"]')!;
    fireEvent.click(within(secondary).getByRole("button", { name: "Historial" }));

    const histSection = screen.getByRole("region", { name: "Historial" });
    expect(within(histSection).getByText("Último turno de IA: 3 cambios")).toBeTruthy();
    expect(within(histSection).getByText("Turno de Claude Code")).toBeTruthy();

    // Expand the AI turn to inspect individual steps and jump to step #2
    fireEvent.click(within(histSection).getByRole("button", { name: "Ver pasos del turno de IA" }));
    expect(within(histSection).getByText("Crear texto «Título»")).toBeTruthy();
    fireEvent.click(within(histSection).getByText("Crear texto «Título»").closest("button")!);
    await waitFor(() =>
      expect(hub.requests.some((r) => r.op === "historyJump" && r.index === 2)).toBe(true),
    );

    // Click 1-click "Deshacer turno (3)" inside HistoryPanel once previous jump settles
    const undoTurnBtn = within(histSection).getByRole("button", { name: "Deshacer turno (3)" }) as HTMLButtonElement;
    await waitFor(() => expect(undoTurnBtn.disabled).toBe(false));
    fireEvent.click(undoTurnBtn);
    await waitFor(() =>
      expect(hub.requests.some((r) => r.op === "undoAiTurn" && r.path === hub.path)).toBe(true),
    );
  });
});
