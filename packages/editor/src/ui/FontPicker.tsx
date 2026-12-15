import { useEffect, useRef, useState } from "react";

type Props = {
  /** The family shown; null when the selected texts differ ("mixto"). */
  value: string | null;
  /** Families embedded in the document, then those of the system. */
  embedded: readonly string[];
  system: readonly string[];
  onPick(family: string): void;
};

/** The current font family; its button opens a searchable list, the document's own families first. */
export function FontPicker({ value, embedded, system, onPick }: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const root = useRef<HTMLDivElement>(null);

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
  const close = () => {
    setOpen(false);
    setQuery("");
  };

  return (
    <div className="font-picker" ref={root}>
      <button type="button" className="vin font-current" aria-label="Fuente" aria-haspopup="listbox" aria-expanded={open}
        onClick={() => setOpen(!open)}>
        {value ?? "mixto"}
      </button>
      {open && (
        <div className="font-pop">
          <input className="vin" aria-label="Buscar fuente" autoFocus value={query} onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                close();
              } else if (e.key === "Enter" && families[0] !== undefined) {
                e.preventDefault();
                onPick(families[0]);
                close();
              }
            }} />
          <ul role="listbox" aria-label="Fuentes">
            {families.map((f) => (
              <li key={f} role="option" aria-selected={f === value} tabIndex={-1}
                className={embedded.includes(f) ? "embedded" : undefined}
                onClick={() => {
                  onPick(f);
                  close();
                }}>
                {f}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
