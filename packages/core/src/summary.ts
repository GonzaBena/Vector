import { nodeBounds, type Box } from "./geometry/bounds";
import type { Artboard, Binding, Bleed, SceneNode, Variable, VectorDocument } from "./model/types";
import type { FontLibrary } from "./text/fonts";
import { resolveDocument } from "./variables/resolve";

export type SummaryNode = {
  id: string;
  type: string;
  name?: string;
  visible: boolean;
  locked: boolean;
  bounds: Box | null;
  text?: string;
  bindings?: Binding[];
  children?: SummaryNode[];
};

export type DocumentSummary = {
  name: string;
  colorMode: VectorDocument["colorMode"];
  page: { width: number; height: number };
  /** Present only when the document has a bleed (mm per side). */
  bleed?: Bleed;
  /** Present only with more than one artboard (the first is the page, at 0,0). */
  artboards: Artboard[];
  variables: Variable[];
  assets: { id: string; kind: string; name: string }[];
  layers: SummaryNode[];
};

/** Compact, resolved overview of a document: what an agent needs to navigate it. Bounds are page-space mm. */
export function summarizeDocument(doc: VectorDocument, fonts?: FontLibrary): DocumentSummary {
  const resolved = resolveDocument(doc, fonts);
  const rdoc = resolved.doc;

  const summarize = (n: SceneNode): SummaryNode => {
    const out: SummaryNode = {
      id: n.id,
      type: n.type,
      visible: n.visible,
      locked: n.locked,
      bounds: null,
    };
    if (n.name !== undefined) out.name = n.name;
    if (n.type === "text") {
      out.text = n.content;
      const layout = resolved.layouts.get(n.id);
      out.bounds = layout ? nodeBounds(rdoc, n.id, () => layout.bounds) : null;
    } else {
      out.bounds = nodeBounds(rdoc, n.id);
    }
    if (n.bindings.length > 0) out.bindings = n.bindings;
    if (n.type === "group") out.children = n.children.map(summarize);
    return out;
  };

  return {
    name: rdoc.name,
    colorMode: rdoc.colorMode,
    page: { ...rdoc.page },
    ...(rdoc.bleed ? { bleed: { ...rdoc.bleed } } : {}),
    artboards: rdoc.artboards.map((a) => ({ ...a })),
    variables: rdoc.variables,
    assets: Object.values(rdoc.assets).map((a) => ({ id: a.id, kind: a.kind, name: a.name })),
    layers: rdoc.layers.map((l) => ({
      id: l.id,
      type: "layer",
      name: l.name,
      visible: l.visible,
      locked: l.locked,
      bounds: null,
      children: l.children.map(summarize),
    })),
  };
}
