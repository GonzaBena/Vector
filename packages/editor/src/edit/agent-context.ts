import {
  applyToPoint,
  findNode,
  selectionBox,
  type Layer,
  type SceneNode,
  type Variable,
  type VectorDocument,
} from "@vector/core";
import type { MeasureText } from "../tools/types";
import { frameSize } from "../view/handles";

/** Custom MIME type carried when dragging a variable or item to the Agent terminal. */
export const AGENT_MENTION_MIME = "application/x-vector-agent-mention";

const KIND_ES: Record<SceneNode["type"], string> = {
  rect: "Rectángulo",
  ellipse: "Elipse",
  line: "Línea",
  path: "Trazado",
  text: "Texto",
  image: "Imagen",
  reference: "Referencia",
  group: "Grupo",
};

function fmtMm(n: number): string {
  const r = Math.round(n * 100) / 100;
  return String(Object.is(r, -0) ? 0 : r);
}

function cleanSingleLine(s: string): string {
  return s.replace(/[\r\n\t]+/g, " ").trim();
}

export function nodeKindEs(node: SceneNode): string {
  return node.type === "group" && node.clip ? "Recorte" : KIND_ES[node.type];
}

export function nodeDisplayName(node: SceneNode): string {
  return node.name && node.name.trim() !== "" ? cleanSingleLine(node.name) : nodeKindEs(node);
}

/** Single-line context snippet for the active document. */
export function formatDocumentContext(
  path: string | null,
  persisted: boolean,
  doc: VectorDocument | null,
): string | null {
  if (path === null || doc === null) return null;
  const dims = `${fmtMm(doc.page.width)}×${fmtMm(doc.page.height)} mm, ${doc.colorMode.toUpperCase()}`;
  if (!persisted) {
    return `[Documento activo en memoria: ${path} («${cleanSingleLine(doc.name)}», ${dims})] `;
  }
  return `[Documento activo: ${path} (${dims})] `;
}

/** Single-line context snippet for the current selection (nodes + combined mm measurements, or picked layers). */
export function formatSelectionContext(
  doc: VectorDocument | null,
  ids: readonly string[],
  pickedLayers: readonly string[],
  measureText?: MeasureText,
): string | null {
  if (doc === null) return null;
  const liveNodes = ids
    .map((id) => findNode(doc, id)?.node)
    .filter((n): n is SceneNode => n !== undefined);

  if (liveNodes.length > 0) {
    const sel = selectionBox(doc, liveNodes.map((n) => n.id), measureText);
    const geom = (() => {
      if (!sel) return "";
      const origin = applyToPoint(sel.matrix, { x: sel.box.x, y: sel.box.y });
      const { width, height } = frameSize(sel);
      return `x: ${fmtMm(origin.x)}mm, y: ${fmtMm(origin.y)}mm, an: ${fmtMm(width)}mm, al: ${fmtMm(height)}mm, rot: ${fmtMm(sel.rotation)}°`;
    })();

    if (liveNodes.length === 1) {
      const n = liveNodes[0]!;
      const label = n.name ? `${nodeKindEs(n)} «${cleanSingleLine(n.name)}»` : nodeKindEs(n);
      const extra = geom ? `, ${geom}` : "";
      return `[Selección: ${label} (id: ${n.id}${extra})] `;
    }

    const preview = liveNodes
      .slice(0, 5)
      .map((n) => `${nodeDisplayName(n)} (${n.id})`)
      .join(", ");
    const more = liveNodes.length > 5 ? ` y ${liveNodes.length - 5} más` : "";
    return `[Selección (${liveNodes.length}): ${preview}${more}${geom ? ` · caja: ${geom}` : ""}] `;
  }

  const liveLayers = pickedLayers
    .map((id) => doc.layers.find((l) => l.id === id))
    .filter((l): l is Layer => l !== undefined);
  if (liveLayers.length === 1) {
    const l = liveLayers[0]!;
    return formatLayerMention(l);
  }
  if (liveLayers.length > 1) {
    const list = liveLayers.map((l) => `«${cleanSingleLine(l.name)}» (${l.id})`).join(", ");
    return `[Capas (${liveLayers.length}): ${list}] `;
  }
  return null;
}

export function formatNodeMention(node: SceneNode): string {
  const name = node.name ? `«${cleanSingleLine(node.name)}» ` : "";
  return `[Objeto ${name}(id: ${node.id}, tipo: ${node.type})] `;
}

