import { useEffect, useRef, useState } from "react";
import { isExtrudable, type Binding, type SceneNode, type Variable, type VectorDocument } from "@vector/core";
import { pendingGuards } from "../actions/registry";
import { useAnimatedOpen } from "./motion";

type Property = Binding["property"];

/** The kind of variable each bindable property takes. */
const TYPE_FOR: Partial<Record<Property, Variable["type"]>> = {
  "style.fill": "color",
  "style.stroke.color": "color",
  opacity: "number",
  radius: "number",
  asset: "image",
  "extrude.height": "number",
  "extrude.base": "number",
};

/** How the nodes stand on a property: free, all bound to the same variable, or some other mix. */
export type BindState = { kind: "free" } | { kind: "bound"; name: string } | { kind: "mixed" };

const FILLED = new Set<SceneNode["type"]>(["rect", "ellipse", "path", "text"]);
const STROKED = new Set<SceneNode["type"]>(["rect", "ellipse", "line", "path", "text"]);

/** Whether `property` can be bound on `node`: it has the property (a stroke color needs a stroke). */
export function canBind(node: SceneNode, property: Property): boolean {
  switch (property) {
    case "style.fill":
      return FILLED.has(node.type);
    case "style.stroke.color":
      return STROKED.has(node.type) && node.style.stroke !== null;
    case "radius":
      return node.type === "rect";
    case "asset":
      return node.type === "image";
    case "extrude.height":
    case "extrude.base":
      return isExtrudable(node);
    default:
      return true;
  }
}

/** The nodes a binding of `property` concerns: those that can take it, or already carry one. */
const relevant = (nodes: readonly SceneNode[], property: Property): SceneNode[] =>
  nodes.filter((n) => canBind(n, property) || n.bindings.some((b) => b.property === property));

export function bindState(all: readonly SceneNode[], property: Property): BindState {
  const nodes = relevant(all, property);
  const names = nodes.map((n) => n.bindings.find((b) => b.property === property)?.variable ?? null);
  if (names.every((n) => n === null)) return { kind: "free" };
  const first = names[0];
  return first !== null && first !== undefined && names.every((n) => n === first) ? { kind: "bound", name: first } : { kind: "mixed" };
}

/** What a node's bindings become when `property` is bound to `variable` (null: unbound); null leaves the node as it is. */
export function bindPatch(property: Property, variable: string | null) {
  return (node: SceneNode): Record<string, unknown> | null => {
    if (variable !== null && !canBind(node, property)) return null;
    const others = node.bindings.filter((b) => b.property !== property);
    const bindings = variable === null ? others : [...others, { property, variable }];
    return JSON.stringify(bindings) === JSON.stringify(node.bindings) ? null : { bindings };
  };
}

/** A bound property's value: the variable's `{{name}}` chip (it is edited in the variable) or "mixto". Read-only. */
export function BoundChip({ state, what }: { state: BindState; what: string }) {
  if (state.kind === "free") return null;
  return (
    <span className="bound-chip" role="status" aria-label={`${what} vinculado`}
      title={state.kind === "bound" ? "Se edita en la variable" : "Los objetos tienen distintos vínculos"}>
      {state.kind === "bound" ? `{{${state.name}}}` : "mixto"}
    </span>
  );
}

type Props = {
  doc: VectorDocument;
  nodes: readonly SceneNode[];
  property: Property;
  /** Names the button: `Vincular relleno`. */
  what: string;
  /** Sends the edit as one exec with `label`. */
  apply(label: string, patchFor: (node: SceneNode) => Record<string, unknown> | null): Promise<void>;
};

/** The link button of a property: a menu of the document's compatible variables and "Quitar vínculo". */
export function BindButton({ doc, nodes, property, what, apply }: Props) {
  const [open, setOpen] = useState(false);
  const menu = useAnimatedOpen<HTMLUListElement>(open);
  const root = useRef<HTMLSpanElement>(null);
  const state = bindState(nodes, property);
  const type = TYPE_FOR[property];
  const variables = doc.variables.filter((v) => v.type === type);

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("pointerdown", away);
    return () => window.removeEventListener("pointerdown", away);
  }, [open]);

  const send = async (label: string, variable: string | null) => {
    setOpen(false);
    await pendingGuards();
    await apply(label, bindPatch(property, variable));
  };

  if (relevant(nodes, property).length === 0) return null;
  return (
    <span className="bind" ref={root} onKeyDown={(e) => {
      if (e.key === "Escape" && open) {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
      }
    }}>
      <button type="button" className="btn bind-btn" aria-label={`Vincular ${what}`} title={`Vincular ${what} a una variable`}
        aria-haspopup="menu" aria-expanded={open} aria-pressed={state.kind !== "free"} onClick={() => setOpen(!open)}>
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1" />
          <path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />
        </svg>
      </button>
      {menu.mounted && (
        <ul
          ref={menu.ref}
          role={menu.closing ? undefined : "menu"}
          aria-label={`Variables para ${what}`}
          className="bind-menu"
          data-closing={menu.closing ? "" : undefined}
          aria-hidden={menu.closing || undefined}
          inert={menu.closing || undefined}
        >
          {variables.length === 0 && (
            <li role="none" className="bind-empty">No hay variables de este tipo</li>
          )}
          {variables.map((v) => (
            <li role="none" key={v.name}>
              <button type="button" role="menuitem" className="bind-item" onClick={() => void send("Vincular", v.name)}>
                {state.kind === "bound" && state.name === v.name ? "✓ " : ""}
                {v.name}
              </button>
            </li>
          ))}
          <li role="none">
            <button type="button" role="menuitem" className="bind-item" disabled={state.kind === "free"} onClick={() => void send("Desvincular", null)}>
              Quitar vínculo
            </button>
          </li>
        </ul>
      )}
    </span>
  );
}
