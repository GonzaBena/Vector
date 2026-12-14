/** Layers and their objects (sample content of the design until Task 11 connects it). */
export function LayersPanel() {
  return (
    <>
      <div className="layers-head">
        <span className="prop-title">Capas</span>
        <button type="button" className="btn">
          + Capa
        </button>
      </div>
      <ul className="layers">
        <li className="layer-row layer">
          <span className="twisty">▾</span>
          <span className="name">Arte</span>
          <svg role="img" aria-label="Visible" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#9a9ea8" strokeWidth="2">
            <path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z" />
            <circle cx="12" cy="12" r="3" />
          </svg>
        </li>
        <li className="layer-row child">
          <span className="name">badge-numero</span>
          <span className="meta">grupo</span>
        </li>
        <li className="layer-row child">
          <span className="name">nombre</span>
          <span className="meta">texto</span>
        </li>
        <li className="layer-row child">
          <span className="name">foto-frente</span>
          <span className="meta">recorte</span>
        </li>
        <li className="layer-row child selected">
          <span className="name">fondo-frente</span>
          <span className="meta">rect</span>
        </li>
        <li className="layer-row layer">
          <span className="twisty">▸</span>
          <span className="name">Troquel</span>
          <span className="meta">5</span>
        </li>
        <li className="layer-row dim">
          <span>▸</span>
          <span className="name">Referencia · plantilla.pdf</span>
          <span>bloqueada · 50%</span>
        </li>
      </ul>
    </>
  );
}
