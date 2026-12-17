import { useEffect, useState } from "react";
import type { FileFlows } from "../../actions/file";
import { formatShortcut, MENUS, type ActionRegistry } from "../../actions/registry";
import { useViewSnapshot } from "../../view/view-state";
import { formatLength } from "../fields";
import { Dialog } from "./Dialog";

const closeButton = (flows: FileFlows) => (
  <button type="button" className="btn pri" data-autofocus onClick={() => flows.dismiss()}>
    Cerrar
  </button>
);

/** Ayuda › Atajos de teclado: every action with a shortcut, by menu, then the tools' letters. */
export function ShortcutsDialog({ flows, registry }: { flows: FileFlows; registry: ActionRegistry }) {
  const { prefs } = useViewSnapshot();
  const extra: [string, string][] = [
    ["Mano temporal", "espacio sostenido"],
    [`Mover ${formatLength(prefs.nudgeMm)} mm / ${formatLength(prefs.nudgeShiftMm)} mm`, "flechas / Shift+flechas"],
    ["Desplazar lienzo", "RePág / AvPág, Alt+flechas (o flechas sin selección)"],
    ["Desplazar horizontal", "Shift+RePág / Shift+AvPág"],
  ];
  const groups = MENUS.map((m) => ({
    label: m.label,
    actions: registry.list(m.id).filter((a) => a.shortcut !== undefined),
  })).filter((g) => g.actions.length > 0);
  const tools = registry
    .all()
    .filter(
      (a) =>
        a.menu === undefined &&
        a.shortcut !== undefined &&
        !a.id.startsWith("edit.nudge.") &&
        !a.id.startsWith("view.pan."),
    );
  const row = (key: string, label: string, shortcut: string, later?: boolean) => (
    <tr key={key}>
      <td>
        {label}
        {later && <span className="tag">3c</span>}
      </td>
      <td>
        <kbd>{formatShortcut(shortcut).replaceAll(", ", " o ")}</kbd>
      </td>
    </tr>
  );
  return (
    <Dialog title="Atajos de teclado" className="wide" onCancel={() => flows.dismiss()} onDefault={() => flows.dismiss()} footer={closeButton(flows)}>
      <div className="shortcuts">
        {groups.map((g) => (
          <table key={g.label}>
            <caption>{g.label}</caption>
            <tbody>{g.actions.map((a) => row(a.id, a.label, a.shortcut!, a.later))}</tbody>
          </table>
        ))}
        <table>
          <caption>Herramientas</caption>
          <tbody>
            {tools.map((a) => row(a.id, a.label, a.shortcut!, a.later))}
            {extra.map(([label, keys]) => row(label, label, keys))}
          </tbody>
        </table>
      </div>
      <div className="hint">Los atajos de una sola letra no se disparan mientras escribís en un campo.</div>
    </Dialog>
  );
}

/** Ayuda › Acerca de Vector: the server's version (`/health`). */
export function AboutDialog({ flows }: { flows: FileFlows }) {
  const [version, setVersion] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    flows.api.health().then(
      (h) => live && setVersion(h.version),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [flows]);
  return (
    <Dialog title="Acerca de Vector" onCancel={() => flows.dismiss()} onDefault={() => flows.dismiss()} footer={closeButton(flows)}>
      <p>Vector: editor vectorial para las cajas, con colaboración de IA en vivo por MCP.</p>
      <p>{failed ? "No se pudo consultar la versión del servidor." : `Versión del servidor: ${version ?? "…"}`}</p>
    </Dialog>
  );
}
