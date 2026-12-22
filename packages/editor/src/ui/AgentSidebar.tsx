import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type { VectorDocument } from "@vector/core";
import { tildePath } from "../actions/file";
import { formatShortcut } from "../actions/registry";
import {
  agentMentionBus,
  collectMentionCandidates,
  formatDocumentContext,
  formatPreviewContext,
  formatSelectionContext,
} from "../edit/agent-context";
import type { Selection } from "../edit/selection";
import type { CustomMcpConfigStatus, DetectedAgent, TerminalApi, TerminalSessionInfo } from "../net/api";
import type { MeasureText } from "../tools/types";
import { inferKnownMcpAgent, type AgentPreferences, type CustomAgentProfile } from "../view/preferences";
import { AgentTerminalView } from "./AgentTerminalView";
import { useAnimatedOpen } from "./motion";

type Props = {
  open: boolean;
  fullscreen: boolean;
  prefs: AgentPreferences;
  api?: TerminalApi;
  activeDocPath: string | null;
  activeDocPersisted?: boolean;
  fallbackDir?: string | null;
  activeDoc?: VectorDocument | null;
  selection?: Selection;
  measure?: { current: MeasureText };
  home: string | null;
  onWidthChange(width: number): void;
  onResetWidth(): void;
  onToggleFullscreen(): void;
  onClosePanel(): void;
  onOpenSettings(): void;
};

const MIN_WIDTH = 260;
const MAX_WIDTH = 900;
const MIN_CANVAS_RESERVE = 280;
const EMPTY_IDS: readonly string[] = [];

function formatTime(ms: number): string {
  return new Date(ms).toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit" });
}

function clampSidebarWidth(px: number, windowWidth: number): number {
  const maxAllowed = Number.isFinite(windowWidth)
    ? Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, Math.floor(windowWidth - MIN_CANVAS_RESERVE)))
    : MAX_WIDTH;
  return Math.round(Math.min(maxAllowed, Math.max(MIN_WIDTH, px)));
}

/**
 * VS Code–style collapsible & resizable Agent / Terminal sidebar (defaults to left, movable to right
 * in Preferences). Supports multiple conversations, listing/switching/renaming/closing sessions,
 * agent CLI selection (built-in + named custom profiles), 1-click MCP setup, and fullscreen mode.
 */
