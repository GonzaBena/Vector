import { useDocSnapshot } from "../doc/store-context";
import { useCursor, useViewSnapshot } from "../view/view-state";

type Props = { /** The hub's port (the server always listens on 127.0.0.1). */ port: string };

const hhmm = (ms: number) => new Date(ms).toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit" });
/** `84,20` */
const mm2 = (n: number) => n.toFixed(2).replace(".", ",");
/** `297`, `148,5` (no trailing zeros) */
const mmShort = (n: number) => String(Math.round(n * 100) / 100).replace(".", ",");

/** Page size and color mode, pointer position, zoom, last autosave and server connection. */
export function StatusBar({ port }: Props) {
  const { document, connection, autosavedAt } = useDocSnapshot();
  const { zoom } = useViewSnapshot();
  const cursor = useCursor();
  const open = connection === "open";
  return (
    <footer className="statusbar">
      {document !== null && (
        <>
          <span>
            {mmShort(document.page.width)} × {mmShort(document.page.height)} mm · {document.colorMode.toUpperCase()}
          </span>
          {cursor !== null && (
            <span>
              X {mm2(cursor.x)} · Y {mm2(cursor.y)} mm
            </span>
          )}
          <span>{Math.round(zoom * 100)}%</span>
        </>
      )}
      <span className="spacer" />
      {autosavedAt !== null && <span>Autoguardado {hhmm(autosavedAt)}</span>}
      <span className={open ? "server" : "server offline"}>
        <span className="dot" style={{ background: open ? "var(--connected)" : "var(--offline)" }} />
        {open ? `Servidor 127.0.0.1:${port}` : "Sin conexión · reintentando"}
      </span>
    </footer>
  );
}
