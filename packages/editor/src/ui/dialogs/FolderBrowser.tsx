import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { joinPath, type FileFlows } from "../../actions/file";
import { ApiError, type DirEntry, type DirListing, type FileKind } from "../../net/api";
import { formatBytes } from "../Toasts";

/** `hoy 12:41`, `ayer 18:03`, `10 dic` (`10 dic 2025` another year). */
export function formatWhen(ms: number, now = new Date()): string {
  const d = new Date(ms);
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((day(now) - day(d)) / 86_400_000);
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  if (days === 0) return `hoy ${hm}`;
  if (days === 1) return `ayer ${hm}`;
  const month = new Intl.DateTimeFormat("es", { month: "short" }).format(d).replace(".", "");
  return d.getFullYear() === now.getFullYear() ? `${d.getDate()} ${month}` : `${d.getDate()} ${month} ${d.getFullYear()}`;
}

export type Folder = {
  /** The kinds of file listed besides folders. */
  kinds: readonly FileKind[];
  /** The kinds the current `listing` was asked for (differs from `kinds` while a new listing is on its way). */
  listedKinds: string | null;
  listing: DirListing | null;
  error: string | null;
  go(dir?: string): void;
};

/**
 * A folder of the server's disk, listed through `/api/fs/list`. Starts at `start`, else the last
 * folder listed, else the home folder (also when the starting folder can't be read). Every folder
 * listed becomes the last one (`vector.lastDir`).
 */
export function useFolder(
  flows: FileFlows,
  start?: string,
  opts: { kinds?: readonly FileKind[]; remember?: (dir: string) => void } = {},
): Folder {
  const kinds = opts.kinds ?? DEFAULT_KINDS;
  // The latest kinds and `remember` (kinds may change while the dialog is up: Exportar's format).
  const latest = useRef({ kinds, remember: opts.remember });
  latest.current = { kinds, remember: opts.remember };
  const [listing, setListing] = useState<DirListing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [listedKinds, setListedKinds] = useState<string | null>(null);
  const live = useRef(true);
  /** The last listing asked for: an earlier one that arrives after it is outdated. */
  const asked = useRef(0);
  const go = useCallback(
    (dir?: string, fallback = false) => {
      const { kinds: want, remember } = latest.current;
      const request = ++asked.current;
      (want === DEFAULT_KINDS ? flows.api.listDir(dir) : flows.api.listDir(dir, want)).then(
        (l) => {
          if (!live.current || request !== asked.current) return;
          setListing(l);
          setListedKinds(want.join(","));
          setError(null);
          (remember ?? ((d: string) => flows.rememberDir(d)))(l.dir);
        },
        (e: unknown) => {
          if (!live.current || request !== asked.current) return;
          if (fallback && dir !== undefined) return go(undefined);
          const code = e instanceof ApiError ? e.code : "";
          setError(code === "FILE_NOT_FOUND" ? "No se encontró esa carpeta" : code === "INVALID_PATH" ? "Escribí una ruta absoluta" : "No se pudo leer la carpeta");
        },
      );
    },
    [flows],
  );
  useEffect(() => {
    live.current = true;
    go(start ?? flows.lastDir, true);
    return () => {
      live.current = false;
    };
    // Only the first folder: later ones come from `go`.
  }, []);
  // Other kinds list the same folder again.
  const kindsKey = kinds.join(",");
  const shown = useRef(kindsKey);
  const here = useRef<string | undefined>(undefined);
  here.current = listing?.dir;
  useEffect(() => {
    if (shown.current === kindsKey) return;
    shown.current = kindsKey;
    go(here.current);
  }, [kindsKey, go]);
  return { kinds, listedKinds, listing, error, go: (dir?: string) => go(dir) };
}

const DEFAULT_KINDS: readonly FileKind[] = ["vct", "vctt"];

const KIND_WORDS: Record<FileKind, string> = { vct: ".vct", vctt: ".vctt", image: "imágenes", pdf: "PDF", svg: ".svg" };

type Props = {
  folder: Folder;
  /** The selected entry's name. */
  selected: string | null;
  onSelect(entry: DirEntry): void;
  /** Double click (or Enter in the list) on a `.vct`. Folders are entered. */
  onActivate?(entry: DirEntry): void;
  label?: string;
};

/** The path field, the up button and the list of folders and `.vct` files (as in *Abrir documento*). */
export function FolderBrowser({ folder, selected, onSelect, onActivate, label = "Carpeta" }: Props) {
  const { listing, error, go } = folder;
  const [text, setText] = useState(listing?.dir ?? "");
  /** The path was typed and not entered yet: a listing that arrives meanwhile must not replace it. */
  const typing = useRef(false);
  useEffect(() => {
    if (listing && !typing.current) setText(listing.dir);
  }, [listing]);
  const move = (dir: string) => {
    typing.current = false;
    go(dir);
  };

  const activate = (e: DirEntry) => {
    if (e.kind === "dir") move(joinPath(listing!.dir, e.name));
    else onActivate?.(e);
  };

  const onListKey = (ev: KeyboardEvent<HTMLUListElement>) => {
    const entries = listing?.entries ?? [];
    if (entries.length === 0) return;
    const i = entries.findIndex((x) => x.name === selected);
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      ev.preventDefault();
      const next = ev.key === "ArrowDown" ? Math.min(entries.length - 1, i + 1) : Math.max(0, i - 1);
      onSelect(entries[next]!);
    } else if (ev.key === "Enter" && i >= 0 && entries[i]!.kind === "dir") {
      ev.preventDefault();
      ev.stopPropagation();
      activate(entries[i]!);
    } else if (ev.key === "Backspace" && listing?.parent) {
      ev.preventDefault();
      move(listing.parent);
    }
  };

  return (
    <div className="browser">
      <div className="browser-path">
        <button
          type="button"
          className="btn"
          aria-label="Subir una carpeta"
          disabled={!listing?.parent}
          onClick={() => listing?.parent && move(listing.parent)}
        >
          ↑
        </button>
        <input
          className="vin"
          aria-label={label}
          value={text}
          spellCheck={false}
          onChange={(e) => {
            typing.current = true;
            setText(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            e.preventDefault();
            e.stopPropagation();
            move(text.trim());
          }}
        />
      </div>
      {error && (
        <div role="alert" className="browser-error">
          {error}
        </div>
      )}
      <ul className="files" role="listbox" aria-label="Archivos" tabIndex={0} onKeyDown={onListKey}>
        {listing?.entries.length === 0 && (
          <li className="files-empty">{`No hay carpetas ni archivos ${folder.kinds.map((k) => KIND_WORDS[k]).join(" ni ")}`}</li>
        )}
        {listing?.entries.map((e) => (
          <li
            key={e.name}
            role="option"
            aria-selected={e.name === selected}
            className="file-row"
            onClick={() => onSelect(e)}
            onDoubleClick={() => activate(e)}
          >
            <span className="file-icon">{e.kind === "dir" ? "▸" : ""}</span>
            <span className="file-name">
              <span>{e.name}</span>
              {e.kind === "vctt" && <span className="badge">plantilla</span>}
              {(e.mcpActive || e.openedBy === "mcp") && (
                <span className="badge claude">
                  {e.mcpClient ? `en uso por ${e.mcpClient} (MCP)` : "en uso por IA (MCP)"}
                </span>
              )}
              {!e.mcpActive && e.openedBy === "editor" && <span className="badge">abierto</span>}
            </span>
            <span className="file-meta">{e.kind === "dir" ? "carpeta" : formatWhen(e.mtimeMs)}</span>
            <span className="file-meta">{e.kind === "dir" ? "" : formatBytes(e.size)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
