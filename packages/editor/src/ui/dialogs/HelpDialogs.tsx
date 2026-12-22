import { Fragment, useEffect, useMemo, useState } from "react";
import type { FileFlows } from "../../actions/file";
import { formatShortcut, MENUS, type ActionRegistry } from "../../actions/registry";
import logoUrl from "../../logo.png";
import { useViewSnapshot } from "../../view/view-state";
import { formatLength } from "../fields";
import { Dialog } from "./Dialog";

const closeButton = (flows: FileFlows) => (
  <button type="button" className="btn pri" data-autofocus onClick={() => flows.dismiss()}>
    Cerrar
  </button>
);

/** Splits a single key combination like "Ctrl+Shift+S" or "Ctrl++" into individual keycap tokens. */
function splitKeyCombo(combo: string): string[] {
  const trimmed = combo.trim();
  if (trimmed === "" || trimmed === "+") return [trimmed];
  const parts: string[] = [];
  let i = 0;
  while (i < trimmed.length) {
    const next = trimmed.indexOf("+", i);
    if (next < 0) {
      parts.push(trimmed.slice(i));
      break;
    }
    if (next === i) {
      // Literal "+" key (e.g. trailing "+" in "Ctrl++")
      parts.push("+");
      i += 1;
      if (trimmed[i] === "+") i += 1;
    } else {
      parts.push(trimmed.slice(i, next));
      i = next + 1;
      if (i === trimmed.length) parts.push("+");
    }
  }
  return parts.filter((p) => p.length > 0);
}

/** Renders a shortcut string as tactile keycap badges while preserving exact plain-text representation. */
function ShortcutKeys({ text }: { text: string }) {
  const formatted = formatShortcut(text).replaceAll(", ", " o ");
  // Preserve descriptive hints (like "espacio sostenido" or "RePág / AvPág, Alt+flechas (...)") cleanly.
  if (formatted.includes("(") || formatted.includes("sostenido")) {
    return <span className="kbd-note">{formatted}</span>;
  }
  const alts = formatted.split(" o ");
  return (
    <span className="kbd-group">
      {alts.map((alt, altIdx) => {
        const slashes = alt.split(" / ");
        return (
          <Fragment key={altIdx}>
            {altIdx > 0 && <span className="kbd-sep"> o </span>}
            {slashes.map((part, partIdx) => {
              const keys = splitKeyCombo(part);
              return (
                <Fragment key={partIdx}>
                  {partIdx > 0 && <span className="kbd-sep"> / </span>}
                  <span className="kbd-combo">
                    {keys.map((k, kIdx) => (
                      <Fragment key={kIdx}>
                        {kIdx > 0 && <span className="kbd-plus">+</span>}
                        <kbd className="kbd-key">{k}</kbd>
                      </Fragment>
                    ))}
                  </span>
                </Fragment>
              );
            })}
          </Fragment>
        );
      })}
    </span>
  );
}

type ShortcutEntry = { key: string; label: string; shortcut: string; later?: boolean };
type ShortcutGroup = { id: string; label: string; items: ShortcutEntry[] };

