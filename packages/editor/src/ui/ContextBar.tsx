/** The selection's name and geometry (sample content until Task 10 connects it). */
export function ContextBar() {
  const field = (label: string, value: string, width: number) => (
    <label>
      {label} <input className="vin" style={{ width }} defaultValue={value} />
    </label>
  );
  return (
    <div className="contextbar">
      <span className="what">Rectángulo «fondo-frente»</span>
      {field("X", "70,00 mm", 70)}
      {field("Y", "50,00 mm", 70)}
      {field("An", "70,00 mm", 70)}
      {field("Al", "110,00 mm", 70)}
      {field("Rot", "0°", 54)}
      <span style={{ flex: 1 }} />
      <span>Ajustar a: objetos · página</span>
    </div>
  );
}
