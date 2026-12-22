import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { tildePath, type FileFlows } from "../../actions/file";
import { formatShortcut } from "../../actions/registry";
import type { AgentMcpStatus, CustomMcpConfigStatus, DetectedAgent } from "../../net/api";
import { AGENT_FONT_PRESETS, DEFAULT_PREFS, inferKnownMcpAgent, type CustomAgentProfile } from "../../view/preferences";
import type { ViewState } from "../../view/view-state";
import { Field } from "../Field";
import { formatLength, parseLength, type NumberKind } from "../fields";
import { Dialog } from "./Dialog";

type Props = { flows: FileFlows; view: ViewState; initialTab?: "editor" | "agent" };

const mmKind = (min: number, max: number): NumberKind => ({
  allowed: /[0-9., a-z"]/i,
  parse: (t) => {
    const n = parseLength(t, min);
    return n !== null && n <= max ? n : null;
  },
  format: formatLength,
  unit: "mm",
  min,
  max,
});

const NUDGE_KIND = mmKind(0.01, 100);
const SHIFT_KIND = mmKind(0.01, 500);
const GRID_KIND = mmKind(0.5, 100);
const MAJOR_KIND: NumberKind = {
  allowed: /[0-9]/,
  parse: (t) => {
    const n = Number(t.trim());
    return Number.isInteger(n) && n >= 2 && n <= 20 ? n : null;
  },
  format: (n) => String(Math.round(n)),
  unit: "celdas",
  min: 2,
  max: 20,
};

const FONT_SIZE_KIND: NumberKind = {
  allowed: /[0-9]/,
  parse: (t) => {
    const n = Number(t.trim());
    return Number.isInteger(n) && n >= 10 && n <= 24 ? n : null;
  },
  format: (n) => String(Math.round(n)),
  unit: "px",
  min: 10,
  max: 24,
};

const LINE_HEIGHT_KIND: NumberKind = {
  allowed: /[0-9.,]/,
  parse: (t) => {
    const n = Number(t.trim().replace(",", "."));
    return Number.isFinite(n) && n >= 1.0 && n <= 2.0 ? Math.round(n * 100) / 100 : null;
  },
  format: (n) => String(Math.round(n * 100) / 100),
  min: 1.0,
  max: 2.0,
};

function makeCustomAgentId(name: string, existing: readonly CustomAgentProfile[]): string {
  const slug = name
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24);
  const base = `custom-${slug || "agente"}`;
  const used = new Set(existing.map((a) => a.id));
  if (!used.has(base)) return base;
  for (let i = 2; i < 1000; i++) {
    const candidate = `${base}-${i}`;
    if (!used.has(candidate)) return candidate;
  }
  return `${base}-${Date.now()}`;
}

