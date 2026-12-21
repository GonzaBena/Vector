import { describe, expect, it, vi } from "vitest";
import { createDocument, createRect } from "../src/model/factory";
import { History } from "../src/commands/history";

describe("History metadata, timeline jumps, and AI turn grouping", () => {
  it("records metadata and preserves chronological order across undo/redo/jumpTo", () => {
    const doc = createDocument({ name: "Caja", width: 200, height: 150 });
    const layerId = doc.layers[0]!.id;
    const h = new History(doc);

    const r1 = createRect({ name: "R1" });
    const r2 = createRect({ name: "R2" });
    const r3 = createRect({ name: "R3" });

    h.execute({ type: "createNode", parentId: layerId, node: r1 }, { label: "Crear R1", source: "editor", timestamp: 1000 });
    h.execute({ type: "createNode", parentId: layerId, node: r2 }, { label: "Crear R2", source: "mcp", clientName: "Claude Code", timestamp: 2000 });
    h.execute({ type: "createNode", parentId: layerId, node: r3 }, { label: "Crear R3", source: "mcp", clientName: "Claude Code", timestamp: 5000 });

    const snap = h.snapshot();
    expect(snap.cursor).toBe(3);
    expect(snap.entries.map((e) => e.label)).toEqual(["Crear R1", "Crear R2", "Crear R3"]);
    expect(snap.lastAiTurnCount).toBe(2);

    const listener = vi.fn();
    h.subscribe(listener);

    // Jump straight back to index 1 (before AI turn) in a single notification
    expect(h.jumpTo(1)).toBe(2);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(h.doc.layers[0]!.children.map((n) => n.id)).toEqual([r1.id]);
    expect(h.snapshot().cursor).toBe(1);
    expect(h.snapshot().entries.map((e) => e.label)).toEqual(["Crear R1", "Crear R2", "Crear R3"]);
    expect(h.snapshot().lastAiTurnCount).toBe(0);

    // Jump back to 0 (initial state)
    expect(h.jumpTo(0)).toBe(1);
    expect(h.doc.layers[0]!.children).toEqual([]);
    expect(h.canUndo()).toBe(false);
    expect(h.canRedo()).toBe(true);

    // Jump forward to 3 (all restored)
    expect(h.jumpTo(3)).toBe(3);
    expect(h.doc.layers[0]!.children.map((n) => n.id)).toEqual([r1.id, r2.id, r3.id]);
    expect(h.snapshot().lastAiTurnCount).toBe(2);
  });

  it("separates AI turns across time gaps or different MCP clients", () => {
    const doc = createDocument();
    const layerId = doc.layers[0]!.id;
    const h = new History(doc);

    h.execute({ type: "createNode", parentId: layerId, node: createRect() }, { label: "A", source: "mcp", clientName: "Claude Code", timestamp: 10_000 });
    h.execute({ type: "createNode", parentId: layerId, node: createRect() }, { label: "B", source: "mcp", clientName: "Claude Code", timestamp: 20_000 });
    // Gap > 90s starts a new turn
    h.execute({ type: "createNode", parentId: layerId, node: createRect() }, { label: "C", source: "mcp", clientName: "Claude Code", timestamp: 200_000 });
    expect(h.aiTurnUndoCount()).toBe(1);

    // Different client breaks turn
    h.execute({ type: "createNode", parentId: layerId, node: createRect() }, { label: "D", source: "mcp", clientName: "Gemini CLI", timestamp: 205_000 });
    expect(h.aiTurnUndoCount()).toBe(1);

    // Same client within gap extends turn
    h.execute({ type: "createNode", parentId: layerId, node: createRect() }, { label: "E", source: "mcp", clientName: "Gemini CLI", timestamp: 210_000 });
    expect(h.aiTurnUndoCount()).toBe(2);
  });
});
