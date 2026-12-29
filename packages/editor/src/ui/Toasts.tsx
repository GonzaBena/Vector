import { useCallback, useEffect, useRef, useState } from "react";
import type { Notice } from "../doc/doc-store";
import { HubError } from "../net/hub-client";
import { useDocSnapshot, useDocStore } from "../doc/store-context";
import { canAnimateOverlay, useAnimatedOpen, waitForExitAnimations } from "./motion";

/** How long each kind stays on screen. */
const LIFETIME_MS: Record<Notice["kind"], number> = {
  "ai-edit": 8000,
  saved: 4000,
  exported: 4000,
  error: 8000,
  "autosave-failed": 10000,
  closed: 6000,
};
const MAX_TOASTS = 4;

const SPARK = (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
    <path d="M12 3l2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5z" />
  </svg>
);

const baseName = (path: string) => path.split(/[\\/]/).pop() ?? path;

/** `1,2 MB`, `980 KB` (as in the design). */
export function formatBytes(bytes: number): string {
  const fmt = (n: number) => new Intl.NumberFormat("es", { maximumFractionDigits: 1 }).format(n);
  if (bytes >= 1_000_000) return `${fmt(bytes / 1_000_000)} MB`;
  if (bytes >= 1000) return `${fmt(Math.round(bytes / 1000))} KB`;
  return `${bytes} B`;
}

/** The editor's wording for error codes; any other code gets `FALLBACK` (no raw code is shown). */
const ERROR_TEXT: Record<string, string> = {
  FILE_NOT_FOUND: "No se encontró el archivo",
  FILE_EXISTS: "Ya existe un archivo con ese nombre",
  FILE_CHANGED: "El archivo cambió en disco",
  FILE_LOCKED: "El documento está abierto en otro proceso",
  NOT_OPEN: "El documento ya no está abierto en el servidor",
  INVALID_VCT: "El archivo no es un documento .vct válido",
  INVALID_PATH: "La ruta no es válida",
  WRITE_FAILED: "No se pudo escribir el archivo",
  BUSY: "El servidor está ocupado; probá de nuevo",
  HUB_UNAVAILABLE: "No hay conexión con el servidor",
  NETWORK: "No hay conexión con el servidor",
  NODE_NOT_FOUND: "El objeto ya no existe",
  FONT_NOT_FOUND: "No se encontró la fuente en el sistema",
  NOTHING_TO_UNDO: "No hay nada para deshacer",
  NOTHING_TO_REDO: "No hay nada para rehacer",
};
const FALLBACK = "No se pudo completar la operación";
/** Codes whose detail (a path, the system's reason) helps: shown after the text. */
const WITH_DETAIL = new Set(["FILE_NOT_FOUND", "FILE_EXISTS", "FILE_CHANGED", "FILE_LOCKED", "INVALID_VCT", "INVALID_PATH", "WRITE_FAILED"]);

function text(n: Notice): string {
  switch (n.kind) {
    case "ai-edit":
      return `${n.clientName ?? "IA (MCP)"} editó «${n.label}»`;
    case "saved":
      return `Guardado · ${baseName(n.path)} · ${formatBytes(n.bytes)}`;
    case "exported":
      return `Exportado «${baseName(n.path)}» · ${formatBytes(n.bytes)}`;
    case "error": {
      if (n.message !== undefined) return n.message;
      const t = ERROR_TEXT[n.code] ?? FALLBACK;
      return n.detail !== undefined && WITH_DETAIL.has(n.code) ? `${t} · ${n.detail}` : t;
    }
    case "autosave-failed":
      return `No se pudo autoguardar: ${n.detail}`;
    case "closed":
      return "Se cerró el documento";
  }
}

const TONE: Record<Notice["kind"], string> = {
  "ai-edit": "info",
  saved: "ok",
  exported: "ok",
  error: "bad",
  "autosave-failed": "bad",
  closed: "info",
};

export type LastAiEdit = { label: string; clientName?: string };

/** The label (and optional client name) of the last AI edit, for the top bar's pill. */
export function useLastAiEdit(): LastAiEdit | null {
  const store = useDocStore();
  const [edit, setEdit] = useState<LastAiEdit | null>(null);
  useEffect(
    () =>
      store.onNotice((n) => {
        if (n.kind === "ai-edit") {
          setEdit({ label: n.label, ...(n.clientName !== undefined ? { clientName: n.clientName } : {}) });
        }
      }),
    [store],
  );
  return edit;
}