/** Live proportional SVG preview of the grid subdivision and arrow nudge steps. */
function GridNudgePreview({
  gridMm,
  majorEvery,
  nudgeMm,
  nudgeShiftMm,
}: {
  gridMm: number;
  majorEvery: number;
  nudgeMm: number;
  nudgeShiftMm: number;
}) {
  // Choose a pleasant pixels-per-mm scale so cells stay clearly visible across the 0.5–100 mm range.
  const cellPx = Math.max(8, Math.min(28, 120 / Math.max(4, Math.min(16, majorEvery * 2))));
  const majorPx = cellPx * Math.max(2, majorEvery);
  const pxPerMm = cellPx / Math.max(0.5, gridMm);
  const nudgePx = Math.max(5, Math.min(54, nudgeMm * pxPerMm));
  const shiftPx = Math.max(nudgePx + 12, Math.min(110, nudgeShiftMm * pxPerMm));

  return (
    <div className="prefs-grid-preview" aria-hidden="true">
      <svg className="prefs-grid-svg" viewBox="0 0 420 116" preserveAspectRatio="xMidYMid slice">
        <defs>
          <pattern id="prefs-minor-grid" width={cellPx} height={cellPx} patternUnits="userSpaceOnUse">
            <path d={`M ${cellPx} 0 L 0 0 0 ${cellPx}`} fill="none" stroke="rgba(255,255,255,0.055)" strokeWidth="1" />
          </pattern>
          <pattern id="prefs-major-grid" width={majorPx} height={majorPx} patternUnits="userSpaceOnUse">
            <rect width={majorPx} height={majorPx} fill="url(#prefs-minor-grid)" />
            <path d={`M ${majorPx} 0 L 0 0 0 ${majorPx}`} fill="none" stroke="rgba(76,141,255,0.22)" strokeWidth="1" />
          </pattern>
        </defs>
        <rect x="0" y="0" width="420" height="116" fill="url(#prefs-major-grid)" />
        {/* Original vector object */}
        <rect x="34" y="34" width="46" height="46" rx="6" fill="rgba(76,141,255,0.22)" stroke="#4c8dff" strokeWidth="1.5" />
        {/* Nudge ghost */}
        <rect
          x={34 + nudgePx}
          y="34"
          width="46"
          height="46"
          rx="6"
          fill="none"
          stroke="rgba(185,209,255,0.55)"
          strokeWidth="1.2"
          strokeDasharray="3 2.5"
        />
        {/* Shift-nudge ghost */}
        <rect
          x={34 + shiftPx}
          y="34"
          width="46"
          height="46"
          rx="6"
          fill="rgba(76,195,138,0.1)"
          stroke="rgba(76,195,138,0.65)"
          strokeWidth="1.2"
          strokeDasharray="4 3"
        />
        {/* Step ruler lines */}
        <line x1="80" y1="22" x2={80 + nudgePx} y2="22" stroke="#8fb6ff" strokeWidth="1.5" />
        <circle cx={80 + nudgePx} cy="22" r="2.2" fill="#8fb6ff" />
        <line x1="80" y1="94" x2={80 + shiftPx} y2="94" stroke="#4cc38a" strokeWidth="1.5" />
        <circle cx={80 + shiftPx} cy="94" r="2.2" fill="#4cc38a" />
      </svg>
      <div className="prefs-grid-legend">
        <span>
          <i className="legend-dot blue" />
          Celda: <b>{formatLength(gridMm)} mm</b> · principal cada <b>{majorEvery}</b> ({formatLength(gridMm * majorEvery)} mm)
        </span>
        <span>
          <i className="legend-dot soft" />
          Flecha: <b>{formatLength(nudgeMm)} mm</b>
        </span>
        <span>
          <i className="legend-dot green" />
          Shift + Flecha: <b>{formatLength(nudgeShiftMm)} mm</b>
        </span>
      </div>
    </div>
  );
}

