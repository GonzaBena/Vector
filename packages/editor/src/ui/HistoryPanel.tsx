import { useMemo, useState } from "react";
import { AI_TURN_GAP_MS, type HistoryEntryMeta } from "@vector/core";
import { useDocSnapshot, useDocStore } from "../doc/store-context";

type TimelineBlock =
  | { kind: "entry"; entry: HistoryEntryMeta; cursor: number }
  | {
      kind: "ai-turn";
      key: string;
      clientName: string;
      entries: Array<{ entry: HistoryEntryMeta; cursor: number }>;
      beforeCursor: number;
      endCursor: number;
      timestamp: number;
    };

function formatTime(ms: number): string {
  return new Date(ms).toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

const SPARK_ICON = (
  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
    <path d="M12 3l2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5z" />
  </svg>
);

/** Groups consecutive MCP edits from the same client within `AI_TURN_GAP_MS` into AI turns. */
export function groupHistoryTimeline(entries: readonly HistoryEntryMeta[]): TimelineBlock[] {
  const blocks: TimelineBlock[] = [];
  let i = 0;
  while (i < entries.length) {
    const cur = entries[i]!;
    if (cur.source === "mcp") {
      const group: Array<{ entry: HistoryEntryMeta; cursor: number }> = [{ entry: cur, cursor: i + 1 }];
      let j = i + 1;
      while (j < entries.length) {
        const next = entries[j]!;
        const prev = group.at(-1)!.entry;
        if (next.source !== "mcp") break;
        if (prev.clientName !== undefined && next.clientName !== undefined && prev.clientName !== next.clientName) break;
        if (Math.abs(next.timestamp - prev.timestamp) > AI_TURN_GAP_MS) break;
        group.push({ entry: next, cursor: j + 1 });
        j++;
      }
      if (group.length >= 2) {
        blocks.push({
          kind: "ai-turn",
          key: `turn-${cur.id}`,
          clientName: cur.clientName ?? "IA (MCP)",
          entries: group,
          beforeCursor: i,
          endCursor: j,
          timestamp: group.at(-1)!.entry.timestamp,
        });
        i = j;
        continue;
      }
    }
    blocks.push({ kind: "entry", entry: cur, cursor: i + 1 });
    i++;
  }
  return blocks;
}

/**
 * Visual History panel: shows the full undo/redo timeline of the active document,
 * groups consecutive AI (MCP) turns with a 1-click "Deshacer turno de IA" action,
 * and lets the user jump N steps backward or forward in a single click.
 */
export function HistoryPanel() {
  const store = useDocStore();
  const { document: doc, canUndo, canRedo, history } = useDocSnapshot();
  const [expandedTurns, setExpandedTurns] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState(false);

  const blocks = useMemo(() => groupHistoryTimeline(history.entries), [history.entries]);

  if (doc === null) return <div className="props" />;

  const runJump = async (target: number) => {
    if (busy || target === history.cursor) return;
    setBusy(true);
    try {
      await store.jumpHistory(target);
    } catch (e) {
      store.reportError(e);
    } finally {
      setBusy(false);
    }
  };

  const runUndoAiTurn = async () => {
    if (busy || history.lastAiTurnCount === 0) return;
    setBusy(true);
    try {
      await store.undoAiTurn();
    } catch (e) {
      store.reportError(e);
    } finally {
      setBusy(false);
    }
  };

  const toggleTurn = (key: string) => {
    setExpandedTurns((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  return (
    <div className="props history-panel">
      <div className="history-toolbar" role="toolbar" aria-label="Acciones de historial">
        <button
          type="button"
          className="btn"
          disabled={busy || !canUndo}
          onClick={() => void store.undo().catch((e) => store.reportError(e))}
          title="Deshacer un paso"
        >
          Deshacer
        </button>
        <button
          type="button"
          className="btn"
          disabled={busy || !canRedo}
          onClick={() => void store.redo().catch((e) => store.reportError(e))}
          title="Rehacer un paso"
        >
          Rehacer
        </button>
      </div>

      {history.lastAiTurnCount > 0 && (
        <div className="history-ai-banner">
          <div className="history-ai-banner-text">
            {SPARK_ICON}
            <span>
              Último turno de IA: {history.lastAiTurnCount} {history.lastAiTurnCount === 1 ? "cambio" : "cambios"}
            </span>
          </div>
          <button
            type="button"
            className="btn pri"
            disabled={busy}
            onClick={() => void runUndoAiTurn()}
          >
            {history.lastAiTurnCount === 1 ? "Deshacer cambio de IA" : `Deshacer turno (${history.lastAiTurnCount})`}
          </button>
        </div>
      )}

      {history.entries.length === 0 ? (
        <div className="hint">Todavía no hay cambios en esta sesión.</div>
      ) : (
        <ol className="history-list" aria-label="Línea de tiempo del historial">
          <li>
            <button
              type="button"
              className={`history-row is-initial${history.cursor === 0 ? " is-current" : ""}`}
              aria-current={history.cursor === 0 ? "step" : undefined}
              disabled={busy}
              onClick={() => void runJump(0)}
            >
              <span className="history-dot" aria-hidden="true" />
              <span className="history-label">Estado inicial</span>
              <span className="history-step">#0</span>
            </button>
          </li>

          {blocks.map((block) => {
            if (block.kind === "entry") {
              const { entry, cursor } = block;
              const isCurrent = history.cursor === cursor;
              const isFuture = cursor > history.cursor;
              const isAi = entry.source === "mcp";
              return (
                <li key={entry.id}>
                  <button
                    type="button"
                    className={[
                      "history-row",
                      isAi && "is-ai",
                      isCurrent && "is-current",
                      isFuture && "is-future",
                    ]
                      .filter(Boolean)
                      .join(" ")}
                    aria-current={isCurrent ? "step" : undefined}
                    disabled={busy}
                    title={`${entry.label}${isAi ? ` · ${entry.clientName ?? "IA (MCP)"}` : ""} · ${formatTime(entry.timestamp)}`}
                    onClick={() => void runJump(cursor)}
                  >
                    <span className="history-icon" aria-hidden="true">
                      {isAi ? SPARK_ICON : <span className="history-dot" />}
                    </span>
                    <span className="history-label">{entry.label}</span>
                    <span className="history-step">{formatTime(entry.timestamp)}</span>
                  </button>
                </li>
              );
            }

            const expanded = expandedTurns.has(block.key);
            const isCurrent = history.cursor === block.endCursor;
            const isInside = history.cursor > block.beforeCursor && history.cursor < block.endCursor;
            const isFuture = block.endCursor > history.cursor && !isInside;
            const canRevertTurn = history.cursor > block.beforeCursor && history.cursor <= block.endCursor;

            return (
              <li key={block.key} className={`history-turn${isFuture ? " is-future" : ""}`}>
                <div
                  className={[
                    "history-turn-head",
                    isCurrent && "is-current",
                    isInside && "is-partial",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                >
                  <button
                    type="button"
                    className="history-turn-toggle"
                    aria-label={expanded ? "Plegar pasos del turno de IA" : "Ver pasos del turno de IA"}
                    aria-expanded={expanded}
                    onClick={() => toggleTurn(block.key)}
                  >
                    {expanded ? "▾" : "▸"}
                  </button>
                  <button
                    type="button"
                    className="history-turn-jump"
                    aria-current={isCurrent ? "step" : undefined}
                    disabled={busy}
                    title={`Ir al final del turno de ${block.clientName} (${block.entries.length} cambios)`}
                    onClick={() => void runJump(block.endCursor)}
                  >
                    <span className="history-icon" aria-hidden="true">{SPARK_ICON}</span>
                    <span className="history-label">
                      Turno de {block.clientName}
                    </span>
                    <span className="history-turn-badge">{block.entries.length}</span>
                  </button>
                  {canRevertTurn && (
                    <button
                      type="button"
                      className="history-turn-undo"
                      disabled={busy}
                      title="Volver al estado anterior a este turno de IA"
                      onClick={() => void runJump(block.beforeCursor)}
                    >
                      Deshacer
                    </button>
                  )}
                </div>

                {expanded && (
                  <ol className="history-turn-steps">
                    {block.entries.map(({ entry, cursor }) => {
                      const stepCurrent = history.cursor === cursor;
                      const stepFuture = cursor > history.cursor;
                      return (
                        <li key={entry.id}>
                          <button
                            type="button"
                            className={[
                              "history-row is-ai is-sub",
                              stepCurrent && "is-current",
                              stepFuture && "is-future",
                            ]
                              .filter(Boolean)
                              .join(" ")}
                            aria-current={stepCurrent ? "step" : undefined}
                            disabled={busy}
                            onClick={() => void runJump(cursor)}
                          >
                            <span className="history-dot" aria-hidden="true" />
                            <span className="history-label">{entry.label}</span>
                            <span className="history-step">#{cursor}</span>
                          </button>
                        </li>
                      );
                    })}
                  </ol>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