export function AgentSidebar({
  open,
  fullscreen,
  prefs,
  api,
  activeDocPath,
  activeDocPersisted = true,
  fallbackDir = null,
  activeDoc = null,
  selection,
  measure,
  home,
  onWidthChange,
  onResetWidth,
  onToggleFullscreen,
  onClosePanel,
  onOpenSettings,
}: Props) {
  const [agents, setAgents] = useState<DetectedAgent[]>([]);
  const [sessions, setSessions] = useState<TerminalSessionInfo[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<"list" | "conversation">("list");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [mentionOpen, setMentionOpen] = useState(false);
  const sidebarPresence = useAnimatedOpen<HTMLElement>(open);
  const pickerPresence = useAnimatedOpen(pickerOpen);
  const mentionPresence = useAnimatedOpen(mentionOpen);
  const [mentionQuery, setMentionQuery] = useState("");
  const [capturingPreview, setCapturingPreview] = useState(false);
  const [contextStatus, setContextStatus] = useState<string | null>(null);
  const [focusSignal, setFocusSignal] = useState(0);
  const [creating, setCreating] = useState(false);
  const [installingMcp, setInstallingMcp] = useState<string | null>(null);
  const [customMcpMap, setCustomMcpMap] = useState<Record<string, CustomMcpConfigStatus>>({});
  const [dismissedMcpHint, setDismissedMcpHint] = useState<Set<string>>(() => new Set());
  const [mcpBanner, setMcpBanner] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [windowWidth, setWindowWidth] = useState(() => (typeof window !== "undefined" ? window.innerWidth : 1440));
  const [resizing, setResizing] = useState(false);
  const pickerRef = useRef<HTMLDivElement>(null);
  const mentionRef = useRef<HTMLDivElement>(null);
  const statusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cleanupDragRef = useRef<(() => void) | null>(null);

  const noopSub = useCallback(() => () => {}, []);
  const selectedIds = useSyncExternalStore(
    selection ? selection.onChange : noopSub,
    () => selection?.ids ?? EMPTY_IDS,
  );
  const pickedLayers = useSyncExternalStore(
    selection ? selection.onChange : noopSub,
    () => selection?.pickedLayers ?? EMPTY_IDS,
  );

  useEffect(() => {
    return () => {
      cleanupDragRef.current?.();
      if (statusTimerRef.current !== null) clearTimeout(statusTimerRef.current);
    };
  }, []);

  useEffect(() => {
    const onResize = () => setWindowWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const refresh = useCallback(async () => {
    if (!api) return;
    try {
      const [agentList, sessionList] = await Promise.all([api.listAgents(), api.listSessions()]);
      setAgents(agentList);
      setSessions(sessionList);
      setError(null);
      setActiveId((prev) => {
        if (prev && sessionList.some((s) => s.id === prev)) return prev;
        return sessionList[0]?.id ?? null;
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo consultar la terminal local");
    }
  }, [api]);

  useEffect(() => {
    if (!open || !api) return;
    void refresh();
  }, [open, api, refresh]);

  useEffect(() => {
    if (!open || !api?.customMcpStatus) return;
    const paths = [...new Set(prefs.customAgents.map((c) => c.mcpConfigPath?.trim()).filter((p): p is string => Boolean(p)))];
    if (paths.length === 0) return;
    let live = true;
    for (const p of paths) {
      api.customMcpStatus(p).then(
        (res) => live && setCustomMcpMap((prev) => ({ ...prev, [p]: res })),
        () => {},
      );
    }
    return () => {
      live = false;
    };
  }, [open, api, prefs.customAgents]);

  // Close new-conversation dropdown on outside click or Escape.
  useEffect(() => {
    if (!pickerOpen) return;
    const onDown = (e: PointerEvent) => {
      if (!pickerRef.current?.contains(e.target as Node)) setPickerOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPickerOpen(false);
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey);
    };
  }, [pickerOpen]);

  const startConversation = useCallback(
    async (opts: { agentId?: string; custom?: CustomAgentProfile; command?: string; label?: string } = {}) => {
      if (!api || creating) return;
      setPickerOpen(false);
      setCreating(true);
      setError(null);
      setMcpBanner(null);
      try {
        let agentId = opts.agentId ?? opts.custom?.id ?? prefs.defaultAgentId;
        let command = opts.command ?? opts.custom?.command;
        let label = opts.label ?? opts.custom?.name;

        // If launching the default and it points to a named custom agent, resolve its command + name.
        if (opts.custom === undefined && command === undefined) {
          const matchedCustom = prefs.customAgents.find((c) => c.id === agentId);
          if (matchedCustom) {
            command = matchedCustom.command;
            label = matchedCustom.name;
          }
        }

        const diskDocPath =
          activeDocPath !== null && activeDocPath.trim() !== "" && !activeDocPath.startsWith("untitled:")
            ? activeDocPath
            : undefined;
        const created = await api.createSession({
          agentId,
          ...(command ? { command } : {}),
          ...(label ? { label } : {}),
          ...(diskDocPath !== undefined
            ? { docPath: diskDocPath }
            : fallbackDir && fallbackDir.trim() !== ""
              ? { cwd: fallbackDir.trim() }
              : {}),
        });
        setSessions((prev) => [created, ...prev.filter((s) => s.id !== created.id)]);
        setActiveId(created.id);
        setViewMode("conversation");
      } catch (e) {
        setError(e instanceof Error ? e.message : "No se pudo iniciar la conversación");
      } finally {
        setCreating(false);
      }
    },
    [api, creating, prefs.defaultAgentId, prefs.customAgents, activeDocPath, activeDocPersisted, fallbackDir],
  );

  const installMcpInline = useCallback(
    async (agentId: string) => {
      if (!api?.installMcp || installingMcp !== null) return;
      setInstallingMcp(agentId);
      setError(null);
      try {
        const updated = await api.installMcp(agentId);
        setAgents((prev) =>
          prev.map((a) =>
            a.id === updated.agentId
              ? {
                  ...a,
                  mcpConfigured: updated.mcpConfigured,
                  mcpConfigPath: updated.configPath,
                  ...(updated.skillInstalled !== undefined ? { skillInstalled: updated.skillInstalled } : {}),
                  ...(updated.skillPath !== undefined ? { skillPath: updated.skillPath } : {}),
                }
              : a,
          ),
        );
        setMcpBanner(`MCP y skill instalados en ${updated.label}. Si la conversación ya estaba abierta, abrí una nueva para cargarlos.`);
      } catch (e) {
        setError(e instanceof Error ? e.message : "No se pudo instalar el MCP");
      } finally {
        setInstallingMcp(null);
      }
    },
    [api, installingMcp],
  );

  const installCustomMcpInline = useCallback(
    async (configPath: string, label: string) => {
      if (!api?.installCustomMcp || installingMcp !== null) return;
      setInstallingMcp(`path:${configPath}`);
      setError(null);
      try {
        const updated = await api.installCustomMcp(configPath);
        setCustomMcpMap((prev) => ({ ...prev, [configPath]: updated }));
        setMcpBanner(`MCP y skill instalados en ${label} (${tildePath(updated.configPath, home)}).`);
      } catch (e) {
        setError(e instanceof Error ? e.message : "No se pudo instalar el MCP");
      } finally {
        setInstallingMcp(null);
      }
    },
    [api, installingMcp, home],
  );

  const closeConversation = useCallback(
    async (id: string) => {
      if (!api) return;
      setError(null);
      try {
        await api.closeSession(id);
      } catch {
        // Session may already have been closed on server; still remove locally.
      }
      setSessions((prev) => {
        const next = prev.filter((s) => s.id !== id);
        if (activeId === id) {
          const fallback = next[0]?.id ?? null;
          setActiveId(fallback);
          if (fallback === null) {
            setViewMode("list");
            if (fullscreen) onToggleFullscreen();
          }
        }
        return next;
      });
    },
    [api, activeId, fullscreen, onToggleFullscreen],
  );

  const commitRename = useCallback(
    async (id: string) => {
      const clean = renameDraft.trim();
      setRenamingId(null);
      if (!api || clean === "") return;
      try {
        const updated = await api.renameSession(id, clean);
        setSessions((prev) => prev.map((s) => (s.id === id ? updated : s)));
      } catch {
        // ignore rename error
      }
    },
    [api, renameDraft],
  );

  const handleSessionExit = useCallback((id: string, code: number) => {
    setSessions((prev) => prev.map((s) => (s.id === id ? { ...s, status: "exited", exitCode: code } : s)));
  }, []);

  const handleSessionClosed = useCallback(
    (id: string) => {
      setSessions((prev) => {
        const next = prev.filter((s) => s.id !== id);
        if (activeId === id) {
          const fallback = next[0]?.id ?? null;
          setActiveId(fallback);
          if (fallback === null) {
            setViewMode("list");
            if (fullscreen) onToggleFullscreen();
          }
        }
        return next;
      });
    },
    [activeId, fullscreen, onToggleFullscreen],
  );

  // Close mention popover on outside click or Escape.
  useEffect(() => {
    if (!mentionOpen) return;
    const onDown = (e: PointerEvent) => {
      if (!mentionRef.current?.contains(e.target as Node)) setMentionOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMentionOpen(false);
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey);
    };
  }, [mentionOpen]);

  const flashContextStatus = useCallback((msg: string) => {
    setContextStatus(msg);
    if (statusTimerRef.current !== null) clearTimeout(statusTimerRef.current);
    statusTimerRef.current = setTimeout(() => {
      statusTimerRef.current = null;
      setContextStatus(null);
    }, 2400);
  }, []);

  const activeSession = sessions.find((s) => s.id === activeId) ?? null;
  const inConversation = viewMode === "conversation" && activeSession !== null;
  const canInjectInput = inConversation && activeSession.status === "running" && api?.sendInput !== undefined;

  const injectIntoTerminal = useCallback(
    async (text: string, feedbackLabel?: string) => {
      if (!activeSession || activeSession.status !== "running") {
        setError("Abrí una conversación activa para enviar contexto a la terminal.");
        return;
      }
      if (!api?.sendInput) {
        setError("Esta conexión no admite envío directo de contexto a la terminal.");
        return;
      }
      setError(null);
      try {
        await api.sendInput(activeSession.id, text);
        setFocusSignal((n) => n + 1);
        flashContextStatus(feedbackLabel ? `Enviado: ${feedbackLabel}` : "Contexto enviado a la terminal");
      } catch (e) {
        setError(e instanceof Error ? e.message : "No se pudo enviar el contexto a la terminal");
      }
    },
    [activeSession, api, flashContextStatus],
  );

  // Listen for layers/objects mentioned via drag-and-drop or context menu from LayersPanel.
  useEffect(() => {
    return agentMentionBus.onMention(({ label, text }) => {
      if (!open) return;
      if (!activeSession || activeSession.status !== "running") {
        flashContextStatus("Iniciá una conversación para insertar la mención");
        return;
      }
      setViewMode("conversation");
      void injectIntoTerminal(text, label);
    });
  }, [open, activeSession, injectIntoTerminal, flashContextStatus]);

  const sendDocContext = useCallback(() => {
    const text = formatDocumentContext(activeDocPath, activeDocPersisted, activeDoc);
    if (!text) return;
    void injectIntoTerminal(text, "ruta del documento");
  }, [activeDocPath, activeDocPersisted, activeDoc, injectIntoTerminal]);

  const sendSelectionContext = useCallback(() => {
    const text = formatSelectionContext(activeDoc, selectedIds, pickedLayers, measure?.current);
    if (!text) return;
    const countLabel =
      selectedIds.length > 0
        ? `selección (${selectedIds.length})`
        : pickedLayers.length > 0
          ? `capa (${pickedLayers.length})`
          : "selección";
    void injectIntoTerminal(text, countLabel);
  }, [activeDoc, selectedIds, pickedLayers, measure, injectIntoTerminal]);

  const sendPreviewContext = useCallback(async () => {
    if (!api?.capturePreview || !activeDocPath || capturingPreview) return;
    setCapturingPreview(true);
    setError(null);
    try {
      const res = await api.capturePreview({ path: activeDocPath, dpi: 144 });
      const text = formatPreviewContext(res.pngPath, res.width, res.height, res.dpi);
      await injectIntoTerminal(text, "vista previa PNG");
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo generar la vista previa PNG");
    } finally {
      setCapturingPreview(false);
    }
  }, [api, activeDocPath, capturingPreview, injectIntoTerminal]);

  const mentionCandidates = useMemo(() => collectMentionCandidates(activeDoc), [activeDoc]);
  const filteredMentions = useMemo(() => {
    const q = mentionQuery.trim().toLowerCase();
    if (q === "") return mentionCandidates.slice(0, 40);
    return mentionCandidates
      .filter((c) => c.label.toLowerCase().includes(q) || c.meta.toLowerCase().includes(q))
      .slice(0, 40);
  }, [mentionCandidates, mentionQuery]);

  const hasSelectionContext =
    activeDoc !== null && (selectedIds.length > 0 || pickedLayers.length > 0);

  const width = clampSidebarWidth(prefs.sidebarWidth, windowWidth);

  const activeCustomProfile = activeSession ? prefs.customAgents.find((c) => c.id === activeSession.agentId) : undefined;
  const activeCustomMcpPath = activeCustomProfile?.mcpConfigPath?.trim() ?? "";
  const activeBaseId =
    activeSession === null
      ? null
      : (agents.find((a) => a.id === activeSession.agentId)?.id ?? inferKnownMcpAgent(activeSession.command));
  const activeAgentMeta = activeBaseId ? agents.find((a) => a.id === activeBaseId) : undefined;
  const missingCustomMcp =
    inConversation &&
    activeCustomMcpPath !== "" &&
    api?.installCustomMcp !== undefined &&
    customMcpMap[activeCustomMcpPath]?.mcpConfigured === false &&
    !dismissedMcpHint.has(`path:${activeCustomMcpPath}`);
  const showMissingMcpPrompt =
    !missingCustomMcp &&
    inConversation &&
    api?.installMcp !== undefined &&
    activeAgentMeta !== undefined &&
    activeAgentMeta.mcpSupported === true &&
    activeAgentMeta.mcpConfigured === false &&
    !dismissedMcpHint.has(activeAgentMeta.id);

  const defaultLabel =
    prefs.defaultAgentId === "auto"
      ? "Auto"
      : (prefs.customAgents.find((c) => c.id === prefs.defaultAgentId)?.name ??
        agents.find((a) => a.id === prefs.defaultAgentId)?.label ??
        prefs.defaultAgentId);

  const onResizerPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || fullscreen) return;
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startWidth = width;
    const initialSaved = prefs.sidebarWidth;
    const pointerId = e.pointerId ?? 0;
    const sign = prefs.side === "left" ? 1 : -1;

    setResizing(true);
    document.documentElement.classList.add("resizing-panel");

    const finish = (cancel: boolean) => {
      cleanupDragRef.current = null;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onKey, true);
      setResizing(false);
      document.documentElement.classList.remove("resizing-panel");
      if (cancel) onWidthChange(initialSaved);
    };
    const onMove = (ev: PointerEvent) => {
      if ((ev.pointerId ?? 0) !== pointerId) return;
      onWidthChange(clampSidebarWidth(startWidth + (ev.clientX - startX) * sign, window.innerWidth));
    };
    const onUp = (ev: PointerEvent) => {
      if ((ev.pointerId ?? 0) !== pointerId) return;
      finish(false);
    };
    const onCancel = (ev: PointerEvent) => {
      if ((ev.pointerId ?? 0) !== pointerId) return;
      finish(true);
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        finish(true);
      }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("keydown", onKey, true);
    cleanupDragRef.current = () => finish(false);
  };

  const onResizerKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Home") {
      e.preventDefault();
      onResetWidth();
      return;
    }
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const dir = (e.key === "ArrowRight" ? 1 : -1) * (prefs.side === "left" ? 1 : -1);
    const step = (e.shiftKey ? 48 : 16) * dir;
    onWidthChange(clampSidebarWidth(width + step, windowWidth));
  };

  if (!sidebarPresence.mounted) return null;

  const installedAgents = agents.filter((a) => a.installed);
  const missingAgents = agents.filter((a) => !a.installed);

  const openList = () => {
    if (fullscreen) onToggleFullscreen();
    setViewMode("list");
  };

  return (
    <aside
      ref={sidebarPresence.ref}
      className={[
        "agent-sidebar",
        `side-${prefs.side}`,
        fullscreen && "is-fullscreen",
      ]
        .filter(Boolean)
        .join(" ")}
      aria-label="Agente / Terminal"
      data-closing={sidebarPresence.closing ? "" : undefined}
      aria-hidden={sidebarPresence.closing || undefined}
      inert={sidebarPresence.closing || undefined}
      style={fullscreen ? undefined : { width }}
    >
      {!fullscreen && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Ancho de la barra de agente"
          aria-valuemin={MIN_WIDTH}
          aria-valuemax={MAX_WIDTH}
          aria-valuenow={width}
          tabIndex={0}
          title="Arrastrá para cambiar el ancho (doble clic para restablecer)"
          className={`agent-resizer${resizing ? " is-dragging" : ""}`}
          onPointerDown={onResizerPointerDown}
          onDoubleClick={onResetWidth}
          onKeyDown={onResizerKeyDown}
        />
      )}

      <div className="agent-head">
        {inConversation ? (
          <>
            <button
              type="button"
              className="agent-icon-btn"
              aria-label="Ver listado de conversaciones"
              title="Ver listado de conversaciones"
              onClick={openList}
            >
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M10 3.5 5.5 8 10 12.5" />
              </svg>
              {sessions.length > 0 && <span className="agent-count">{sessions.length}</span>}
            </button>
            <div className="agent-title-block" title={`${activeSession.title} · ${activeSession.command}`}>
              <span className={`agent-dot ${activeSession.status}`} aria-hidden="true" />
              {renamingId === activeSession.id ? (
                <input
                  type="text"
                  className="agent-rename-input"
                  aria-label="Renombrar conversación"
                  autoFocus
                  value={renameDraft}
                  onChange={(e) => setRenameDraft(e.target.value)}
                  onBlur={() => void commitRename(activeSession.id)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void commitRename(activeSession.id);
                    else if (e.key === "Escape") setRenamingId(null);
                  }}
                />
              ) : (
                <span
                  className="agent-title"
                  onDoubleClick={() => {
                    setRenamingId(activeSession.id);
                    setRenameDraft(activeSession.title);
                  }}
                >
                  {activeSession.title}
                </span>
              )}
            </div>
          </>
        ) : (
          <div className="agent-title-block">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <polyline points="4 17 10 11 4 5" />
              <line x1="12" y1="19" x2="20" y2="19" />
            </svg>
            <span className="agent-title">Agente / Terminal</span>
            {sessions.length > 0 && <span className="agent-count">{sessions.length}</span>}
          </div>
        )}

        <div className="agent-actions">
          <div className="agent-new-wrap" ref={pickerRef}>
            <button
              type="button"
              className="agent-icon-btn primary"
              aria-label="Nueva conversación"
              aria-haspopup="menu"
              aria-expanded={pickerOpen}
              title="Nueva conversación"
              disabled={creating || !api}
              onClick={() => setPickerOpen((v) => !v)}
            >
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
                <path d="M8 3v10M3 8h10" />
              </svg>
            </button>
            {pickerPresence.mounted && (
              <div
                ref={pickerPresence.ref}
                className="agent-picker"
                role={pickerPresence.closing ? undefined : "menu"}
                aria-label="Elegir agente"
                data-closing={pickerPresence.closing ? "" : undefined}
                aria-hidden={pickerPresence.closing || undefined}
                inert={pickerPresence.closing || undefined}
              >
                <div className="agent-picker-head">Nueva conversación</div>
                <button
                  type="button"
                  role="menuitem"
                  className="agent-picker-item"
                  onClick={() => void startConversation()}
                >
                  <span className="agent-picker-name">Por defecto</span>
                  <span className="agent-picker-meta">{defaultLabel}</span>
                </button>
                <div className="agent-picker-sep" role="separator" />
                {installedAgents.map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    role="menuitem"
                    className="agent-picker-item"
                    onClick={() => void startConversation({ agentId: a.id })}
                  >
                    <span className="agent-picker-name">
                      <span className="agent-dot running" />
                      {a.label}
                    </span>
                    <span className="agent-picker-meta">
                      {a.mcpSupported ? (a.mcpConfigured ? "MCP ✓" : "sin MCP") : a.kind === "shell" ? "shell" : a.command}
                    </span>
                  </button>
                ))}
                {prefs.customAgents.length > 0 && (
                  <>
                    <div className="agent-picker-sep" role="separator" />
                    <div className="agent-picker-sub">Mis agentes</div>
                    {prefs.customAgents.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        role="menuitem"
                        className="agent-picker-item"
                        onClick={() => void startConversation({ custom: c })}
                      >
                        <span className="agent-picker-name">
                          <span className="agent-dot running" />
                          {c.name}
                        </span>
                        <span className="agent-picker-meta">{c.command}</span>
                      </button>
                    ))}
                  </>
                )}
                {missingAgents.length > 0 && (
                  <>
                    <div className="agent-picker-sep" role="separator" />
                    <div className="agent-picker-sub">No detectados en PATH</div>
                    {missingAgents.map((a) => (
                      <button
                        key={a.id}
                        type="button"
                        role="menuitem"
                        className="agent-picker-item is-missing"
                        onClick={() => void startConversation({ agentId: a.id })}
                        title={`Intentar ejecutar ${a.command}`}
                      >
                        <span className="agent-picker-name">{a.label}</span>
                        <span className="agent-picker-meta">{a.command}</span>
                      </button>
                    ))}
                  </>
                )}
              </div>
            )}
          </div>

          {inConversation && (
            <>
              <button
                type="button"
                className={`agent-icon-btn${fullscreen ? " active" : ""}`}
                aria-label={fullscreen ? "Salir de pantalla completa" : "Pantalla completa"}
                aria-pressed={fullscreen}
                title={fullscreen ? "Restaurar barra lateral" : "Ver en pantalla completa"}
                onClick={onToggleFullscreen}
              >
                {fullscreen ? (
                  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M6 2.5V6H2.5M10 13.5V10h3.5M13.5 6H10V2.5M2.5 10H6v3.5" />
                  </svg>
                ) : (
                  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M2.5 6V2.5H6M13.5 10v3.5H10M10 2.5h3.5V6M6 13.5H2.5V10" />
                  </svg>
                )}
              </button>
              <button
                type="button"
                className="agent-icon-btn danger"
                aria-label="Cerrar conversación"
                title="Cerrar esta conversación"
                onClick={() => void closeConversation(activeSession.id)}
              >
                <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
                  <path d="M4 4l8 8M12 4l-8 8" />
                </svg>
              </button>
            </>
          )}

          <button
            type="button"
            className="agent-icon-btn"
            aria-label="Configuración del agente"
            title="Configuración de Agente / Terminal…"
            onClick={onOpenSettings}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.09a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.09a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
            </svg>
          </button>

          <button
            type="button"
            className="agent-icon-btn"
            aria-label="Ocultar barra lateral de agente"
            title={`Ocultar barra lateral (${formatShortcut("Ctrl+J")})`}
            onClick={onClosePanel}
          >
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              {prefs.side === "left" ? <path d="M10.5 3.5 6 8l4.5 4.5" /> : <path d="M5.5 3.5 10 8l-4.5 4.5" />}
            </svg>
          </button>
        </div>
      </div>

      {error !== null && (
        <div className="agent-error" role="alert">
          <span>{error}</span>
          <button type="button" className="agent-error-dismiss" aria-label="Descartar aviso" onClick={() => setError(null)}>
            ×
          </button>
        </div>
      )}

      {mcpBanner !== null && (
        <div className="agent-mcp-bar is-ok" role="status">
          <span>{mcpBanner}</span>
          <button type="button" className="agent-error-dismiss" aria-label="Cerrar aviso MCP" onClick={() => setMcpBanner(null)}>
            ×
          </button>
        </div>
      )}

      {missingCustomMcp && activeCustomProfile && (
        <div className="agent-mcp-bar">
          <span>MCP de Vector no está instalado en {activeCustomProfile.name}.</span>
          <div className="agent-mcp-bar-actions">
            <button
              type="button"
              className="btn pri"
              disabled={installingMcp !== null}
              onClick={() => void installCustomMcpInline(activeCustomMcpPath, activeCustomProfile.name)}
            >
              {installingMcp === `path:${activeCustomMcpPath}` ? "Instalando…" : "Instalar MCP"}
            </button>
            <button
              type="button"
              className="agent-error-dismiss"
              aria-label="Ocultar sugerencia MCP"
              onClick={() => setDismissedMcpHint((prev) => new Set([...prev, `path:${activeCustomMcpPath}`]))}
            >
              ×
            </button>
          </div>
        </div>
      )}

      {showMissingMcpPrompt && activeAgentMeta && (
        <div className="agent-mcp-bar">
          <span>MCP de Vector no está instalado en {activeAgentMeta.label}.</span>
          <div className="agent-mcp-bar-actions">
            <button
              type="button"
              className="btn pri"
              disabled={installingMcp !== null}
              onClick={() => void installMcpInline(activeAgentMeta.id)}
            >
              {installingMcp === activeAgentMeta.id ? "Instalando…" : "Instalar MCP"}
            </button>
            <button
              type="button"
              className="agent-error-dismiss"
              aria-label="Ocultar sugerencia MCP"
              onClick={() => setDismissedMcpHint((prev) => new Set([...prev, activeAgentMeta.id]))}
            >
              ×
            </button>
          </div>
        </div>
      )}

      {inConversation && sessions.length > 1 && (
        <div className="agent-tabs" role="tablist" aria-label="Conversaciones abiertas">
          {sessions.map((s) => {
            const selected = s.id === activeSession.id;
            return (
              <div key={s.id} className={`agent-tab${selected ? " active" : ""}`}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  className="agent-tab-btn"
                  title={`${s.title} (${s.command})`}
                  onClick={() => {
                    setActiveId(s.id);
                    setViewMode("conversation");
                  }}
                >
                  <span className={`agent-dot ${s.status}`} aria-hidden="true" />
                  <span className="agent-tab-label">{s.title}</span>
                </button>
                <button
                  type="button"
                  className="agent-tab-close"
                  aria-label={`Cerrar ${s.title}`}
                  title="Cerrar conversación"
                  onClick={() => void closeConversation(s.id)}
                >
                  ×
                </button>
              </div>
            );
          })}
        </div>
      )}

      {inConversation && api ? (
        <>
          {activeSession.status === "running" && (
            <div className="agent-context-bar-wrap">
              <div className="agent-context-bar" role="toolbar" aria-label="Contexto rápido del lienzo">
                <button
                  type="button"
                  className="agent-ctx-btn"
                  disabled={!canInjectInput || activeDocPath === null || activeDoc === null}
                  title={
                    activeDocPath
                      ? `Insertar ruta y medidas de ${activeDocPersisted ? tildePath(activeDocPath, home) : (activeDoc?.name ?? "documento activo")}`
                      : "Abrí un documento para enviar su ruta"
                  }
                  onClick={sendDocContext}
                >
                  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M4 2.5h5.2L12.5 5.8V13.5H4z" />
                    <path d="M9 2.5v3.5h3.5" />
                  </svg>
                  <span>Doc</span>
                </button>

                <button
                  type="button"
                  className={`agent-ctx-btn${hasSelectionContext ? " has-data" : ""}`}
                  disabled={!canInjectInput || !hasSelectionContext}
                  title={
                    hasSelectionContext
                      ? "Insertar los objetos o capas seleccionados con IDs y medidas en mm"
                      : "Seleccioná un objeto o capa en el lienzo"
                  }
                  onClick={sendSelectionContext}
                >
                  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <rect x="2.5" y="2.5" width="11" height="11" rx="1.5" strokeDasharray="2.4 2" />
                    <circle cx="8" cy="8" r="1.5" fill="currentColor" stroke="none" />
                  </svg>
                  <span>Selección</span>
                  {selectedIds.length > 0 && <span className="agent-ctx-badge">{selectedIds.length}</span>}
                </button>

                <button
                  type="button"
                  className="agent-ctx-btn"
                  disabled={!canInjectInput || !api.capturePreview || activeDocPath === null || activeDoc === null || capturingPreview}
                  title="Renderizar una vista previa PNG actual del lienzo e insertar su ruta en la terminal"
                  onClick={() => void sendPreviewContext()}
                >
                  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <rect x="2" y="3" width="12" height="10" rx="1.5" />
                    <circle cx="5.7" cy="6.4" r="1.1" />
                    <path d="M2.5 11.2 6.2 8l2.6 2.3 1.8-1.5 2.9 2.4" />
                  </svg>
                  <span>{capturingPreview ? "PNG…" : "Vista PNG"}</span>
                </button>

                <div className="agent-mention-wrap" ref={mentionRef}>
                  <button
                    type="button"
                    className={`agent-ctx-btn${mentionOpen ? " active" : ""}`}
                    aria-haspopup="menu"
                    aria-expanded={mentionOpen}
                    disabled={!canInjectInput || activeDoc === null || mentionCandidates.length === 0}
                    title="Mencionar una capa, objeto o variable del documento (también podés arrastrarlos a la terminal)"
                    onClick={() => {
                      setMentionOpen((v) => !v);
                      setMentionQuery("");
                    }}
                  >
                    <span className="agent-ctx-at" aria-hidden="true">@</span>
                    <span>Mencionar</span>
                  </button>

                  {mentionPresence.mounted && (
                    <div
                      ref={mentionPresence.ref}
                      className="agent-mention-popover"
                      role={mentionPresence.closing ? undefined : "menu"}
                      aria-label="Mencionar capas, objetos o variables"
                      data-closing={mentionPresence.closing ? "" : undefined}
                      aria-hidden={mentionPresence.closing || undefined}
                      inert={mentionPresence.closing || undefined}
                    >
                      <input
                        type="text"
                        className="vin agent-mention-search"
                        aria-label="Filtrar capas, objetos o variables"
                        placeholder="Filtrar capa, objeto o variable…"
                        autoFocus
                        value={mentionQuery}
                        onChange={(e) => setMentionQuery(e.target.value)}
                      />
                      <div className="agent-mention-list">
                        {filteredMentions.length === 0 ? (
                          <div className="agent-mention-empty">Sin coincidencias</div>
                        ) : (
                          filteredMentions.map((item) => (
                            <button
                              key={item.key}
                              type="button"
                              role="menuitem"
                              className={`agent-mention-item kind-${item.kind}`}
                              onClick={() => {
                                setMentionOpen(false);
                                void injectIntoTerminal(item.mention, item.label);
                              }}
                            >
                              <span className="agent-mention-label">{item.label}</span>
                              <span className="agent-mention-meta">{item.meta}</span>
                            </button>
                          ))
                        )}
                      </div>
                    </div>
                  )}
                </div>
              </div>
              <span className={`agent-ctx-status${contextStatus ? " is-visible" : ""}`} role="status" aria-live="polite">
                {contextStatus ?? ""}
              </span>
            </div>
          )}
          <AgentTerminalView
            key={activeSession.id}
            sessionId={activeSession.id}
            api={api}
            prefs={prefs}
            fullscreen={fullscreen}
            focusSignal={focusSignal}
            onDropSnippet={(snippet, label) => void injectIntoTerminal(snippet, label ?? "elemento arrastrado")}
            onExit={handleSessionExit}
            onClosed={handleSessionClosed}
          />
          {activeSession.status === "exited" && (
            <div className="agent-exited-bar">
              <span>Finalizó (código {activeSession.exitCode ?? 0})</span>
              <div className="agent-exited-actions">
                <button
                  type="button"
                  className="btn"
                  onClick={() =>
                    void startConversation({
                      agentId: activeSession.agentId,
                      command: activeSession.command,
                      label: activeSession.agentLabel,
                    })
                  }
                >
                  Nueva igual
                </button>
                <button type="button" className="btn" onClick={() => void closeConversation(activeSession.id)}>
                  Cerrar
                </button>
              </div>
            </div>
          )}
        </>
      ) : (
        <div className="agent-list-view">
          {sessions.length > 0 && (
            <div className="agent-list-section">
              <div className="agent-list-label">Conversaciones ({sessions.length})</div>
              <ul className="agent-conv-list" role="list">
                {sessions.map((s) => (
                  <li key={s.id} className={`agent-conv-item${s.id === activeId ? " is-current" : ""}`}>
                    <button
                      type="button"
                      className="agent-conv-open"
                      onClick={() => {
                        setActiveId(s.id);
                        setViewMode("conversation");
                      }}
                    >
                      <span className={`agent-dot ${s.status}`} aria-hidden="true" />
                      <span className="agent-conv-body">
                        <span className="agent-conv-top">
                          <span className="agent-conv-title">{s.title}</span>
                          <span className="agent-conv-time">{formatTime(s.createdAt)}</span>
                        </span>
                        <span className="agent-conv-sub">
                          <span className="agent-conv-badge">{s.agentLabel}</span>
                          <span className="agent-conv-cwd">{tildePath(s.cwd, home)}</span>
                        </span>
                      </span>
                    </button>
                    <button
                      type="button"
                      className="agent-conv-close"
                      aria-label={`Cerrar ${s.title}`}
                      title="Cerrar conversación"
                      onClick={() => void closeConversation(s.id)}
                    >
                      ×
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="agent-launch-section">
            <div className="agent-list-label">
              {sessions.length === 0 ? "Iniciar conversación" : "Nueva conversación rápida"}
            </div>
            {sessions.length === 0 && (
              <p className="agent-empty-copy">
                Elegí un agente CLI instalado o una terminal local. Los cambios que haga por MCP aparecen en vivo en el lienzo.
              </p>
            )}
            <div className="agent-quick-grid">
              {(installedAgents.length > 0 ? installedAgents : agents).map((a) => (
                <div key={a.id} className="agent-quick-card-wrap">
                  <button
                    type="button"
                    className="agent-quick-card"
                    disabled={creating || !api}
                    onClick={() => void startConversation({ agentId: a.id })}
                  >
                    <span className="agent-quick-top">
                      <span className={`agent-dot ${a.installed ? "running" : "exited"}`} aria-hidden="true" />
                      <span className="agent-quick-name">{a.label}</span>
                      {a.mcpSupported && a.mcpConfigured && <span className="mcp-badge ok">MCP</span>}
                    </span>
                    <span className="agent-quick-desc">{a.description}</span>
                  </button>
                  {a.mcpSupported && !a.mcpConfigured && a.installed && api?.installMcp && (
                    <button
                      type="button"
                      className="agent-quick-mcp-btn"
                      disabled={installingMcp !== null}
                      onClick={() => void installMcpInline(a.id)}
                    >
                      {installingMcp === a.id ? "Instalando MCP…" : "+ Instalar MCP de Vector"}
                    </button>
                  )}
                </div>
              ))}
              {prefs.customAgents.map((c) => {
                const customPath = c.mcpConfigPath?.trim() ?? "";
                const inferred = customPath === "" ? inferKnownMcpAgent(c.command) : null;
                const inferredAgent = inferred ? agents.find((a) => a.id === inferred) : undefined;
                const customStatus = customPath ? customMcpMap[customPath] : undefined;
                const mcpOk = customPath ? customStatus?.mcpConfigured === true : inferredAgent?.mcpConfigured === true;
                const canInstallCustom = customPath !== "" && !mcpOk && api?.installCustomMcp !== undefined;
                const canInstallInferred =
                  customPath === "" &&
                  inferredAgent !== undefined &&
                  inferredAgent.mcpSupported === true &&
                  !inferredAgent.mcpConfigured &&
                  api?.installMcp !== undefined;
                return (
                  <div key={c.id} className="agent-quick-card-wrap">
                    <button
                      type="button"
                      className="agent-quick-card"
                      disabled={creating || !api}
                      onClick={() => void startConversation({ custom: c })}
                    >
                      <span className="agent-quick-top">
                        <span className="agent-dot running" aria-hidden="true" />
                        <span className="agent-quick-name">{c.name}</span>
                        {mcpOk && <span className="mcp-badge ok">MCP</span>}
                      </span>
                      <span className="agent-quick-desc">{c.command}</span>
                    </button>
                    {canInstallCustom && (
                      <button
                        type="button"
                        className="agent-quick-mcp-btn"
                        disabled={installingMcp !== null}
                        onClick={() => void installCustomMcpInline(customPath, c.name)}
                      >
                        {installingMcp === `path:${customPath}` ? "Instalando MCP…" : "+ Instalar MCP de Vector"}
                      </button>
                    )}
                    {canInstallInferred && inferredAgent && (
                      <button
                        type="button"
                        className="agent-quick-mcp-btn"
                        disabled={installingMcp !== null}
                        onClick={() => void installMcpInline(inferredAgent.id)}
                      >
                        {installingMcp === inferredAgent.id ? "Instalando MCP…" : `+ Instalar MCP (${inferredAgent.label})`}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </aside>
  );
}
