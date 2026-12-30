import { CommandError, type Command } from "../commands/types";
import { VARIABLE_NAME_RE } from "../model/schema";
import { walkNodes } from "../model/tree";
import type { Binding, SceneNode, VectorDocument } from "../model/types";
import { interpolate } from "./interpolate";
import { applyBinding } from "./resolve";

/** Every `{{ name }}` token of a text's content (spaces inside the braces allowed, as `interpolate` reads them). */
const TOKEN_RE = /\{\{([^{}]*)\}\}/g;

const names = (content: string): string[] => [...content.matchAll(TOKEN_RE)].map((m) => m[1]!.trim());

/** The ids of the nodes that bind variable `name` or name it as `{{name}}` in their text, in document order. */
export function variableUsage(doc: VectorDocument, name: string): string[] {
  const out: string[] = [];
  walkNodes(doc, (n) => {
    const bound = n.bindings.some((b) => b.variable === name);
    const named = n.type === "text" && names(n.content).includes(name);
    if (bound || named) out.push(n.id);
  });
  return out;
}

/**
 * Renames variable `from` to `to` in one batch: the variable keeps its place in the list, every
 * binding follows and every `{{from}}` in a text becomes `{{to}}` (`{{from_x}}` is another name).
 */
export function renameVariableCommands(doc: VectorDocument, from: string, to: string): Command {
  const index = doc.variables.findIndex((v) => v.name === from);
  if (index < 0) throw new CommandError("VARIABLE_NOT_FOUND", from);
  if (!VARIABLE_NAME_RE.test(to)) throw new CommandError("INVALID_VALUE", `invalid variable name: ${to}`);
  if (from === to) throw new CommandError("VARIABLE_EXISTS", to);
  if (doc.variables.some((v) => v.name === to)) throw new CommandError("VARIABLE_EXISTS", to);
  const commands: Command[] = [
    { type: "removeVariable", name: from },
    { type: "addVariable", variable: { ...doc.variables[index]!, name: to }, index },
  ];
  walkNodes(doc, (n) => {
    const patch: Record<string, unknown> = {};
    if (n.bindings.some((b) => b.variable === from)) {
      patch.bindings = n.bindings.map((b): Binding => (b.variable === from ? { ...b, variable: to } : b));
    }
    if (n.type === "text") {
      const content = n.content.replace(TOKEN_RE, (whole, raw: string) => (raw.trim() === from ? `{{${to}}}` : whole));
      if (content !== n.content) patch.content = content;
    }
    if (Object.keys(patch).length > 0) commands.push({ type: "updateNode", id: n.id, patch });
  });
  return { type: "batch", label: "renameVariable", commands };
}

/** The node's properties a binding of `property` writes, taken from `resolved` (the node with the binding applied). */
function written(property: Binding["property"], resolved: SceneNode, patch: Record<string, unknown>): void {
  switch (property) {
    case "style.fill":
      patch.style = { ...(patch.style as object | undefined), fill: resolved.style.fill };
      break;
    case "style.stroke.color":
      patch.style = { ...(patch.style as object | undefined), stroke: resolved.style.stroke };
      break;
    case "asset":
      patch.asset = (resolved as { asset: string }).asset;
      break;
    case "radius":
      patch.radius = (resolved as { radius: unknown }).radius;
      break;
    case "width":
    case "height":
      patch[property] = (resolved as unknown as Record<string, number>)[property];
      break;
    case "extrude.height":
    case "extrude.base":
      patch.extrude = (resolved as { extrude: unknown }).extrude;
      break;
    case "opacity":
      patch.opacity = resolved.opacity;
      break;
    case "transform.x":
    case "transform.y":
    case "transform.rotation":
      patch.transform = resolved.transform;
      break;
  }
}

/**
 * Removes variable `name` in one batch without changing how the document resolves: each bound
 * node gets the resolved value in the property and loses the binding, `{{name}}` in a text
 * becomes the value's text (as `interpolate` writes it), then the variable goes.
 */
export function removeVariableCommands(doc: VectorDocument, name: string): Command {
  const variable = doc.variables.find((v) => v.name === name);
  if (!variable) throw new CommandError("VARIABLE_NOT_FOUND", name);
  const commands: Command[] = [];
  walkNodes(doc, (n) => {
    const patch: Record<string, unknown> = {};
    const mine = n.bindings.filter((b) => b.variable === name);
    if (mine.length > 0) {
      const dropped = new Set<number>();
      // References are not resolved: their bindings have no effect to preserve.
      if (n.type !== "reference") {
        // All of the node's bindings apply to one copy in resolve's order, so what each property
        // ends up with (another variable's binding may win) is what gets written.
        const copy = JSON.parse(JSON.stringify(n)) as SceneNode;
        const applied: boolean[] = n.bindings.map((b) => {
          const v = doc.variables.find((x) => x.name === b.variable);
          return v !== undefined && applyBinding(copy, b, v, doc.assets) === null;
        });
        n.bindings.forEach((b, i) => {
          if (b.variable !== name || !applied[i]) return;
          written(b.property, copy, patch);
          // Earlier bindings of the same property were already overridden by this one.
          n.bindings.forEach((o, j) => j < i && o.property === b.property && dropped.add(j));
        });
      }
      patch.bindings = n.bindings.filter((b, i) => b.variable !== name && !dropped.has(i));
    }
    if (n.type === "text" && names(n.content).includes(name)) {
      patch.content = n.content.replace(TOKEN_RE, (whole, raw: string) =>
        raw.trim() === name ? interpolate(whole, [variable]).text : whole,
      );
    }
    if (Object.keys(patch).length > 0) commands.push({ type: "updateNode", id: n.id, patch });
  });
  commands.push({ type: "removeVariable", name });
  return { type: "batch", label: "removeVariable", commands };
}
