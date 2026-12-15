import type { GroupNode, Layer, SceneNode, VectorDocument } from "./types";

export type Container = Layer | GroupNode;
export type Found = { node: SceneNode; parent: Container; index: number };

function findInChildren(parent: Container, id: string): Found | null {
  const kids = parent.children;
  for (let i = 0; i < kids.length; i++) {
    const node = kids[i]!;
    if (node.id === id) return { node, parent, index: i };
    if (node.type === "group") {
      const r = findInChildren(node, id);
      if (r) return r;
    }
  }
  return null;
}

/** Searches scene nodes only; layer ids return null. */
export function findNode(doc: VectorDocument, id: string): Found | null {
  for (const layer of doc.layers) {
    const r = findInChildren(layer, id);
    if (r) return r;
  }
  return null;
}

function findGroup(parent: Container, id: string): GroupNode | null {
  for (const node of parent.children) {
    if (node.type !== "group") continue;
    if (node.id === id) return node;
    const r = findGroup(node, id);
    if (r) return r;
  }
  return null;
}

/** Layer or group with this id. */
export function findContainer(doc: VectorDocument, id: string): Container | null {
  for (const layer of doc.layers) {
    if (layer.id === id) return layer;
    const r = findGroup(layer, id);
    if (r) return r;
  }
  return null;
}

/** Pre-order: a group is visited before its children. */
export function walkNodes(doc: VectorDocument, fn: (n: SceneNode, parent: Container) => void): void {
  const visit = (parent: Container) => {
    for (const node of parent.children) {
      fn(node, parent);
      if (node.type === "group") visit(node);
    }
  };
  for (const layer of doc.layers) visit(layer);
}

/** Pre-order over visible layers and visible nodes; with `skipClipMasks`, skips a clip group's mask child. */
export function walkVisibleNodes(
  doc: VectorDocument,
  fn: (n: SceneNode, parent: Container) => void,
  opts: { skipClipMasks?: boolean } = {},
): void {
  const visit = (parent: Container, children: readonly SceneNode[]) => {
    for (const node of children) {
      if (!node.visible) continue;
      fn(node, parent);
      if (node.type === "group") {
        visit(node, node.clip && opts.skipClipMasks ? node.children.slice(1) : node.children);
      }
    }
  };
  for (const layer of doc.layers) {
    if (layer.visible) visit(layer, layer.children);
  }
}

type ChildrenEdit = (children: SceneNode[]) => SceneNode[];

// Returns new children with the container `id` (a group below `children`) edited, or null if absent.
function editInChildren(children: SceneNode[], id: string, edit: ChildrenEdit): SceneNode[] | null {
  for (let i = 0; i < children.length; i++) {
    const node = children[i]!;
    if (node.type !== "group") continue;
    let next: SceneNode[] | null;
    if (node.id === id) next = edit(node.children);
    else next = editInChildren(node.children, id, edit);
    if (next) {
      const out = children.slice();
      out[i] = { ...node, children: next };
      return out;
    }
  }
  return null;
}

// Copies only the root->container path. Throws NODE_NOT_FOUND if no container has this id.
function editContainer(doc: VectorDocument, id: string, edit: ChildrenEdit): VectorDocument {
  for (let i = 0; i < doc.layers.length; i++) {
    const layer = doc.layers[i]!;
    const next = layer.id === id ? edit(layer.children) : editInChildren(layer.children, id, edit);
    if (next) {
      const layers = doc.layers.slice();
      layers[i] = { ...layer, children: next };
      return { ...doc, layers };
    }
  }
  throw new Error("NODE_NOT_FOUND");
}

function mustFind(doc: VectorDocument, id: string): Found {
  const f = findNode(doc, id);
  if (!f) throw new Error("NODE_NOT_FOUND");
  return f;
}

export function updateNodeIn(doc: VectorDocument, id: string, fn: (n: SceneNode) => SceneNode): VectorDocument {
  const { parent, index } = mustFind(doc, id);
  return editContainer(doc, parent.id, (kids) => {
    const out = kids.slice();
    out[index] = fn(kids[index]!);
    return out;
  });
}

export function insertNodeIn(doc: VectorDocument, parentId: string, index: number, node: SceneNode): VectorDocument {
  if (!findContainer(doc, parentId)) {
    if (findNode(doc, parentId)) throw new Error("INVALID_PARENT");
    throw new Error("NODE_NOT_FOUND");
  }
  return editContainer(doc, parentId, (kids) => {
    const at = Math.min(Math.max(index, 0), kids.length);
    return [...kids.slice(0, at), node, ...kids.slice(at)];
  });
}

export function removeNodeIn(doc: VectorDocument, id: string): VectorDocument {
  const { parent, index } = mustFind(doc, id);
  return editContainer(doc, parent.id, (kids) => [...kids.slice(0, index), ...kids.slice(index + 1)]);
}
