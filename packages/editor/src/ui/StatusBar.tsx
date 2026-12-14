/** Page size, pointer position, autosave and server connection (sample content until Task 6/7). */
export function StatusBar() {
  return (
    <footer className="statusbar">
      <span>297 × 210 mm · CMYK</span>
      <span>X 84,20 · Y 112,75 mm</span>
      <span className="spacer" />
      <span>Autoguardado 12:41</span>
      <span className="server">
        <span className="dot" style={{ background: "var(--connected)" }} />
        Servidor 127.0.0.1:7431
      </span>
    </footer>
  );
}