type Toast = { id: number; notice: Notice; closing?: boolean };

/** The store's notices at the top right of the canvas; a lost connection stays while it lasts. */
export function Toasts() {
  const store = useDocStore();
  const { connection, history } = useDocSnapshot();
  const [toasts, setToasts] = useState<Toast[]>([]);
  const seq = useRef(0);
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>());
  const elMap = useRef(new Map<number, HTMLDivElement>());
  const offlineAlert = useAnimatedOpen(connection === "closed");

  const removeNow = useCallback((id: number) => {
    const t = timers.current.get(id);
    if (t !== undefined) {
      clearTimeout(t);
      timers.current.delete(id);
    }
    elMap.current.delete(id);
    setToasts((ts) => ts.filter((x) => x.id !== id));
  }, []);

  const dismiss = useCallback(
    (id: number) => {
      const t = timers.current.get(id);
      if (t !== undefined) {
        clearTimeout(t);
        timers.current.delete(id);
      }
      const el = elMap.current.get(id) ?? null;
      if (!canAnimateOverlay(el)) {
        removeNow(id);
        return;
      }
      setToasts((ts) => ts.map((x) => (x.id === id ? { ...x, closing: true } : x)));
      requestAnimationFrame(() => {
        void waitForExitAnimations(el, 240).then(() => removeNow(id));
      });
    },
    [removeNow],
  );

  const dismissRef = useRef(dismiss);
  dismissRef.current = dismiss;

  const push = useRef((notice: Notice) => {
    const id = ++seq.current;
    setToasts((ts) => [...ts, { id, notice }].slice(-MAX_TOASTS));
    const t = setTimeout(() => {
      timers.current.delete(id);
      dismissRef.current(id);
    }, LIFETIME_MS[notice.kind]);
    timers.current.set(id, t);
  }).current;

  useEffect(() => store.onNotice(push), [store, push]);
  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const t of pending.values()) clearTimeout(t);
      pending.clear();
    };
  }, []);

  const undo = (id: number) => {
    dismiss(id);
    store.undo().catch((e: unknown) => {
      const code = e instanceof HubError ? e.code : "HUB_UNKNOWN";
      push({ kind: "error", code });
    });
  };

  const undoTurn = (id: number) => {
    dismiss(id);
    store.undoAiTurn().catch((e: unknown) => {
      const code = e instanceof HubError ? e.code : "HUB_UNKNOWN";
      push({ kind: "error", code });
    });
  };

  const lastAiToastId = [...toasts].reverse().find((t) => !t.closing && t.notice.kind === "ai-edit")?.id;

  return (
    <div className="toasts">
      {offlineAlert.mounted && (
        <div
          ref={offlineAlert.ref}
          role={offlineAlert.closing ? undefined : "alert"}
          className="toast bad"
          data-closing={offlineAlert.closing ? "" : undefined}
          aria-hidden={offlineAlert.closing || undefined}
        >
          Se perdió la conexión con el servidor. Reintentando… (los cambios no se pierden: están en el autoguardado)
        </div>
      )}
      {toasts.map(({ id, notice, closing }) => (
        <div
          key={id}
          ref={(el) => {
            if (el) elMap.current.set(id, el);
            else elMap.current.delete(id);
          }}
          role={closing ? undefined : TONE[notice.kind] === "bad" ? "alert" : "status"}
          className={`toast ${TONE[notice.kind]}`}
          data-closing={closing ? "" : undefined}
          aria-hidden={closing || undefined}
        >
          {notice.kind === "ai-edit" && SPARK}
          {text(notice)}
          {notice.kind === "ai-edit" && (
            <button type="button" className="btn" onClick={() => undo(id)}>
              Deshacer
            </button>
          )}
          {notice.kind === "ai-edit" && id === lastAiToastId && history.lastAiTurnCount > 1 && (
            <button type="button" className="btn pri" onClick={() => undoTurn(id)}>
              {`Deshacer turno (${history.lastAiTurnCount})`}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
