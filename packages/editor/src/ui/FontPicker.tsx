import { useEffect, useId, useRef, useState } from "react";
import { useAnimatedOpen } from "./motion";

type Props = {
  /** The family shown; null when the selected texts differ ("mixto"). */
  value: string | null;
  /** Families embedded in the document, then those of the system. */
  embedded: readonly string[];
  system: readonly string[];
  onPick(family: string): void;
  /** Uploads a user `.ttf`/`.otf` file, refreshes the list and applies the uploaded family. */
  onUpload?(file: File): Promise<void>;
};

/** The current font family; its button opens a searchable, keyboard-navigable list with user font upload. */
export function FontPicker({ value, embedded, system, onPick, onUpload }: Props) {
  const [open, setOpen] = useState(false);
  const pop = useAnimatedOpen(open);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const listboxId = useId();

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);

  const q = query.trim().toLowerCase();
  const families = [...embedded, ...system.filter((f) => !embedded.includes(f))].filter((f) => f.toLowerCase().includes(q));
  const clampedActive = families.length === 0 ? -1 : Math.max(0, Math.min(activeIndex, families.length - 1));
  const activeId = clampedActive >= 0 ? `${listboxId}-opt-${clampedActive}` : undefined;

  useEffect(() => {
    if (!open || clampedActive < 0) return;
    const item = listRef.current?.children[clampedActive] as HTMLElement | undefined;
    item?.scrollIntoView?.({ block: "nearest" });
  }, [open, clampedActive]);

  const close = (refocus = false) => {
    setOpen(false);
    setQuery("");
    setActiveIndex(0);
    setUploadError(null);
    if (refocus) triggerRef.current?.focus();
  };

  const handleFile = async (file: File | undefined) => {
    if (!file || !onUpload || uploading) return;
    setUploading(true);
    setUploadError(null);
    try {
      await onUpload(file);
      close();
    } catch (e) {
      setUploadError(e instanceof Error ? e.message : "No se pudo cargar la fuente");
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  return (
    <div className="font-picker" ref={root}>
      <button
        ref={triggerRef}
        type="button"
        className="vin font-current"
        aria-label="Fuente"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => {
          if (open) close();
          else {
            setActiveIndex(0);
            setUploadError(null);
            setOpen(true);
          }
        }}
      >
        {value ?? "mixto"}
      </button>
      {pop.mounted && (
        <div
          ref={pop.ref}
          className="font-pop"
          data-closing={pop.closing ? "" : undefined}
          aria-hidden={pop.closing || undefined}
          inert={pop.closing || undefined}
        >
          <input
            className="vin"
            aria-label="Buscar fuente"
            aria-controls={listboxId}
            aria-activedescendant={activeId}
            autoFocus
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                close(true);
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                if (families.length > 0) setActiveIndex((i) => Math.min(families.length - 1, i + 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                if (families.length > 0) setActiveIndex((i) => Math.max(0, i - 1));
              } else if (e.key === "Home") {
                e.preventDefault();
                if (families.length > 0) setActiveIndex(0);
              } else if (e.key === "End") {
                e.preventDefault();
                if (families.length > 0) setActiveIndex(families.length - 1);
              } else if (e.key === "Enter" && clampedActive >= 0 && families[clampedActive] !== undefined) {
                e.preventDefault();
                onPick(families[clampedActive]!);
                close(true);
              }
            }}
          />
          <ul ref={listRef} id={listboxId} role="listbox" aria-label="Fuentes">
            {families.map((f, i) => {
              const cls = [embedded.includes(f) && "embedded", i === clampedActive && "active"].filter(Boolean).join(" ") || undefined;
              return (
                <li
                  key={f}
                  id={`${listboxId}-opt-${i}`}
                  role="option"
                  aria-selected={f === value}
                  tabIndex={-1}
                  className={cls}
                  onMouseEnter={() => setActiveIndex(i)}
                  onClick={() => {
                    onPick(f);
                    close();
                  }}
                >
                  {f}
                </li>
              );
            })}
          </ul>
          {onUpload !== undefined && (
            <div className="font-upload-wrap">
              <input
                ref={fileRef}
                type="file"
                accept=".ttf,.otf"
                aria-label="Archivo de fuente"
                className="sr-only"
                onChange={(e) => void handleFile(e.target.files?.[0])}
              />
              <button
                type="button"
                className="btn font-upload"
                disabled={uploading}
                onClick={() => fileRef.current?.click()}
              >
                {uploading ? "Cargando fuente…" : "Cargar fuente (.ttf / .otf)…"}
              </button>
              {uploadError !== null && (
                <div role="alert" className="field-error">
                  {uploadError}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
