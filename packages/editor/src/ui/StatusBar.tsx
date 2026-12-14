import { useDocSnapshot } from "../doc/store-context";

type Props = { /** The hub's port (the server always listens on 127.0.0.1). */ port: string };

const hhmm = (ms: number) => new Date(ms).toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit" });

/** Page size, pointer position (sample content until Task 7), last autosave and server connection. */
export function StatusBar({ port }: Props) {
  const { connection, autosavedAt } = useDocSnapshot();
  const open = connection === "open";
  return (
    <footer className="statusbar">
      <span>297 × 210 mm · CMYK</span>
      <span>X 84,20 · Y 112,75 mm</span>
      <span className="spacer" />
      {autosavedAt !== null && <span>Autoguardado {hhmm(autosavedAt)}</span>}
      <span className={open ? "server" : "server offline"}>
        <span className="dot" style={{ background: open ? "var(--connected)" : "var(--offline)" }} />
        {open ? `Servidor 127.0.0.1:${port}` : "Sin conexión · reintentando"}
      </span>
    </footer>
  );
}
