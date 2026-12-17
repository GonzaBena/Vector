import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import { baseName, dirName, isTemplatePath, tildePath, type FileFlows } from "../actions/file";
import { formatShortcut } from "../actions/registry";
import type { CloudIndexEntry, CloudItemKind, CloudSyncState } from "../net/api";
import { PAGE_PRESETS } from "./page-presets";

type WelcomeTab = "recent" | "cloud" | "templates";

const TABS: readonly { id: WelcomeTab; label: string }[] = [
  { id: "recent", label: "Recientes" },
  { id: "cloud", label: "Mi Nube" },
  { id: "templates", label: "Plantillas" },
];

const QUICK_PRESETS = ["a4-l", "a4-p", "a3-l", "sq-200"] as const;

const STATUS_LABELS: Record<CloudSyncState, string> = {
  synced: "Sincronizado",
  pendingUpload: "Pendiente de subir",
  pendingDelete: "Pendiente de borrar",
  conflict: "Conflicto",
  remoteOnly: "Solo en la nube",
};

const fmtDims = (e: CloudIndexEntry) => `${Math.round(e.widthMm)}×${Math.round(e.heightMm)} mm · ${e.colorMode.toUpperCase()}`;

function PageGlyph({ width, height }: { width: number; height: number }) {
  const max = Math.max(width, height);
  const w = Math.max(6, Math.round((width / max) * 14));
  const h = Math.max(6, Math.round((height / max) * 14));
  const x = (16 - w) / 2;
  const y = (16 - h) / 2;
  return (
    <svg className="welcome-preset-icon" width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x={x} y={y} width={w} height={h} rx="1.5" stroke="currentColor" strokeWidth="1.35" />
    </svg>
  );
}

function FileGlyph({ template }: { template: boolean }) {
  return (
    <svg
      className={template ? "recent-icon is-tpl" : "recent-icon"}
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      aria-hidden="true"
    >
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
      <path d="M14 3v5h5" />
      {template && <path d="M9 14h6M9 17h4" />}
    </svg>
  );
}

/**
 * Welcome hub shown when no document is open: centered hero with logo, Nuevo/Abrir, quick page
 * presets, and a tabbed hub panel for Recientes (plus Mi Nube and Plantillas when Vector Cloud is on).
 */
