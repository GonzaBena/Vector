/** Properties of the selection (sample content of the design until Task 10 connects it). */
export function PropertiesPanel() {
  return (
    <div className="props">
      <div className="prop-group">
        <div className="prop-title">Radio de esquinas</div>
        <div className="radii">
          <input className="vin" aria-label="Superior izquierda" defaultValue="0" />
          <input className="vin" aria-label="Superior derecha" defaultValue="0" />
          <input className="vin" aria-label="Inferior derecha" defaultValue="0" />
          <input className="vin" aria-label="Inferior izquierda" defaultValue="0" />
          <button type="button" className="btn" aria-label="Vincular las cuatro">
            ∞
          </button>
        </div>
      </div>
      <div className="prop-group">
        <div className="prop-title">Relleno</div>
        <div className="color-row">
          <span className="chip" style={{ background: "#f2530f" }} />
          <div className="cmyk">
            <input className="vin" aria-label="C" defaultValue="C 0" />
            <input className="vin" aria-label="M" defaultValue="M 80" />
            <input className="vin" aria-label="Y" defaultValue="Y 95" />
            <input className="vin" aria-label="K" defaultValue="K 0" />
          </div>
        </div>
      </div>
      <div className="prop-group">
        <div className="prop-title">Trazo</div>
        <div className="color-row">
          <span
            className="chip"
            style={{ background: "linear-gradient(135deg,#1a1b1f 46%,#e05555 48%,#e05555 52%,#1a1b1f 54%)" }}
          />
          <input className="vin" aria-label="Grosor" defaultValue="0,25 mm" style={{ width: 80 }} />
          <input className="vin" aria-label="Extremo" defaultValue="Recto" style={{ width: 70 }} />
          <input className="vin" aria-label="Unión" defaultValue="Inglete" style={{ flex: 1 }} />
        </div>
      </div>
      <label className="opacity">
        Opacidad <input type="range" defaultValue={100} /> <span>100%</span>
      </label>
    </div>
  );
}
