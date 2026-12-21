import { useEffect, useRef, useState } from "react";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import type { TerminalApi } from "../net/api";
import type { AgentPreferences } from "../view/preferences";

type Props = {
  sessionId: string;
  api: TerminalApi;
  prefs: AgentPreferences;
  fullscreen: boolean;
  onExit?: (sessionId: string, code: number) => void;
  onClosed?: (sessionId: string) => void;
};

type WsMessage =
  | { type: "ready"; replay?: string }
  | { type: "data"; data: string }
  | { type: "exit"; code: number }
  | { type: "closed" }
  | { type: "error"; code?: string; detail?: string };

const TERMINAL_THEME = {
  background: "#141518",
  foreground: "#e6e7ea",
  cursor: "#4c8dff",
  cursorAccent: "#141518",
  selectionBackground: "rgba(76, 141, 255, 0.35)",
  black: "#1c1d21",
  red: "#e5604d",
  green: "#4cc38a",
  yellow: "#f0b35a",
  blue: "#4c8dff",
  magenta: "#c678dd",
  cyan: "#56b6c2",
  white: "#dcdfe4",
  brightBlack: "#5c6370",
  brightRed: "#f28b7d",
  brightGreen: "#73d6a7",
  brightYellow: "#f5c984",
  brightBlue: "#7ab0ff",
  brightMagenta: "#d89ee8",
  brightCyan: "#7cd0db",
  brightWhite: "#ffffff",
};

/**
 * Embedded xterm.js terminal connected over loopback WebSocket (`/ws/terminal?id=...`).
 * Automatically refits on sidebar resize, fullscreen toggle, and font/size preference updates.
 */
export function AgentTerminalView({ sessionId, api, prefs, fullscreen, onExit, onClosed }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const callbacksRef = useRef({ onExit, onClosed });
  callbacksRef.current = { onExit, onClosed };
  const [connError, setConnError] = useState<string | null>(null);

  const sendResize = () => {
    const term = termRef.current;
    const fit = fitRef.current;
    const ws = wsRef.current;
    if (!term || !fit) return;
    try {
      fit.fit();
    } catch {
      return;
    }
    if (ws && ws.readyState === WebSocket.OPEN && term.cols > 0 && term.rows > 0) {
      ws.send(JSON.stringify({ type: "resize", cols: term.cols, rows: term.rows }));
    }
  };

  // Mount xterm + connect WebSocket for `sessionId`.
  useEffect(() => {
    const container = hostRef.current;
    if (!container) return;
    setConnError(null);

    let term: Terminal;
    let fit: FitAddon;
    try {
      term = new Terminal({
        cursorBlink: true,
        scrollback: 5000,
        convertEol: false,
        fontFamily: prefs.fontFamily,
        fontSize: prefs.fontSize,
        lineHeight: prefs.lineHeight,
        theme: TERMINAL_THEME,
      });
      fit = new FitAddon();
      term.loadAddon(fit);
      term.loadAddon(new WebLinksAddon());
      term.open(container);
    } catch (e) {
      setConnError(e instanceof Error ? e.message : "No se pudo inicializar la terminal");
      return;
    }

    termRef.current = term;
    fitRef.current = fit;

    // Allow Cmd/Ctrl+J to bubble out to toggle the Agent sidebar; copy with Cmd+C / Ctrl+Shift+C when text is selected.
    term.attachCustomKeyEventHandler((ev: KeyboardEvent) => {
      if (ev.type !== "keydown") return true;
      const mod = ev.metaKey || ev.ctrlKey;
      if (mod && !ev.altKey && !ev.shiftKey && (ev.code === "KeyJ" || ev.key.toLowerCase() === "j")) {
        return false;
      }
      if (mod && ev.key.toLowerCase() === "c" && term.hasSelection() && (ev.metaKey || ev.shiftKey)) {
        void navigator.clipboard?.writeText(term.getSelection()).catch(() => {});
        term.clearSelection();
        return false;
      }
      return true;
    });

    const ws = new WebSocket(api.wsUrl(sessionId));
    wsRef.current = ws;

    const inputDisp = term.onData((data) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "input", data }));
      }
    });

    ws.addEventListener("open", () => {
      setConnError(null);
      sendResize();
      term.focus();
    });

    ws.addEventListener("message", (ev) => {
      let msg: WsMessage;
      try {
        msg = JSON.parse(String(ev.data)) as WsMessage;
      } catch {
        return;
      }
      if (msg.type === "ready") {
        if (msg.replay && msg.replay.length > 0) {
          term.write(msg.replay);
        }
        sendResize();
      } else if (msg.type === "data") {
        term.write(msg.data);
      } else if (msg.type === "exit") {
        term.write(`\r\n\x1b[90m[Proceso finalizado · código ${msg.code}]\x1b[0m\r\n`);
        callbacksRef.current.onExit?.(sessionId, msg.code);
      } else if (msg.type === "closed") {
        callbacksRef.current.onClosed?.(sessionId);
      } else if (msg.type === "error") {
        setConnError(msg.detail ? `${msg.code ?? "ERROR"}: ${msg.detail}` : (msg.code ?? "Error de sesión"));
      }
    });

    ws.addEventListener("error", () => {
      setConnError("No se pudo conectar con la terminal local.");
    });

    let raf = 0;
    const scheduleFit = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => sendResize());
    };
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(scheduleFit) : null;
    ro?.observe(container);
    scheduleFit();

    return () => {
      cancelAnimationFrame(raf);
      ro?.disconnect();
      inputDisp.dispose();
      wsRef.current = null;
      termRef.current = null;
      fitRef.current = null;
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close(1000);
      }
      term.dispose();
    };
    // Only reconnect when `sessionId` or `api` changes; font preferences are updated live below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, api]);

  // Live-update typography when user edits Agent preferences without resetting the PTY session.
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    term.options.fontFamily = prefs.fontFamily;
    term.options.fontSize = prefs.fontSize;
    term.options.lineHeight = prefs.lineHeight;
    const id = requestAnimationFrame(() => sendResize());
    return () => cancelAnimationFrame(id);
  }, [prefs.fontFamily, prefs.fontSize, prefs.lineHeight]);

  // Refit & refocus when toggling fullscreen.
  useEffect(() => {
    const id = requestAnimationFrame(() => {
      sendResize();
      termRef.current?.focus();
    });
    return () => cancelAnimationFrame(id);
  }, [fullscreen]);

  return (
    <div className="agent-terminal-wrap">
      {connError !== null && (
        <div className="agent-term-banner" role="alert">
          {connError}
        </div>
      )}
      <div
        ref={hostRef}
        className="agent-terminal"
        data-testid="agent-terminal"
        onMouseDown={() => termRef.current?.focus()}
      />
    </div>
  );
}