/** Configuración › Preferencias… (Ctrl+,): Affinity/Illustrator-style 2-pane studio preferences window. */
export function PreferencesDialog({ flows, view, initialTab = "editor" }: Props) {
  const prefs = useSyncExternalStore(view.prefs.subscribe, view.prefs.getSnapshot);
  const { home } = useSyncExternalStore(flows.subscribe, flows.getSnapshot);
  const [tab, setTab] = useState<"editor" | "agent">(initialTab);
  const [agents, setAgents] = useState<DetectedAgent[] | null>(null);
  const [mcpStatuses, setMcpStatuses] = useState<AgentMcpStatus[] | null>(null);
  const [customMcpMap, setCustomMcpMap] = useState<Record<string, CustomMcpConfigStatus>>({});
  const [mcpBusy, setMcpBusy] = useState<string | null>(null);
  const [mcpNotice, setMcpNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [fontDraft, setFontDraft] = useState(prefs.agent.fontFamily);
  const [newName, setNewName] = useState("");
  const [newCmd, setNewCmd] = useState("");
  const [newMcpPath, setNewMcpPath] = useState("");
  const paneRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setFontDraft(prefs.agent.fontFamily);
  }, [prefs.agent.fontFamily]);

  useEffect(() => {
    if (tab !== "agent") return;
    const api = flows.api.terminal;
    if (!api) return;
    let live = true;
    if (agents === null) {
      api.listAgents().then(
        (list) => live && setAgents(list),
        () => live && setAgents([]),
      );
    }
    if (mcpStatuses === null && api.listMcpStatus) {
      api.listMcpStatus().then(
        (list) => live && setMcpStatuses(list),
        () => live && setMcpStatuses([]),
      );
    }
    return () => {
      live = false;
    };
  }, [tab, agents, mcpStatuses, flows]);

  // Check MCP status for custom agents that define a custom JSON config path.
  useEffect(() => {
    if (tab !== "agent") return;
    const check = flows.api.terminal?.customMcpStatus;
    if (!check) return;
    const paths = [...new Set(prefs.agent.customAgents.map((c) => c.mcpConfigPath?.trim()).filter((p): p is string => Boolean(p)))];
    if (paths.length === 0) return;
    let live = true;
    for (const p of paths) {
      check(p).then(
        (res) => live && setCustomMcpMap((prev) => ({ ...prev, [p]: res })),
        () => {},
      );
    }
    return () => {
      live = false;
    };
  }, [tab, prefs.agent.customAgents, flows]);

  const matchedPreset = AGENT_FONT_PRESETS.find((p) => p.value === prefs.agent.fontFamily)?.value ?? "__custom__";

  const scrollToSection = (id: string) => {
    const el = paneRef.current?.querySelector<HTMLElement>(`#${id}`);
    el?.scrollIntoView?.({ behavior: "smooth", block: "start" });
  };

  const onReset = () => {
    if (tab === "agent") {
      view.prefs.resetAgent();
    } else {
      view.prefs.set({
        nudgeMm: DEFAULT_PREFS.nudgeMm,
        nudgeShiftMm: DEFAULT_PREFS.nudgeShiftMm,
        gridMm: DEFAULT_PREFS.gridMm,
        gridMajorEvery: DEFAULT_PREFS.gridMajorEvery,
      });
    }
  };

  const addCustomAgent = () => {
    const name = newName.trim().slice(0, 48);
    const command = newCmd.trim().slice(0, 400);
    const mcpConfigPath = newMcpPath.trim().slice(0, 300);
    if (!name || !command) return;
    const id = makeCustomAgentId(name, prefs.agent.customAgents);
    view.prefs.setAgent({
      customAgents: [
        ...prefs.agent.customAgents,
        { id, name, command, ...(mcpConfigPath !== "" ? { mcpConfigPath } : {}) },
      ],
    });
    setNewName("");
    setNewCmd("");
    setNewMcpPath("");
  };

  const updateCustomAgent = (id: string, patch: Partial<Pick<CustomAgentProfile, "name" | "command" | "mcpConfigPath">>) => {
    const next = prefs.agent.customAgents.map((a) => {
      if (a.id !== id) return a;
      const merged: CustomAgentProfile = { ...a, ...patch };
      if (merged.mcpConfigPath !== undefined && merged.mcpConfigPath.trim() === "") {
        delete merged.mcpConfigPath;
      }
      return merged;
    });
    view.prefs.setAgent({ customAgents: next });
  };

  const runCustomMcpAction = async (rawPath: string, label: string, action: "install" | "uninstall") => {
    const api = flows.api.terminal;
    const fn = action === "install" ? api?.installCustomMcp : api?.uninstallCustomMcp;
    if (!fn) return;
    setMcpBusy(`path:${rawPath}`);
    setMcpNotice(null);
    try {
      const updated = await fn(rawPath);
      setCustomMcpMap((prev) => ({ ...prev, [rawPath]: updated }));
      setMcpNotice({
        kind: "ok",
        text:
          action === "install"
            ? `MCP de Vector instalado en ${label} (${tildePath(updated.configPath, home)}).`
            : `MCP de Vector quitado de ${label}.`,
      });
    } catch (e) {
      setMcpNotice({ kind: "err", text: e instanceof Error ? e.message : "No se pudo actualizar el archivo MCP" });
    } finally {
      setMcpBusy(null);
    }
  };

  const removeCustomAgent = (id: string) => {
    const next = prefs.agent.customAgents.filter((a) => a.id !== id);
    view.prefs.setAgent({
      customAgents: next,
      ...(prefs.agent.defaultAgentId === id ? { defaultAgentId: "auto" } : {}),
    });
  };

  const runMcpAction = async (agentId: string, action: "install" | "uninstall") => {
    const api = flows.api.terminal;
    const fn = action === "install" ? api?.installMcp : api?.uninstallMcp;
    if (!fn) return;
    setMcpBusy(agentId);
    setMcpNotice(null);
    try {
      const updated = await fn(agentId);
      setMcpStatuses((prev) => (prev ? prev.map((s) => (s.agentId === updated.agentId ? updated : s)) : [updated]));
      setAgents((prev) =>
        prev
          ? prev.map((a) =>
              a.id === updated.agentId
                ? {
                    ...a,
                    mcpConfigured: updated.mcpConfigured,
                    mcpConfigPath: updated.configPath,
                    ...(updated.skillInstalled !== undefined ? { skillInstalled: updated.skillInstalled } : {}),
                    ...(updated.skillPath !== undefined ? { skillPath: updated.skillPath } : {}),
                  }
                : a,
            )
          : prev,
      );
      setMcpNotice({
        kind: "ok",
        text:
          action === "install"
            ? `MCP y skill de Vector instalados en ${updated.label}. Reiniciá la conversación si ya estaba abierta.`
            : `MCP y skill de Vector quitados de ${updated.label}.`,
      });
    } catch (e) {
      setMcpNotice({ kind: "err", text: e instanceof Error ? e.message : "No se pudo actualizar la configuración MCP" });
    } finally {
      setMcpBusy(null);
    }
  };

  const installAllDetected = async () => {
    const api = flows.api.terminal;
    if (!api?.installMcp || !mcpStatuses) return;
    const targets = mcpStatuses.filter((s) => s.installed && (!s.mcpConfigured || s.skillInstalled === false));
    if (targets.length === 0) return;
    setMcpBusy("__all__");
    setMcpNotice(null);
    const updatedMap = new Map<string, AgentMcpStatus>();
    const errors: string[] = [];
    for (const t of targets) {
      try {
        const res = await api.installMcp(t.agentId);
        updatedMap.set(res.agentId, res);
      } catch (e) {
        errors.push(`${t.label}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    if (updatedMap.size > 0) {
      setMcpStatuses((prev) => (prev ? prev.map((s) => updatedMap.get(s.agentId) ?? s) : prev));
      setAgents((prev) =>
        prev
          ? prev.map((a) => {
              const u = updatedMap.get(a.id);
              return u
                ? {
                    ...a,
                    mcpConfigured: u.mcpConfigured,
                    mcpConfigPath: u.configPath,
                    ...(u.skillInstalled !== undefined ? { skillInstalled: u.skillInstalled } : {}),
                    ...(u.skillPath !== undefined ? { skillPath: u.skillPath } : {}),
                  }
                : a;
            })
          : prev,
      );
    }
    setMcpBusy(null);
    if (errors.length > 0) {
      setMcpNotice({ kind: "err", text: errors.join(" · ") });
    } else if (updatedMap.size > 0) {
      setMcpNotice({ kind: "ok", text: `MCP y skill de Vector instalados en ${updatedMap.size} ${updatedMap.size === 1 ? "agente" : "agentes"}.` });
    }
  };

  const missingInstalledCount = (mcpStatuses ?? []).filter(
    (s) => s.installed && (!s.mcpConfigured || s.skillInstalled === false),
  ).length;

  return (
    <Dialog
      title="Preferencias"
      subtitle="Los cambios se guardan automáticamente"
      className="prefs-dlg"
      onCancel={() => flows.dismiss()}
      footer={
        <>
          <button type="button" className="btn push-left" onClick={onReset}>
            Restaurar valores
          </button>
          <button type="button" className="btn pri" data-autofocus onClick={() => flows.dismiss()}>
            Cerrar
          </button>
        </>
      }
    >
      <div className="prefs-shell">
        <aside className="prefs-nav" aria-label="Navegación de preferencias">
          <div className="prefs-nav-group">Categorías</div>
          <div className="prefs-nav-tabs" role="tablist" aria-label="Secciones de preferencias" aria-orientation="vertical">
            <button
              type="button"
              role="tab"
              aria-label="Editor"
              aria-selected={tab === "editor"}
              aria-pressed={tab === "editor"}
              className={`prefs-nav-item${tab === "editor" ? " active" : ""}`}
              onClick={() => setTab("editor")}
            >
              <span className="prefs-nav-icon" aria-hidden="true">
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="2" y="2" width="12" height="12" rx="2" />
                  <path d="M2 6h12M2 10h12M6 2v12M10 2v12" />
                </svg>
              </span>
              <span className="prefs-nav-text">
                <span className="prefs-nav-label">Editor</span>
                <span className="prefs-nav-sub" aria-hidden="true">Flechas y cuadrícula</span>
              </span>
            </button>

            <button
              type="button"
              role="tab"
              aria-label="Agente / Terminal"
              aria-selected={tab === "agent"}
              aria-pressed={tab === "agent"}
              className={`prefs-nav-item${tab === "agent" ? " active" : ""}`}
              onClick={() => setTab("agent")}
            >
              <span className="prefs-nav-icon" aria-hidden="true">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="4 17 10 11 4 5" />
                  <line x1="12" y1="19" x2="20" y2="19" />
                </svg>
              </span>
              <span className="prefs-nav-text">
                <span className="prefs-nav-label">Agente / Terminal</span>
                <span className="prefs-nav-sub" aria-hidden="true">Panel, fuentes y MCP</span>
              </span>
            </button>
          </div>

          <div className="prefs-nav-sep" />
          <div className="prefs-nav-group">En esta sección</div>
          <div className="prefs-anchors">
            {tab === "editor" ? (
              <>
                <button type="button" className="prefs-anchor" onClick={() => scrollToSection("prefs-nudge")}>
                  Desplazamiento con flechas
                </button>
                <button type="button" className="prefs-anchor" onClick={() => scrollToSection("prefs-grid")}>
                  Cuadrícula
                </button>
                <button type="button" className="prefs-anchor" onClick={() => scrollToSection("prefs-preview")}>
                  Vista previa en vivo
                </button>
              </>
            ) : (
              <>
                <button type="button" className="prefs-anchor" onClick={() => scrollToSection("prefs-agent-panel")}>
                  Panel y tipografía
                </button>
                <button type="button" className="prefs-anchor" onClick={() => scrollToSection("prefs-agent-custom")}>
                  Agentes personalizados
                </button>
                {flows.api.terminal?.installMcp && (
                  <button type="button" className="prefs-anchor" onClick={() => scrollToSection("prefs-agent-mcp")}>
                    Integración MCP
                    {missingInstalledCount > 0 && <span className="prefs-anchor-pill">{missingInstalledCount}</span>}
                  </button>
                )}
              </>
            )}
          </div>

          <div className="prefs-nav-foot" aria-hidden="true">
            <span>Abrir rápido</span>
            <kbd className="kbd-key">{formatShortcut("Ctrl+,")}</kbd>
          </div>
        </aside>

        <div className="prefs-pane" ref={paneRef}>
          {tab === "editor" ? (
            <div key="editor" className="prefs-pane-inner" role="tabpanel" aria-label="Editor">
              <div className="prefs-pane-head">
                <h2>Editor y lienzo</h2>
                <p>Precisión del teclado al mover objetos y divisiones de la cuadrícula de referencia.</p>
              </div>

              <div className="prefs-cols">
                <div id="prefs-nudge" className="dlg-card">
                  <div className="dlg-card-title">Desplazamiento con flechas</div>
                  <label className="prefs-row">
                    <span>Paso de flechas</span>
                    <Field
                      label="Paso de flechas"
                      number={NUDGE_KIND}
                      value={formatLength(prefs.nudgeMm)}
                      onCommit={(t) => {
                        const n = NUDGE_KIND.parse(t);
                        if (n === null) return false;
                        view.prefs.set({ nudgeMm: n });
                        return true;
                      }}
                    />
                  </label>
                  <label className="prefs-row">
                    <span>Paso con Shift</span>
                    <Field
                      label="Paso con Shift"
                      number={SHIFT_KIND}
                      value={formatLength(prefs.nudgeShiftMm)}
                      onCommit={(t) => {
                        const n = SHIFT_KIND.parse(t);
                        if (n === null) return false;
                        view.prefs.set({ nudgeShiftMm: n });
                        return true;
                      }}
                    />
                  </label>
                </div>

                <div id="prefs-grid" className="dlg-card">
                  <div className="dlg-card-title">Cuadrícula</div>
                  <label className="prefs-row">
                    <span>Tamaño de cuadrícula</span>
                    <Field
                      label="Tamaño de cuadrícula"
                      number={GRID_KIND}
                      value={formatLength(prefs.gridMm)}
                      onCommit={(t) => {
                        const n = GRID_KIND.parse(t);
                        if (n === null) return false;
                        view.prefs.set({ gridMm: n });
                        return true;
                      }}
                    />
                  </label>
                  <label className="prefs-row">
                    <span>Línea principal cada</span>
                    <Field
                      label="Línea principal cada"
                      number={MAJOR_KIND}
                      value={String(prefs.gridMajorEvery)}
                      onCommit={(t) => {
                        const n = MAJOR_KIND.parse(t);
                        if (n === null) return false;
                        view.prefs.set({ gridMajorEvery: n });
                        return true;
                      }}
                    />
                  </label>
                </div>
              </div>

              <div id="prefs-preview" className="dlg-card">
                <div className="dlg-card-head-row">
                  <div className="dlg-card-title">Vista previa de cuadrícula y desplazamiento</div>
                  <span className="prefs-card-sub">Referencia proporcional en vivo</span>
                </div>
                <GridNudgePreview
                  gridMm={prefs.gridMm}
                  majorEvery={prefs.gridMajorEvery}
                  nudgeMm={prefs.nudgeMm}
                  nudgeShiftMm={prefs.nudgeShiftMm}
                />
              </div>
            </div>
          ) : (
            <div key="agent" className="prefs-pane-inner" role="tabpanel" aria-label="Agente / Terminal">
              <div className="prefs-pane-head">
                <h2>Agente y terminal integrada</h2>
                <p>Ubicación del panel lateral, tipografía de la consola, perfiles propios e integración MCP.</p>
              </div>

              <div className="prefs-agent-stack">
                <div id="prefs-agent-panel" className="prefs-cols">
                  <div className="dlg-card">
                    <div className="dlg-card-title">Panel y agente</div>
                    <div className="prefs-field">
                      <span>Posición de la barra lateral</span>
                      <div className="seg-group" role="group" aria-label="Posición de la barra lateral del agente">
                        <button
                          type="button"
                          className="seg-btn"
                          aria-pressed={prefs.agent.side === "left"}
                          onClick={() => view.prefs.setAgent({ side: "left" })}
                        >
                          Izquierda
                        </button>
                        <button
                          type="button"
                          className="seg-btn"
                          aria-pressed={prefs.agent.side === "right"}
                          onClick={() => view.prefs.setAgent({ side: "right" })}
                        >
                          Derecha
                        </button>
                      </div>
                    </div>

                    <label className="prefs-field">
                      <span>Agente por defecto</span>
                      <select
                        className="vin"
                        aria-label="Agente por defecto"
                        value={prefs.agent.defaultAgentId}
                        onChange={(e) => view.prefs.setAgent({ defaultAgentId: e.target.value })}
                      >
                        <option value="auto">Automático (primer agente instalado)</option>
                        {(agents ?? [
                          { id: "claude", label: "Claude Code", installed: false },
                          { id: "antigravity", label: "Antigravity CLI", installed: false },
                          { id: "opencode", label: "OpenCode", installed: false },
                          { id: "codex", label: "Codex CLI", installed: false },
                          { id: "pi", label: "Pi", installed: false },
                          { id: "aider", label: "Aider", installed: false },
                          { id: "shell", label: "Terminal", installed: true },
                        ]).map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.label}
                            {agents !== null ? (a.installed ? " (instalado)" : " (no detectado)") : ""}
                          </option>
                        ))}
                        {prefs.agent.customAgents.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name} ({c.command})
                          </option>
                        ))}
                      </select>
                    </label>

                    <div className="prefs-term-preview" aria-label="Vista previa de la terminal">
                      <div
                        className="prefs-term-sample"
                        style={{
                          fontFamily: prefs.agent.fontFamily,
                          fontSize: `${prefs.agent.fontSize}px`,
                          lineHeight: prefs.agent.lineHeight,
                        }}
                      >
                        <div>
                          <span className="t-prompt">~/proyectos</span> <span className="t-cmd">$ claude</span>
                        </div>
                        <div className="t-out">Vector MCP listo para editar.</div>
                      </div>
                    </div>
                  </div>

                  <div className="dlg-card">
                    <div className="dlg-card-title">Tipografía de la terminal</div>
                    <label className="prefs-field">
                      <span>Preajuste de fuente</span>
                      <select
                        className="vin"
                        aria-label="Preajuste de fuente"
                        value={matchedPreset}
                        onChange={(e) => {
                          if (e.target.value !== "__custom__") {
                            view.prefs.setAgent({ fontFamily: e.target.value });
                          }
                        }}
                      >
                        {AGENT_FONT_PRESETS.map((p) => (
                          <option key={p.label} value={p.value}>
                            {p.label}
                          </option>
                        ))}
                        {matchedPreset === "__custom__" && <option value="__custom__">Personalizada</option>}
                      </select>
                    </label>

                    <label className="prefs-field">
                      <span>Familia tipográfica (CSS)</span>
                      <input
                        type="text"
                        className="vin"
                        aria-label="Familia tipográfica"
                        value={fontDraft}
                        onChange={(e) => setFontDraft(e.target.value)}
                        onBlur={() => {
                          const clean = fontDraft.trim();
                          if (clean !== "") view.prefs.setAgent({ fontFamily: clean });
                          else setFontDraft(prefs.agent.fontFamily);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            const clean = fontDraft.trim();
                            if (clean !== "") view.prefs.setAgent({ fontFamily: clean });
                          }
                        }}
                      />
                    </label>

                    <div className="prefs-inline-2">
                      <label className="prefs-field">
                        <span>Tamaño de fuente</span>
                        <Field
                          label="Tamaño de fuente"
                          number={FONT_SIZE_KIND}
                          value={String(prefs.agent.fontSize)}
                          onCommit={(t) => {
                            const n = FONT_SIZE_KIND.parse(t);
                            if (n === null) return false;
                            view.prefs.setAgent({ fontSize: n });
                            return true;
                          }}
                        />
                      </label>

                      <label className="prefs-field">
                        <span>Interlineado</span>
                        <Field
                          label="Interlineado"
                          number={LINE_HEIGHT_KIND}
                          value={String(prefs.agent.lineHeight)}
                          onCommit={(t) => {
                            const n = LINE_HEIGHT_KIND.parse(t);
                            if (n === null) return false;
                            view.prefs.setAgent({ lineHeight: n });
                            return true;
                          }}
                        />
                      </label>
                    </div>
                  </div>
                </div>

                <div id="prefs-agent-custom" className="dlg-card">
                  <div className="dlg-card-head-row">
                    <div className="dlg-card-title">Agentes personalizados</div>
                    <span className="prefs-card-sub">Nombre, comando y archivo MCP opcional (JSON con mcpServers)</span>
                  </div>

                  {prefs.agent.customAgents.length > 0 && (
                    <div className="custom-agents-list">
                      {prefs.agent.customAgents.map((c) => {
                        const inferred = inferKnownMcpAgent(c.command);
                        const inferredStatus = inferred ? mcpStatuses?.find((s) => s.agentId === inferred) : undefined;
                        const customPath = c.mcpConfigPath?.trim() ?? "";
                        const customStatus = customPath ? customMcpMap[customPath] : undefined;
                        const hasConfiguredMcp = customPath ? customStatus?.mcpConfigured === true : inferredStatus?.mcpConfigured === true;
                        const busy = mcpBusy !== null;
                        return (
                          <div key={c.id} className="custom-agent-card">
                            <div className="custom-agent-row">
                              <input
                                type="text"
                                className="vin"
                                aria-label={`Nombre de ${c.name}`}
                                value={c.name}
                                onChange={(e) => {
                                  const v = e.target.value;
                                  if (v.trim() !== "") updateCustomAgent(c.id, { name: v });
                                }}
                              />
                              <input
                                type="text"
                                className="vin"
                                aria-label={`Comando de ${c.name}`}
                                value={c.command}
                                onChange={(e) => {
                                  const v = e.target.value;
                                  if (v.trim() !== "") updateCustomAgent(c.id, { command: v });
                                }}
                              />
                              <button
                                type="button"
                                className="btn custom-agent-del"
                                aria-label={`Eliminar agente ${c.name}`}
                                title="Eliminar agente personalizado"
                                onClick={() => removeCustomAgent(c.id)}
                              >
                                ×
                              </button>
                            </div>
                            <div className="custom-agent-mcp-row">
                              <input
                                type="text"
                                className="vin"
                                aria-label={`Archivo MCP de ${c.name}`}
                                placeholder={
                                  inferredStatus
                                    ? `Detectado: ${inferredStatus.label} (${tildePath(inferredStatus.configPath, home)})`
                                    : "Archivo MCP opcional (ej. ~/.mi-agente/mcp.json)"
                                }
                                value={customPath}
                                onChange={(e) => updateCustomAgent(c.id, { mcpConfigPath: e.target.value })}
                              />
                              {(customPath !== "" || inferred !== null) && (
                                <div className="mcp-install-actions">
                                  <span className={`mcp-badge ${hasConfiguredMcp ? "ok" : "off"}`}>
                                    {hasConfiguredMcp ? "MCP ✓" : "Sin MCP"}
                                  </span>
                                  {customPath !== "" && flows.api.terminal?.installCustomMcp ? (
                                    <button
                                      type="button"
                                      className={hasConfiguredMcp ? "btn" : "btn pri"}
                                      disabled={busy}
                                      onClick={() =>
                                        void runCustomMcpAction(customPath, c.name, hasConfiguredMcp ? "uninstall" : "install")
                                      }
                                    >
                                      {hasConfiguredMcp ? "Quitar MCP" : "Instalar MCP"}
                                    </button>
                                  ) : inferred !== null && flows.api.terminal?.installMcp ? (
                                    <button
                                      type="button"
                                      className={hasConfiguredMcp ? "btn" : "btn pri"}
                                      disabled={busy}
                                      onClick={() => void runMcpAction(inferred, hasConfiguredMcp ? "uninstall" : "install")}
                                    >
                                      {hasConfiguredMcp ? "Quitar MCP" : "Instalar MCP"}
                                    </button>
                                  ) : null}
                                </div>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  <div className="custom-agent-add-stack">
                    <div className="custom-agent-add">
                      <input
                        type="text"
                        className="vin"
                        aria-label="Nombre del agente personalizado"
                        placeholder="Nombre (ej. Claude Sonnet)"
                        value={newName}
                        onChange={(e) => setNewName(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            addCustomAgent();
                          }
                        }}
                      />
                      <input
                        type="text"
                        className="vin"
                        aria-label="Comando del agente personalizado"
                        placeholder="Comando (ej. pi --model sonnet)"
                        value={newCmd}
                        onChange={(e) => setNewCmd(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            addCustomAgent();
                          }
                        }}
                      />
                      <button
                        type="button"
                        className="btn"
                        disabled={newName.trim() === "" || newCmd.trim() === ""}
                        onClick={addCustomAgent}
                      >
                        Agregar
                      </button>
                    </div>
                    <input
                      type="text"
                      className="vin"
                      aria-label="Archivo MCP del agente personalizado"
                      placeholder="Ruta config MCP opcional (ej. ~/.mi-agente/mcp.json — innecesario si usa pi/claude/agy/opencode/codex)"
                      value={newMcpPath}
                      onChange={(e) => setNewMcpPath(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          addCustomAgent();
                        }
                      }}
                    />
                  </div>
                </div>

                {flows.api.terminal?.installMcp && (
                  <div id="prefs-agent-mcp" className="dlg-card">
                    <div className="dlg-card-head-row">
                      <div className="dlg-card-title">Instalar MCP y skill de Vector en tus agentes</div>
                      {missingInstalledCount > 0 && (
                        <button
                          type="button"
                          className="btn mcp-install-all"
                          disabled={mcpBusy !== null}
                          onClick={() => void installAllDetected()}
                        >
                          {mcpBusy === "__all__" ? "Instalando…" : `Instalar en detectados (${missingInstalledCount})`}
                        </button>
                      )}
                    </div>

                    {mcpNotice !== null && (
                      <div className={`mcp-notice ${mcpNotice.kind}`} role="status">
                        {mcpNotice.text}
                      </div>
                    )}

                    <div className="mcp-install-list mcp-install-grid">
                      {(mcpStatuses ?? []).map((s) => {
                        const busy = mcpBusy === s.agentId || mcpBusy === "__all__";
                        return (
                          <div key={s.agentId} className="mcp-install-row">
                            <div className="mcp-install-info">
                              <div className="mcp-install-top">
                                <span className={`agent-dot ${s.installed ? "running" : "exited"}`} aria-hidden="true" />
                                <span className="mcp-install-name">{s.label}</span>
                                {s.mcpConfigured ? (
                                  <span className="mcp-badge ok">MCP instalado</span>
                                ) : (
                                  <span className="mcp-badge off">Sin MCP</span>
                                )}
                                {s.skillInstalled ? (
                                  <span className="mcp-badge ok">Skill</span>
                                ) : s.mcpConfigured && s.skillInstalled === false ? (
                                  <span className="mcp-badge off">Sin skill</span>
                                ) : null}
                                {!s.installed && <span className="mcp-badge off">CLI no detectada</span>}
                              </div>
                              <div
                                className="mcp-install-path"
                                title={s.skillPath ? `${s.configPath}\nSkill: ${s.skillPath}` : s.configPath}
                              >
                                {tildePath(s.configPath, home)}
                                {s.skillInstalled && s.skillPath ? ` · Skill: ${tildePath(s.skillPath, home)}` : ""}
                                {s.detail ? ` · ${s.detail}` : ""}
                              </div>
                            </div>
                            <div className="mcp-install-actions">
                              {s.mcpConfigured ? (
                                <>
                                  <button
                                    type="button"
                                    className="btn"
                                    disabled={busy}
                                    onClick={() => void runMcpAction(s.agentId, "install")}
                                  >
                                    Actualizar
                                  </button>
                                  <button
                                    type="button"
                                    className="btn"
                                    disabled={busy}
                                    onClick={() => void runMcpAction(s.agentId, "uninstall")}
                                  >
                                    Quitar
                                  </button>
                                </>
                              ) : (
                                <button
                                  type="button"
                                  className="btn pri"
                                  disabled={busy}
                                  onClick={() => void runMcpAction(s.agentId, "install")}
                                >
                                  {busy ? "Instalando…" : "Instalar MCP"}
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </Dialog>
  );
}
