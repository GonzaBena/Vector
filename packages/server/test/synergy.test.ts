import { mkdtemp, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { startServer, SystemFonts, Workspace } from "../src/index";
import type { RunningServer } from "../src/hub";

const servers: RunningServer[] = [];
const dirs: string[] = [];

afterEach(async () => {
  while (servers.length > 0) await servers.pop()!.close();
  while (dirs.length > 0) await rm(dirs.pop()!, { recursive: true, force: true });
});

async function makeTempDir(): Promise<string> {
  const raw = await mkdtemp(join(tmpdir(), "vector-synergy-"));
  const dir = await realpath(raw);
  dirs.push(dir);
  return dir;
}

type WsClient = {
  ws: WebSocket;
  send(msg: unknown): void;
  request<T = unknown>(op: Record<string, unknown>): Promise<T>;
  events: Array<Record<string, unknown>>;
  waitEvent(pred: (e: Record<string, unknown>) => boolean, timeoutMs?: number): Promise<Record<string, unknown>>;
  close(): Promise<void>;
};

async function connectWs(port: number, role: "editor" | "mcp", clientName?: string): Promise<WsClient> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/hub`);
  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });
  let seq = 1;
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  const events: Array<Record<string, unknown>> = [];
  const waiters: Array<{ pred: (e: Record<string, unknown>) => boolean; resolve: (e: Record<string, unknown>) => void }> = [];

  ws.on("message", (raw) => {
    const msg = JSON.parse(String(raw)) as Record<string, unknown>;
    if (msg.type === "response" && typeof msg.id === "number") {
      const p = pending.get(msg.id);
      if (!p) return;
      pending.delete(msg.id);
      if (msg.ok) p.resolve(msg.result);
      else {
        const err = msg.error as { code?: string; detail?: string } | undefined;
        p.reject(new Error(err?.detail ? `${err.code}: ${err.detail}` : (err?.code ?? "ERROR")));
      }
    } else if (msg.type === "event" && msg.event && typeof msg.event === "object") {
      const ev = msg.event as Record<string, unknown>;
      events.push(ev);
      for (let i = waiters.length - 1; i >= 0; i--) {
        if (waiters[i]!.pred(ev)) {
          const [w] = waiters.splice(i, 1);
          w!.resolve(ev);
        }
      }
    }
  });

  ws.send(JSON.stringify({ type: "hello", role, ...(clientName ? { clientName } : {}) }));

  return {
    ws,
    events,
    send: (msg) => ws.send(JSON.stringify(msg)),
    request: <T = unknown>(operation: Record<string, unknown>) =>
      new Promise<T>((resolve, reject) => {
        const id = seq++;
        pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
        ws.send(JSON.stringify({ type: "request", id, operation }));
      }),
    waitEvent: (pred, timeoutMs = 2000) => {
      const existing = events.find(pred);
      if (existing) return Promise.resolve(existing);
      return new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error("timeout waiting for event")), timeoutMs);
        waiters.push({
          pred,
          resolve: (ev) => {
            clearTimeout(t);
            resolve(ev);
          },
        });
      });
    },
    close: () =>
      new Promise<void>((resolve) => {
        if (ws.readyState === WebSocket.CLOSED) return resolve();
        ws.once("close", () => resolve());
        ws.close();
      }),
  };
}

describe("AI ↔ Canvas synergy (hub + workspace + history + preview API)", () => {
  it("syncs active document and selection from editor, computes combined mm bounds, and broadcasts setSelection", async () => {
    const dir = await makeTempDir();
    const docPath = join(dir, "caja.vct");
    const workspace = new Workspace({ systemFonts: new SystemFonts([]) });
    const srv = await startServer({ port: 0, workspace });
    servers.push(srv);

    const editor = await connectWs(srv.port, "editor");
    const mcp = await connectWs(srv.port, "mcp", "claude-code");

    try {
      editor.send({ type: "subscribe", path: docPath });
      await editor.request({ op: "create", path: docPath, name: "Caja Funko", width: 200, height: 150, colorMode: "cmyk" });

      const r1 = (await editor.request<{ ids: string[] }>({
        op: "createNode",
        path: docPath,
        node: { type: "rect", name: "Fondo", width: 40, height: 20, transform: { x: 10, y: 15, rotation: 30, scaleX: 1, scaleY: 1 } },
      })).ids[0]!;
      const r2 = (await editor.request<{ ids: string[] }>({
        op: "createNode",
        path: docPath,
        node: { type: "rect", name: "Badge", width: 30, height: 10, transform: { x: 60, y: 25, rotation: 0, scaleX: 1, scaleY: 1 } },
      })).ids[0]!;

      // Editor announces active document & single rotated selection
      editor.send({ type: "editorState", activePath: docPath, selection: { ids: [r1], scope: null, layers: [] } });
      await new Promise((r) => setTimeout(r, 40));

      const active = await mcp.request<{
        active: boolean;
        editorConnected: boolean;
        path: string;
        name: string;
        selection: { ids: string[]; count: number; bounds: { x: number; y: number; width: number; height: number; rotation: number } };
      }>({ op: "getActiveDocument" });
      expect(active.active).toBe(true);
      expect(active.editorConnected).toBe(true);
      expect(active.path).toBe(docPath);
      expect(active.name).toBe("Caja Funko");
      expect(active.selection.ids).toEqual([r1]);
      expect(active.selection.bounds).toEqual({ x: 10, y: 15, width: 40, height: 20, rotation: 30 });

      // MCP selects both nodes without passing `path` (defaults to active doc)
      const selEventPromise = editor.waitEvent((e) => e.type === "selection");
      const sel = await mcp.request<{
        path: string;
        ids: string[];
        count: number;
        bounds: { x: number; y: number; width: number; height: number; rotation: number };
        items: Array<{ id: string; name?: string }>;
      }>({ op: "setSelection", ids: [r1, r2] });

      expect(sel.path).toBe(docPath);
      expect(sel.ids).toEqual([r1, r2]);
      expect(sel.count).toBe(2);
      expect(sel.bounds.rotation).toBe(0);
      expect(sel.bounds.width).toBeGreaterThan(70);
      expect(sel.items.map((i) => i.name)).toEqual(["Fondo", "Badge"]);

      const ev = await selEventPromise;
      expect(ev).toMatchObject({ type: "selection", path: docPath, ids: [r1, r2], source: "mcp" });

      // Subsequent getSelection reflects the updated selection
      const current = await mcp.request<{ ids: string[]; count: number }>({ op: "getSelection" });
      expect(current.ids).toEqual([r1, r2]);
      expect(current.count).toBe(2);

      // Invalid node id rejects with NODE_NOT_FOUND
      await expect(mcp.request({ op: "setSelection", ids: ["missing-id"] })).rejects.toThrow(/NODE_NOT_FOUND/);
    } finally {
      await editor.close();
      await mcp.close();
    }
  });

  it("tracks visual history metadata, supports historyJump, and undoes an entire AI turn in one op", async () => {
    const dir = await makeTempDir();
    const docPath = join(dir, "historia.vct");
    const workspace = new Workspace({ systemFonts: new SystemFonts([]) });
    const srv = await startServer({ port: 0, workspace });
    servers.push(srv);

    const editor = await connectWs(srv.port, "editor");
    const mcp = await connectWs(srv.port, "mcp", "claude-code");

    try {
      await editor.request({ op: "create", path: docPath, name: "Historia", width: 100, height: 100, colorMode: "rgb" });
      await editor.request({ op: "createNode", path: docPath, node: { type: "rect", name: "Base", width: 50, height: 50 } });

      // MCP executes a 3-step turn
      const idA = (await mcp.request<{ ids: string[] }>({ op: "createNode", path: docPath, node: { type: "rect", name: "AI 1", width: 10, height: 10 } })).ids[0]!;
      await mcp.request({ op: "updateNode", path: docPath, id: idA, patch: { width: 25 } });
      await mcp.request({ op: "createNode", path: docPath, node: { type: "ellipse", name: "AI 2", width: 12, height: 12 } });

      const st = await editor.request<{
        history: { entries: Array<{ label: string; source?: string; clientName?: string }>; cursor: number; lastAiTurnCount: number };
      }>({ op: "state", path: docPath });
      expect(st.history.cursor).toBe(4);
      expect(st.history.lastAiTurnCount).toBe(3);
      expect(st.history.entries[0]?.source).toBe("editor");
      expect(st.history.entries[1]?.source).toBe("mcp");
      expect(st.history.entries[1]?.clientName).toBe("Claude Code");

      // Undo the entire 3-step AI turn in 1 op
      const undone = await editor.request<{ undone: number; cursor: number }>({ op: "undoAiTurn", path: docPath });
      expect(undone.undone).toBe(3);
      expect(undone.cursor).toBe(1);

      // Jump forward to index 3 (2 steps into the AI turn)
      const jumped = await editor.request<{ cursor: number; steps: number }>({ op: "historyJump", path: docPath, index: 3 });
      expect(jumped.cursor).toBe(3);
      expect(jumped.steps).toBe(2);
    } finally {
      await editor.close();
      await mcp.close();
    }
  });

  it("renders a canvas PNG preview file via /api/terminal/context/preview", async () => {
    const dir = await makeTempDir();
    const docPath = join(dir, "preview.vct");
    const workspace = new Workspace({ systemFonts: new SystemFonts([]) });
    const srv = await startServer({ port: 0, workspace });
    servers.push(srv);

    await workspace.handle({ op: "create", path: docPath, name: "Preview", width: 80, height: 60, colorMode: "rgb" });
    const res = await fetch(`${srv.url}/api/terminal/context/preview`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: docPath, dpi: 72 }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { pngPath: string; width: number; height: number; dpi: number };
    expect(body.pngPath).toMatch(/\.png$/);
    expect(body.width).toBeGreaterThan(0);
    expect(body.height).toBeGreaterThan(0);
    const st = await stat(body.pngPath);
    expect(st.size).toBeGreaterThan(100);
    await rm(body.pngPath, { force: true });
  });
});