export function EmptyState({ flows }: { flows: FileFlows }) {
  const { recent, home, cloud } = useSyncExternalStore(flows.subscribe, flows.getSnapshot);
  const cloudAvailable = flows.api.cloud !== undefined && cloud?.enabled === true;
  const online = cloud?.online ?? false;

  const [tab, setTab] = useState<WelcomeTab>("recent");
  const activeTab: WelcomeTab = cloudAvailable ? tab : "recent";

  const [projects, setProjects] = useState<CloudIndexEntry[]>([]);
  const [templates, setTemplates] = useState<CloudIndexEntry[]>([]);
  const [cloudLoading, setCloudLoading] = useState(false);
  const [cloudError, setCloudError] = useState<string | null>(null);
  const tabRefs = useRef<Record<WelcomeTab, HTMLButtonElement | null>>({ recent: null, cloud: null, templates: null });

  const loadCloud = useCallback(async () => {
    const api = flows.api.cloud;
    if (!api) return;
    setCloudLoading(true);
    setCloudError(null);
    try {
      const [p, t] = await Promise.all([api.listItems("project"), api.listItems("template")]);
      setProjects(p);
      setTemplates(t);
    } catch (e) {
      setCloudError(e instanceof Error ? e.message : String(e));
    } finally {
      setCloudLoading(false);
    }
  }, [flows]);

  useEffect(() => {
    if (!cloudAvailable) {
      setProjects([]);
      setTemplates([]);
      setCloudError(null);
      return;
    }
    void loadCloud();
  }, [cloudAvailable, cloud?.lastSyncAt, loadCloud]);

  const syncCloud = async () => {
    setCloudLoading(true);
    await flows.syncCloud();
    await loadCloud();
  };

  const openCloudItem = (item: CloudIndexEntry) => {
    if (!online && item.status === "remoteOnly") return;
    if (item.status === "conflict") {
      flows.show({ kind: "cloudConflict", item });
      return;
    }
    if (item.kind === "template") void flows.useCloudTemplate(item.id);
    else void flows.openCloudItem("project", item.id);
  };

  const onTabKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const idx = TABS.findIndex((t) => t.id === activeTab);
    let next = -1;
    if (e.key === "ArrowRight") next = (idx + 1) % TABS.length;
    else if (e.key === "ArrowLeft") next = (idx - 1 + TABS.length) % TABS.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = TABS.length - 1;
    if (next < 0) return;
    e.preventDefault();
    const id = TABS[next]!.id;
    setTab(id);
    tabRefs.current[id]?.focus();
  };

  const tabCount = (id: WelcomeTab): number => {
    if (id === "recent") return recent.length;
    if (id === "cloud") return projects.length;
    return templates.length;
  };

  return (
    <div className="empty-state welcome">
      <section className="welcome-hero" aria-label="Inicio">
        <div className="welcome-logo-wrap" aria-hidden="true">
          <img className="welcome-logo" src="./icon-192.png" width={88} height={88} alt="" />
        </div>
        <h1 className="empty-title">Abrí o creá un documento</h1>
        <p className="empty-sub">Diseño vectorial en mm con edición en vivo y plantillas</p>
        <div className="empty-actions">
          <button type="button" className="btn pri" onClick={() => flows.show({ kind: "new" })}>
            <span>Nuevo…</span>
            <kbd aria-hidden="true">{formatShortcut("Ctrl+N")}</kbd>
          </button>
          <button type="button" className="btn" onClick={() => flows.show({ kind: "open" })}>
            <span>Abrir…</span>
            <kbd aria-hidden="true">{formatShortcut("Ctrl+O")}</kbd>
          </button>
        </div>
        <div className="welcome-presets" role="group" aria-label="Empezar rápido">
          <span className="welcome-presets-label">Empezar rápido</span>
          <div className="welcome-presets-list">
            {QUICK_PRESETS.map((id) => {
              const p = PAGE_PRESETS.find((x) => x.id === id);
              if (!p) return null;
              const shortLabel = p.label.split(" (")[0]!;
              return (
                <button
                  key={p.id}
                  type="button"
                  className="welcome-preset"
                  title={`${p.label} mm`}
                  onClick={() => flows.show({ kind: "new", preset: p.id })}
                >
                  <PageGlyph width={p.width} height={p.height} />
                  <span>{shortLabel}</span>
                  <small aria-hidden="true">
                    {Math.round(p.width)}×{Math.round(p.height)}
                  </small>
                </button>
              );
            })}
          </div>
        </div>
      </section>

      <section className="welcome-panel" aria-label="Biblioteca de documentos">
        <div className="welcome-panel-head">
          {cloudAvailable ? (
            <div className="welcome-tabs" role="tablist" aria-label="Documentos" onKeyDown={onTabKeyDown}>
              {TABS.map((t) => {
                const selected = activeTab === t.id;
                const count = tabCount(t.id);
                return (
                  <button
                    key={t.id}
                    ref={(el) => {
                      tabRefs.current[t.id] = el;
                    }}
                    id={`welcome-tab-${t.id}`}
                    type="button"
                    role="tab"
                    className="welcome-tab"
                    aria-selected={selected}
                    tabIndex={selected ? 0 : -1}
                    onClick={() => setTab(t.id)}
                  >
                    <span>{t.label}</span>
                    {count > 0 && <span className="welcome-tab-count">{count}</span>}
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="welcome-panel-title">
              <span className="empty-caption">Recientes</span>
              {recent.length > 0 && <span className="welcome-tab-count">{recent.length}</span>}
            </div>
          )}

          {cloudAvailable && activeTab !== "recent" && (
            <button
              type="button"
              className="btn welcome-sync-btn"
              disabled={cloudLoading}
              onClick={() => void syncCloud()}
            >
              {cloudLoading ? "Sincronizando…" : "Sincronizar"}
            </button>
          )}
        </div>

        <div
          className="welcome-panel-body"
          role={cloudAvailable ? "tabpanel" : undefined}
          aria-labelledby={cloudAvailable ? `welcome-tab-${activeTab}` : undefined}
        >
          {activeTab === "recent" && (
            recent.length > 0 ? (
              <ul className="recent" aria-label="Recientes">
                {recent.map((p) => {
                  const name = baseName(p);
                  const tpl = isTemplatePath(p);
                  return (
                    <li key={p} className="recent-row">
                      <button type="button" className="recent-item" onClick={() => void flows.openRecent(p)}>
                        <FileGlyph template={tpl} />
                        <span className="recent-meta">
                          <span className="recent-name-row">
                            <span className="recent-name">{name}</span>
                            {tpl && <span className="tag">plantilla</span>}
                          </span>
                          <span className="recent-dir">{tildePath(dirName(p), home)}</span>
                        </span>
                      </button>
                      <button
                        type="button"
                        className="recent-remove"
                        aria-label="Quitar de recientes"
                        title="Quitar de recientes"
                        onClick={() => flows.removeRecent(p)}
                      >
                        ×
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <div className="welcome-empty">
                <div className="welcome-empty-title">Todavía no abriste documentos recientes</div>
                <div className="welcome-empty-hint">
                  Creá uno nuevo, abrí un archivo <code>.vct</code> o elegí un formato rápido arriba.
                </div>
              </div>
            )
          )}

          {activeTab === "cloud" && (
            <WelcomeCloudGrid
              flows={flows}
              kind="project"
              items={projects}
              loading={cloudLoading}
              error={cloudError}
              online={online}
              onActivate={openCloudItem}
            />
          )}

          {activeTab === "templates" && (
            <WelcomeCloudGrid
              flows={flows}
              kind="template"
              items={templates}
              loading={cloudLoading}
              error={cloudError}
              online={online}
              onActivate={openCloudItem}
              onEditTemplate={(item) => void flows.openCloudItem("template", item.id)}
            />
          )}
        </div>
      </section>
    </div>
  );
}

function WelcomeCloudGrid({
  flows,
  kind,
  items,
  loading,
  error,
  online,
  onActivate,
  onEditTemplate,
}: {
  flows: FileFlows;
  kind: CloudItemKind;
  items: readonly CloudIndexEntry[];
  loading: boolean;
  error: string | null;
  online: boolean;
  onActivate(item: CloudIndexEntry): void;
  onEditTemplate?(item: CloudIndexEntry): void;
}) {
  const cloud = flows.api.cloud;
  if (loading && items.length === 0) {
    return <div className="welcome-empty">Cargando…</div>;
  }
  if (error !== null) {
    return (
      <div role="alert" className="browser-error">
        {error}
      </div>
    );
  }
  if (items.length === 0) {
    return (
      <div className="welcome-empty">
        <div className="welcome-empty-title">
          {kind === "template" ? "Todavía no hay plantillas globales" : "Todavía no hay proyectos en Mi Nube"}
        </div>
        <div className="welcome-empty-hint">
          {kind === "template"
            ? "Guardá cualquier documento con Archivo › Guardar como plantilla… para tenerlo disponible en todos tus equipos."
            : "Creá un documento en Mi Nube o guardá uno existente desde Archivo › Guardar como…"}
        </div>
      </div>
    );
  }

  return (
    <div
      className="welcome-cloud-grid"
      role="list"
      aria-label={kind === "template" ? "Plantillas globales" : "Proyectos en la nube"}
    >
      {items.map((item) => {
        const unavailable = !online && item.status === "remoteOnly";
        const preview =
          item.hasPreview && cloud !== undefined && !unavailable
            ? cloud.previewUrl(kind, item.id, item.localHash ?? item.serverHash)
            : null;
        return (
          <div
            key={item.id}
            role="listitem"
            className={`welcome-cloud-card${unavailable ? " offline-only" : ""}`}
          >
            <button
              type="button"
              className="welcome-cloud-main"
              disabled={unavailable}
              title={item.id}
              onClick={() => onActivate(item)}
            >
              <div className="welcome-cloud-thumb">
                {preview !== null ? (
                  <img src={preview} alt="" loading="lazy" />
                ) : (
                  <span className="cloud-thumb-ph">{kind === "template" ? ".vctt" : ".vct"}</span>
                )}
              </div>
              <div className="welcome-cloud-body">
                <div className="cloud-card-title">{item.name}</div>
                {item.folder !== "" && <div className="cloud-card-sub">{item.folder}/</div>}
                <div className="cloud-card-meta">{fmtDims(item)}</div>
                <div className="cloud-card-badges">
                  <span className={`badge cloud-st-${item.status}`}>
                    {unavailable ? "Sin caché (offline)" : STATUS_LABELS[item.status]}
                  </span>
                </div>
              </div>
            </button>
            {kind === "template" && onEditTemplate && !unavailable && item.status !== "conflict" && (
              <button
                type="button"
                className="welcome-cloud-edit"
                aria-label={`Editar plantilla ${item.name}`}
                title="Abrir plantilla para editar"
                onClick={() => onEditTemplate(item)}
              >
                Editar
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}