/** Ayuda › Atajos de teclado: wide multi-column studio reference with instant search, category filters, and keycaps. */
export function ShortcutsDialog({ flows, registry }: { flows: FileFlows; registry: ActionRegistry }) {
  const { prefs } = useViewSnapshot();
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<string>("all");

  const allGroups = useMemo<ShortcutGroup[]>(() => {
    const extra: ShortcutEntry[] = [
      { key: "extra.hand", label: "Mano temporal", shortcut: "espacio sostenido" },
      {
        key: "extra.nudge",
        label: `Mover ${formatLength(prefs.nudgeMm)} mm / ${formatLength(prefs.nudgeShiftMm)} mm`,
        shortcut: "flechas / Shift+flechas",
      },
      {
        key: "extra.pan",
        label: "Desplazar lienzo",
        shortcut: "RePág / AvPág, Alt+flechas (o flechas sin selección)",
      },
      {
        key: "extra.panH",
        label: "Desplazar horizontal",
        shortcut: "Shift+RePág / Shift+AvPág",
      },
    ];
    const menuGroups: ShortcutGroup[] = MENUS.map((m) => ({
      id: m.id,
      label: m.label,
      items: registry
        .list(m.id)
        .filter((a) => a.shortcut !== undefined)
        .map((a) => ({ key: a.id, label: a.label, shortcut: a.shortcut!, ...(a.later ? { later: true } : {}) })),
    })).filter((g) => g.items.length > 0);

    const tools: ShortcutEntry[] = registry
      .all()
      .filter(
        (a) =>
          a.menu === undefined &&
          a.shortcut !== undefined &&
          !a.id.startsWith("edit.nudge.") &&
          !a.id.startsWith("view.pan."),
      )
      .map((a) => ({ key: a.id, label: a.label, shortcut: a.shortcut!, ...(a.later ? { later: true } : {}) }));

    return [...menuGroups, { id: "tools", label: "Herramientas", items: [...tools, ...extra] }];
  }, [prefs.nudgeMm, prefs.nudgeShiftMm, registry]);

  const q = query.trim().toLowerCase();
  const visibleGroups = useMemo(() => {
    return allGroups
      .filter((g) => category === "all" || g.id === category)
      .map((g) => {
        if (q === "") return g;
        const items = g.items.filter(
          (it) =>
            it.label.toLowerCase().includes(q) ||
            formatShortcut(it.shortcut).toLowerCase().includes(q) ||
            g.label.toLowerCase().includes(q),
        );
        return { ...g, items };
      })
      .filter((g) => g.items.length > 0);
  }, [allGroups, category, q]);

  const totalCount = visibleGroups.reduce((sum, g) => sum + g.items.length, 0);

  return (
    <Dialog
      title="Atajos de teclado"
      subtitle={`${totalCount} ${totalCount === 1 ? "atajo" : "atajos"}`}
      className="xl shortcuts-dlg"
      onCancel={() => flows.dismiss()}
      onDefault={() => flows.dismiss()}
      footer={
        <>
          <span className="hint push-left">Los atajos de una sola letra no se disparan mientras escribís en un campo.</span>
          {closeButton(flows)}
        </>
      }
    >
      <div className="shortcuts-toolbar">
        <div className="shortcuts-search-wrap">
          <svg className="shortcuts-search-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
            <circle cx="7" cy="7" r="4.5" />
            <path d="M10.5 10.5 14 14" />
          </svg>
          <input
            type="search"
            className="vin shortcuts-search"
            aria-label="Buscar atajos"
            placeholder="Buscar acción, herramienta o tecla (ej. Guardar, Ctrl+Z, Pluma)…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {query !== "" && (
            <button
              type="button"
              className="shortcuts-search-clear"
              aria-label="Limpiar búsqueda"
              onClick={() => setQuery("")}
            >
              ×
            </button>
          )}
        </div>
        <div className="shortcuts-cats" role="tablist" aria-label="Filtrar por categoría">
          <button
            type="button"
            role="tab"
            aria-selected={category === "all"}
            className={`shortcuts-cat${category === "all" ? " active" : ""}`}
            onClick={() => setCategory("all")}
          >
            Todas
          </button>
          {allGroups.map((g) => (
            <button
              key={g.id}
              type="button"
              role="tab"
              aria-selected={category === g.id}
              className={`shortcuts-cat${category === g.id ? " active" : ""}`}
              onClick={() => setCategory(g.id)}
            >
              {g.label}
            </button>
          ))}
        </div>
      </div>

      {visibleGroups.length === 0 ? (
        <div className="shortcuts-empty">
          No hay atajos que coincidan con <b>«{query.trim()}»</b>.
        </div>
      ) : (
        <div className={`shortcuts-grid${visibleGroups.length === 1 ? " is-single" : ""}`}>
          {visibleGroups.map((g) => (
            <div key={g.id} className="shortcut-card">
              <div className="shortcut-card-head">
                <span className="shortcut-card-title">{g.label}</span>
                <span className="shortcut-card-count">{g.items.length}</span>
              </div>
              <table className="shortcut-table">
                <tbody>
                  {g.items.map((it) => (
                    <tr key={it.key}>
                      <td className="shortcut-label">
                        {it.label}
                        {it.later && <span className="tag">3c</span>}
                      </td>
                      <td className="shortcut-keys">
                        <ShortcutKeys text={it.shortcut} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
        </div>
      )}
    </Dialog>
  );
}

/** Ayuda › Acerca de Vector: studio info dialog with logo, server version, and capabilities. */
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
    <Dialog
      title="Acerca de Vector"
      className="medium about-dlg"
      onCancel={() => flows.dismiss()}
      onDefault={() => flows.dismiss()}
      footer={closeButton(flows)}
    >
      <div className="about-hero">
        <img className="about-logo" src={logoUrl} width={56} height={56} alt="" />
        <div className="about-hero-copy">
          <div className="about-title-row">
            <span className="about-name">Vector</span>
            <span className="about-ver-badge">
              {failed ? "Sin conexión" : version ? "Conectado" : "…"}
            </span>
          </div>
          <p className="about-tagline">
            Editor vectorial para diseño de cajas y producción gráfica, con colaboración de IA en vivo por MCP.
          </p>
        </div>
      </div>

      <div className="about-cards">
        <div className="dlg-card">
          <div className="dlg-card-title">Servidor</div>
          <div className="about-stat">
            {failed ? "No se pudo consultar la versión del servidor." : `Versión del servidor: ${version ?? "…"}`}
          </div>
          <div className="about-sub">Sincronización local en tiempo real y autoguardado automático.</div>
        </div>
        <div className="dlg-card">
          <div className="dlg-card-title">Formatos y flujos</div>
          <div className="about-stat">.vct · .vctt · PDF/X-4 · SVG · PNG</div>
          <div className="about-sub">CMYK / RGB, efectos en vivo, calco vectorial, variables y Mi Nube.</div>
        </div>
      </div>
    </Dialog>
  );
}
