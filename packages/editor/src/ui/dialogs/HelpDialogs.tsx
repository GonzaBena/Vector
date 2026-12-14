import { useEffect, useState } from "react";
import type { FileFlows } from "../../actions/file";
import { MENUS, type ActionRegistry } from "../../actions/registry";
import { Dialog } from "./Dialog";

const closeButton = (flows: FileFlows) => (
  <button type="button" className="btn pri" data-autofocus onClick={() => flows.dismiss()}>
    Cerrar
  </button>
);

/** Shortcuts that are not actions of the registry. */
const EXTRA: [string, string][] = [
  ["Mano temporal", "espacio sostenido"],
  ["Mover 0,5 mm / 5 mm", "flechas / Shift+flechas"],
];

/** Ayuda › Atajos de teclado: every action with a shortcut, by menu, then the tools' letters. */
export function ShortcutsDialog({ flows, registry }: { flows: FileFlows; registry: ActionRegistry }) {
  const groups = MENUS.map((m) => ({
    label: m.label,
    actions: registry.list(m.id).filter((a) => a.shortcut !== undefined),
  })).filter((g) => g.actions.length > 0);
  const tools = registry.all().filter((a) => a.menu === undefined && a.shortcut !== undefined);
  const row = (key: string, label: string, shortcut: string, plan3b?: boolean) => (
    <tr key={key}>
      <td>
        {label}
        {plan3b && <span className="tag">3b</span>}
      </td>
      <td>
        <kbd>{shortcut.replaceAll(", ", " o ")}</kbd>
      </td>
    </tr>
  );
  return (
    <Dialog title="Atajos de teclado" className="wide" onCancel={() => flows.dismiss()} onDefault={() => flows.dismiss()} footer={closeButton(flows)}>
      <div className="shortcuts">
        {groups.map((g) => (
          <table key={g.label}>
            <caption>{g.label}</caption>
            <tbody>{g.actions.map((a) => row(a.id, a.label, a.shortcut!, a.plan3b))}</tbody>
          </table>
        ))}
        <table>
          <caption>Herramientas</caption>
          <tbody>
            {tools.map((a) => row(a.id, a.label, a.shortcut!, a.plan3b))}
            {EXTRA.map(([label, keys]) => row(label, label, keys))}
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
      <p>Vector: editor vectorial para las cajas, con Claude como colaborador por MCP.</p>
      <p>{failed ? "No se pudo consultar la versión del servidor." : `Versión del servidor: ${version ?? "…"}`}</p>
    </Dialog>
  );
}
