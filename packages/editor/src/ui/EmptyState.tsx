import { useSyncExternalStore } from "react";
import { baseName, dirName, tildePath, type FileFlows } from "../actions/file";

/** The canvas without a document: Nuevo, Abrir and the recent documents. */
export function EmptyState({ flows }: { flows: FileFlows }) {
  const { recent, home } = useSyncExternalStore(flows.subscribe, flows.getSnapshot);
  return (
    <div className="empty-state">
      <div className="empty-title">Abrí o creá un documento</div>
      <div className="empty-actions">
        <button type="button" className="btn pri" onClick={() => flows.show({ kind: "new" })}>
          Nuevo…
        </button>
        <button type="button" className="btn" onClick={() => flows.show({ kind: "open" })}>
          Abrir…
        </button>
      </div>
      {recent.length > 0 && (
        <>
          <div className="empty-caption">RECIENTES</div>
          <ul className="recent" aria-label="Recientes">
            {recent.map((p) => (
              <li key={p}>
                <button type="button" className="recent-item" onClick={() => void flows.openRecent(p)}>
                  <span>{baseName(p)}</span>
                  <span className="recent-dir">{tildePath(dirName(p), home)}</span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