export function formatLayerMention(layer: Layer): string {
  return `[Capa «${cleanSingleLine(layer.name)}» (id: ${layer.id}, ${layer.children.length} objetos)] `;
}

export function formatVariableMention(v: Variable): string {
  let val: string;
  if (v.type === "text") {
    const clean = cleanSingleLine(v.value);
    val = `"${clean.length > 40 ? `${clean.slice(0, 39)}…` : clean}"`;
  } else if (v.type === "number") {
    val = String(v.value);
  } else if (v.type === "color") {
    val =
      v.value.space === "cmyk"
        ? `CMYK(${v.value.c},${v.value.m},${v.value.y},${v.value.k})`
        : `RGB(${v.value.r},${v.value.g},${v.value.b})`;
  } else {
    val = `asset:${v.value}`;
  }
  return `[Variable {{${v.name}}} (${v.type}) = ${val}] `;
}

export function formatPreviewContext(pngPath: string, width: number, height: number, dpi: number): string {
  return `[Vista previa PNG: ${pngPath} (${width}×${height} px @ ${dpi} dpi)] `;
}

export type MentionCandidate = {
  key: string;
  kind: "layer" | "node" | "variable";
  label: string;
  meta: string;
  mention: string;
};

/** Flattens a document's layers, objects, and variables for the quick `@ Mencionar` picker. */
export function collectMentionCandidates(doc: VectorDocument | null): MentionCandidate[] {
  if (doc === null) return [];
  const out: MentionCandidate[] = [];

  const walk = (nodes: readonly SceneNode[], layerName: string) => {
    for (let i = nodes.length - 1; i >= 0; i--) {
      const n = nodes[i]!;
      out.push({
        key: `node:${n.id}`,
        kind: "node",
        label: nodeDisplayName(n),
        meta: `${nodeKindEs(n)} · ${layerName}`,
        mention: formatNodeMention(n),
      });
      if (n.type === "group") walk(n.children, layerName);
    }
  };

  for (let i = doc.layers.length - 1; i >= 0; i--) {
    const layer = doc.layers[i]!;
    out.push({
      key: `layer:${layer.id}`,
      kind: "layer",
      label: layer.name,
      meta: `Capa · ${layer.children.length} obj`,
      mention: formatLayerMention(layer),
    });
    walk(layer.children, layer.name);
  }

  for (const v of doc.variables) {
    out.push({
      key: `var:${v.name}`,
      kind: "variable",
      label: `{{${v.name}}}`,
      meta: `Variable · ${v.type}`,
      mention: formatVariableMention(v),
    });
  }

  return out;
}

// ---------- Cross-panel drag & mention event bus ----------

export type PointerDragMention = {
  label: string;
  text: string;
  over: boolean;
};

type MentionListener = (payload: { label: string; text: string }) => void;
type DragListener = (state: PointerDragMention | null) => void;

const mentionListeners = new Set<MentionListener>();
const dragListeners = new Set<DragListener>();
let currentDragMention: PointerDragMention | null = null;

/** Checks whether `(clientX, clientY)` sits inside an active Agent terminal dropzone element. */
export function isOverAgentDropzone(clientX: number, clientY: number): boolean {
  if (typeof document === "undefined") return false;
  const zones = document.querySelectorAll<HTMLElement>('[data-agent-dropzone="true"]');
  for (const z of zones) {
    const r = z.getBoundingClientRect();
    if (r.width > 0 && r.height > 0 && clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom) {
      return true;
    }
  }
  return false;
}

export const agentMentionBus = {
  emitMention(label: string, text: string): void {
    for (const fn of [...mentionListeners]) fn({ label, text });
  },
  onMention(fn: MentionListener): () => void {
    mentionListeners.add(fn);
    return () => void mentionListeners.delete(fn);
  },
  setPointerDrag(state: PointerDragMention | null): void {
    const same =
      currentDragMention?.label === state?.label &&
      currentDragMention?.text === state?.text &&
      currentDragMention?.over === state?.over;
    if (same) return;
    currentDragMention = state;
    for (const fn of [...dragListeners]) fn(state);
  },
  getPointerDrag(): PointerDragMention | null {
    return currentDragMention;
  },
  onPointerDrag(fn: DragListener): () => void {
    dragListeners.add(fn);
    return () => void dragListeners.delete(fn);
  },
};
