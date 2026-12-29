import {
  applyCommand,
  applyToPoint,
  convertColor,
  createGroup,
  createPath,
  createText,
  findNode,
  invert,
  isEditable,
  newId,
  nodeBounds,
  nodeWorldMatrix,
  rgb,
  type Color,
  type Command,
  type DimensionAnchor,
  type DimensionMeta,
  type GroupNode,
  type PathNode,
  type Point,
  type SceneNode,
  type TextNode,
  type VectorDocument,
} from "@vector/core";
import { mmShort } from "../view/format";

export const DIM_LINE = "cota-linea";
export const DIM_EXT = "cota-ext";
export const DIM_ARROWS = "cota-flechas";
export const DIM_TEXT = "cota-texto";

const MM_PER_PT = 25.4 / 72;
const ANCHOR_TOL_MM = 0.75;

export type DimensionOptions = {
  color?: Color;
  fontSizePt?: number;
  fontFamily?: string;
  fontWeight?: number;
  fontStyle?: "normal" | "italic";
  lineWidthMm?: number;
};

export type DimensionFont = {
  family: string;
  weight: number;
  style: "normal" | "italic";
};

const PREFERRED_FAMILIES = [
  "Inter",
  "Noto Sans",
  "Helvetica Neue",
  "Helvetica",
  "Arial",
  "SF Pro Text",
  "SF Pro",
  "DejaVu Sans",
  "Liberation Sans",
];

/**
 * Picks a real available font face for a newly created dimension (cota), avoiding `FONT_NOT_FOUND`
 * on systems without Noto Sans (e.g. macOS). Checks `listFonts` first (preferring clean sans-serif
 * faces with regular weight), falling back to any existing text node font in `doc`, or Noto Sans 400.
 */
export async function resolveDimensionFont(
  doc: VectorDocument,
  listFonts?: () => Promise<{ family: string; faces: { weight: number; style: "normal" | "italic" }[] }[]>,
): Promise<DimensionFont> {
  if (listFonts) {
    try {
      const families = await listFonts();
      if (families.length > 0) {
        const chosen =
          PREFERRED_FAMILIES.map((name) => families.find((f) => f.family.toLowerCase() === name.toLowerCase())).find(
            Boolean,
          ) ?? families[0]!;
        const face =
          chosen.faces.find((f) => f.weight === 400 && f.style === "normal") ??
          chosen.faces.find((f) => f.style === "normal") ??
          chosen.faces[0];
        return {
          family: chosen.family,
          weight: face?.weight ?? 400,
          style: face?.style ?? "normal",
        };
      }
    } catch {
      // fall through to document/default fallback
    }
  }
  const walk = (nodes: readonly { type: string; font?: TextNode["font"]; children?: readonly unknown[] }[]): DimensionFont | null => {
    for (const n of nodes) {
      if (n.type === "text" && n.font) {
        return { family: n.font.family, weight: n.font.weight, style: n.font.style };
      }
      if (n.type === "group" && Array.isArray(n.children)) {
        const found = walk(n.children as typeof nodes);
        if (found) return found;
      }
    }
    return null;
  };
  for (const layer of doc.layers) {
    const found = walk(layer.children);
    if (found) return found;
  }
  return { family: "Noto Sans", weight: 400, style: "normal" };
}

export type DimensionInfo = {
  groupId: string;
  name: string;
  lengthMm: number;
  offsetMm: number;
  angleDeg: number;
  color: Color;
  fontSizePt: number;
  fontFamily: string;
  lineWidthMm: number;
  fromWorld: Point;
  toWorld: Point;
  handleWorld: Point;
  textCenterWorld: Point;
  lineId: string;
  extId: string;
  arrowsId: string;
  textId: string;
  meta?: DimensionMeta;
};

function normalizeDeg(deg: number): number {
  let d = ((deg % 360) + 540) % 360 - 180;
  if (d === -180) d = 180;
  return d;
}

/** Signed perpendicular distance (mm) from segment `from -> to` to `cursor` (matches group local Y axis). */
export function signedPerpOffset(from: Point, to: Point, cursor: Point): number {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) return 0;
  // Local +X is (dx/len, dy/len); local +Y is (-dy/len, dx/len) in Y-down coordinates.
  return (-dy * (cursor.x - from.x) + dx * (cursor.y - from.y)) / len;
}

export function isDimensionGroup(node: SceneNode): boolean {
  if (node.type !== "group" || node.clip) return false;
  if (node.dimension) return true;
  return node.children.some((c) => c.type === "path" && c.name === DIM_LINE);
}

/** True when `id` refers to a generated dimension (cota) group in `doc`. */
export function isDimensionNodeId(doc: VectorDocument, id: string): boolean {
  const node = findNode(doc, id)?.node;
  return node !== undefined && isDimensionGroup(node);
}

/**
 * True when `pagePoint` hits the dimension's number/label (or its center handle) within `padMm`.
 * Used so dragging the number smoothly extends/shortens the dimension's extension lines without moving/scaling it.
 */
export function isOverDimensionNumber(
  doc: VectorDocument,
  dim: DimensionInfo,
  pagePoint: Point,
  measureText: (n: TextNode) => { x: number; y: number; width: number; height: number },
  padMm: number,
): boolean {
  const textBox = nodeBounds(doc, dim.textId, measureText);
  if (
    textBox &&
    pagePoint.x >= textBox.x - padMm &&
    pagePoint.x <= textBox.x + textBox.width + padMm &&
    pagePoint.y >= textBox.y - padMm &&
    pagePoint.y <= textBox.y + textBox.height + padMm
  ) {
    return true;
  }
  const hitR = Math.max(padMm * 2, 2.5);
  if (Math.hypot(pagePoint.x - dim.textCenterWorld.x, pagePoint.y - dim.textCenterWorld.y) <= hitR) {
    return true;
  }
  return Math.hypot(pagePoint.x - dim.handleWorld.x, pagePoint.y - dim.handleWorld.y) <= hitR;
}

/**
 * Finds the best geometric anchor on an editable non-dimension shape in `doc` matching `worldPoint`
 * within `tolMm`. Corners, vertices, midpoints and centers take priority over generic edge/interior hits.
 */
export function findDimensionAnchor(
  doc: VectorDocument,
  worldPoint: Point,
  tolMm = ANCHOR_TOL_MM,
): DimensionAnchor | undefined {
  let best: { anchor: DimensionAnchor; dist: number; priority: number } | null = null;

  const consider = (anchor: DimensionAnchor, dist: number, priority: number) => {
    if (dist > tolMm) return;
    if (!best || priority < best.priority || (priority === best.priority && dist <= best.dist)) {
      best = { anchor, dist, priority };
    }
  };

  const visit = (nodes: readonly SceneNode[]) => {
    for (const node of nodes) {
      if (!node.visible || node.locked) continue;
      if (isDimensionGroup(node)) continue;
      if (node.type === "group") {
        visit(node.children);
        continue;
      }
      if (!isEditable(doc, node.id)) continue;

      const world = nodeWorldMatrix(doc, node.id);
      const inv = invert(world);
      if (!inv) continue;

      if (node.type === "rect" || node.type === "ellipse" || node.type === "image" || node.type === "reference" || node.type === "text") {
        const w = node.width;
        const h = node.height;
        if (w < 1e-6 && h < 1e-6) continue;
        // Key normalized points: 4 corners, 4 edge midpoints, center (priority 0 = exact key anchor).
        const keyRatios: [number, number][] = [
          [0, 0],
          [1, 0],
          [1, 1],
          [0, 1],
          [0.5, 0],
          [1, 0.5],
          [0.5, 1],
          [0, 0.5],
          [0.5, 0.5],
        ];
        for (const [rx, ry] of keyRatios) {
          const wp = applyToPoint(world, { x: rx * w, y: ry * h });
          const d = Math.hypot(wp.x - worldPoint.x, wp.y - worldPoint.y);
          consider({ nodeId: node.id, mode: "ratio", x: rx, y: ry }, d, 0);
        }
        // Any point on/inside the box edges (priority 1).
        const lp = applyToPoint(inv, worldPoint);
        const clampedX = Math.max(0, Math.min(w, lp.x));
        const clampedY = Math.max(0, Math.min(h, lp.y));
        const onBoxWorld = applyToPoint(world, { x: clampedX, y: clampedY });
        const dBox = Math.hypot(onBoxWorld.x - worldPoint.x, onBoxWorld.y - worldPoint.y);
        if (dBox <= tolMm) {
          consider(
            {
              nodeId: node.id,
              mode: "ratio",
              x: w > 1e-6 ? clampedX / w : 0,
              y: h > 1e-6 ? clampedY / h : 0,
            },
            dBox,
            1,
          );
        }
      } else if (node.type === "line") {
        const [p0, p1] = node.points;
        const w0 = applyToPoint(world, p0);
        const w1 = applyToPoint(world, p1);
        consider({ nodeId: node.id, mode: "linePoint", x: 0, y: 0, point: 0 }, Math.hypot(w0.x - worldPoint.x, w0.y - worldPoint.y), 0);
        consider({ nodeId: node.id, mode: "linePoint", x: 1, y: 0, point: 1 }, Math.hypot(w1.x - worldPoint.x, w1.y - worldPoint.y), 0);
        // Closest point on line segment.
        const dx = w1.x - w0.x;
        const dy = w1.y - w0.y;
        const len2 = dx * dx + dy * dy;
        if (len2 > 1e-9) {
          const t = Math.max(0, Math.min(1, ((worldPoint.x - w0.x) * dx + (worldPoint.y - w0.y) * dy) / len2));
          const cx = w0.x + dx * t;
          const cy = w0.y + dy * t;
          consider({ nodeId: node.id, mode: "ratio", x: t, y: 0 }, Math.hypot(cx - worldPoint.x, cy - worldPoint.y), 1);
        }
      } else if (node.type === "path") {
        for (let si = 0; si < node.subpaths.length; si++) {
          const sp = node.subpaths[si]!;
          for (let pi = 0; pi < sp.points.length; pi++) {
            const pt = sp.points[pi]!;
            const wp = applyToPoint(world, pt);
            const d = Math.hypot(wp.x - worldPoint.x, wp.y - worldPoint.y);
            consider({ nodeId: node.id, mode: "pathPoint", x: pt.x, y: pt.y, subpath: si, point: pi }, d, 0);
          }
          // Check midpoints of straight edges between consecutive vertices.
          const segCount = sp.closed ? sp.points.length : Math.max(0, sp.points.length - 1);
          for (let pi = 0; pi < segCount; pi++) {
            const a = sp.points[pi]!;
            const b = sp.points[(pi + 1) % sp.points.length]!;
            const wa = applyToPoint(world, a);
            const wb = applyToPoint(world, b);
            const dx = wb.x - wa.x;
            const dy = wb.y - wa.y;
            const len2 = dx * dx + dy * dy;
            if (len2 > 1e-9) {
              const t = Math.max(0, Math.min(1, ((worldPoint.x - wa.x) * dx + (worldPoint.y - wa.y) * dy) / len2));
              const cx = wa.x + dx * t;
              const cy = wa.y + dy * t;
              const d = Math.hypot(cx - worldPoint.x, cy - worldPoint.y);
              if (d <= tolMm) {
                const local = applyToPoint(inv, { x: cx, y: cy });
                consider({ nodeId: node.id, mode: "local", x: local.x, y: local.y }, d, 1);
              }
            }
          }
        }
      }
    }
  };

  for (const layer of doc.layers) {
    if (!layer.visible || layer.locked) continue;
    visit(layer.children);
  }
  return (best as { anchor: DimensionAnchor; dist: number; priority: number } | null)?.anchor;
}

/** Resolves a `DimensionAnchor` back to current world coordinates (or `fallback` if node was deleted). */
export function resolveDimensionAnchor(
  doc: VectorDocument,
  anchor: DimensionAnchor | undefined,
  fallback: Point,
): Point {
  if (!anchor) return fallback;
  const found = findNode(doc, anchor.nodeId);
  if (!found) return fallback;
  const node = found.node;
  const world = nodeWorldMatrix(doc, node.id);

  if (anchor.mode === "ratio") {
    if (node.type === "rect" || node.type === "ellipse" || node.type === "image" || node.type === "reference" || node.type === "text") {
      return applyToPoint(world, { x: anchor.x * node.width, y: anchor.y * node.height });
    }
    if (node.type === "line") {
      const [p0, p1] = node.points;
      const t = anchor.x;
      return applyToPoint(world, { x: p0.x + (p1.x - p0.x) * t, y: p0.y + (p1.y - p0.y) * t });
    }
  }
  if (anchor.mode === "linePoint" && node.type === "line") {
    const pt = node.points[anchor.point === 1 ? 1 : 0];
    return applyToPoint(world, pt);
  }
  if (anchor.mode === "pathPoint" && node.type === "path") {
    const sp = node.subpaths[anchor.subpath ?? 0];
    const pt = sp?.points[anchor.point ?? 0];
    if (pt) return applyToPoint(world, pt);
  }
  return applyToPoint(world, { x: anchor.x, y: anchor.y });
}

function buildDimensionGeometry(
  lengthMm: number,
  offsetMm: number,
  angleDeg: number,
  fontSizePt: number,
) {
  const L = Math.max(0.01, lengthMm);
  const gap = 1.5;
  const overhang = 2.0;
  const arrowLen = Math.min(3.2, Math.max(1.0, L * 0.22));
  const arrowHalf = arrowLen * 0.36;
  const textH = fontSizePt * MM_PER_PT;
  const normAngle = normalizeDeg(angleDeg);
  const flipText = Math.abs(normAngle) > 90;

  // Extension lines (from measured points A=(0,0) and B=(L,0) out to offsetMm + overhang).
  const absOff = Math.abs(offsetMm);
  const extSubpaths: PathNode["subpaths"] = [];
  if (absOff > 0.35) {
    const sign = offsetMm >= 0 ? 1 : -1;
    const startY = absOff > gap + 0.5 ? sign * gap : 0;
    const endY = offsetMm + sign * overhang;
    extSubpaths.push(
      {
        closed: false,
        points: [
          { x: 0, y: startY, in: null, out: null, kind: "corner" },
          { x: 0, y: endY, in: null, out: null, kind: "corner" },
        ],
      },
      {
        closed: false,
        points: [
          { x: L, y: startY, in: null, out: null, kind: "corner" },
          { x: L, y: endY, in: null, out: null, kind: "corner" },
        ],
      },
    );
  }

  // Main dimension line at local y = offsetMm.
  const lineSubpaths: PathNode["subpaths"] = [
    {
      closed: false,
      points: [
        { x: 0, y: 0, in: null, out: null, kind: "corner" },
        { x: L, y: 0, in: null, out: null, kind: "corner" },
      ],
    },
  ];

  // Filled triangular arrowheads at (0, 0) and (L, 0) inside the arrow node at y = offsetMm.
  const arrowSubpaths: PathNode["subpaths"] = [
    {
      closed: true,
      points: [
        { x: 0, y: 0, in: null, out: null, kind: "corner" },
        { x: arrowLen, y: -arrowHalf, in: null, out: null, kind: "corner" },
        { x: arrowLen, y: arrowHalf, in: null, out: null, kind: "corner" },
      ],
    },
    {
      closed: true,
      points: [
        { x: L, y: 0, in: null, out: null, kind: "corner" },
        { x: L - arrowLen, y: -arrowHalf, in: null, out: null, kind: "corner" },
        { x: L - arrowLen, y: arrowHalf, in: null, out: null, kind: "corner" },
      ],
    },
  ];

  // Place label on the outer side of the dimension line (or above when offset ≈ 0) so it never collides.
  const textSide = Math.abs(offsetMm) < 0.35 ? (flipText ? 1 : -1) : offsetMm >= 0 ? 1 : -1;
  const textY = offsetMm + textSide * (textH * 0.5 + 1.3);

  return {
    lineSubpaths,
    extSubpaths,
    arrowSubpaths,
    textPos: { x: L / 2, y: textY },
    textRotation: flipText ? 180 : 0,
    label: `${mmShort(L)} mm`,
  };
}

/** Suggests the next free `"Cota N"` name (`Cota 1`, `Cota 2`, ...) across `doc`. */
export function nextDimensionName(doc: VectorDocument): string {
  const used = new Set<string>();
  const visit = (nodes: readonly SceneNode[]) => {
    for (const n of nodes) {
      if (n.type === "group") {
        if (isDimensionGroup(n) && n.name) used.add(n.name.trim().toLowerCase());
        visit(n.children);
      }
    }
  };
  for (const layer of doc.layers) visit(layer.children);
  let n = 1;
  while (used.has(`cota ${n}`)) n++;
  return `Cota ${n}`;
}

/**
 * Builds an editable, associative vector `GroupNode` representing a technical dimension (cota)
 * between `from` and `to` with perpendicular extension `offsetMm`. Automatically attaches
 * associative anchors to any underlying shapes at `from` / `to`.
 */
export function createDimensionGroup(
  from: Point,
  to: Point,
  offsetMm: number,
  doc: VectorDocument,
  opts: DimensionOptions = {},
): GroupNode {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const lengthMm = Math.max(0.01, Math.hypot(dx, dy));
  const angleDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
  const mode = doc.colorMode;
  const color = convertColor(opts.color ?? rgb(24, 34, 48), mode);
  const fontSizePt = opts.fontSizePt ?? 9;
  const fontFamily = opts.fontFamily ?? "Noto Sans";
  const fontWeight = opts.fontWeight ?? 400;
  const fontStyle = opts.fontStyle ?? "normal";
  const lineWidthMm = opts.lineWidthMm ?? 0.3;

  const anchorA = findDimensionAnchor(doc, from);
  const anchorB = findDimensionAnchor(doc, to);
  const meta: DimensionMeta = {
    from: { x: from.x, y: from.y },
    to: { x: to.x, y: to.y },
    offsetMm,
    ...(anchorA ? { anchorA } : {}),
    ...(anchorB ? { anchorB } : {}),
  };

  const geom = buildDimensionGeometry(lengthMm, offsetMm, angleDeg, fontSizePt);
  const strokeStyle = { color, width: lineWidthMm, cap: "round" as const, join: "round" as const, dash: [] };

  const extNode = createPath(
    {
      name: DIM_EXT,
      transform: { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 },
      style: { fill: null, stroke: { ...strokeStyle, width: Math.max(0.15, lineWidthMm * 0.85) } },
      subpaths: geom.extSubpaths,
    },
    mode,
  );

  const lineNode = createPath(
    {
      name: DIM_LINE,
      transform: { x: 0, y: offsetMm, rotation: 0, scaleX: 1, scaleY: 1 },
      style: { fill: null, stroke: strokeStyle },
      subpaths: geom.lineSubpaths,
    },
    mode,
  );

  const arrowsNode = createPath(
    {
      name: DIM_ARROWS,
      transform: { x: 0, y: offsetMm, rotation: 0, scaleX: 1, scaleY: 1 },
      style: { fill: color, stroke: null },
      subpaths: geom.arrowSubpaths,
    },
    mode,
  );

  const textNode = createText(
    {
      name: DIM_TEXT,
      content: geom.label,
      mode: "point",
      align: "center",
      verticalAlign: "middle",
      font: { family: fontFamily, weight: fontWeight, style: fontStyle, size: fontSizePt },
      transform: { x: geom.textPos.x, y: geom.textPos.y, rotation: geom.textRotation, scaleX: 1, scaleY: 1 },
      style: { fill: color, stroke: null },
    },
    mode,
  );

  return createGroup([extNode, lineNode, arrowsNode, textNode], {
    id: newId(),
    name: nextDimensionName(doc),
    dimension: meta,
    transform: { x: from.x, y: from.y, rotation: angleDeg, scaleX: 1, scaleY: 1 },
  });
}

/** Recognizes a dimension `GroupNode` and extracts its geometry, offset, and world handle point. */
export function readDimensionInfo(doc: VectorDocument, groupId: string): DimensionInfo | null {
  const found = findNode(doc, groupId);
  if (!found || found.node.type !== "group" || found.node.clip) return null;
  const g = found.node;
  const line = g.children.find((c): c is PathNode => c.type === "path" && c.name === DIM_LINE);
  const ext = g.children.find((c): c is PathNode => c.type === "path" && c.name === DIM_EXT);
  const arrows = g.children.find((c): c is PathNode => c.type === "path" && c.name === DIM_ARROWS);
  const text = g.children.find((c): c is TextNode => c.type === "text" && c.name === DIM_TEXT);
  if (!line || !ext || !arrows || !text) return null;
  const pts = line.subpaths[0]?.points;
  if (!pts || pts.length < 2) return null;
  const lengthMm = Math.hypot(pts[1]!.x - pts[0]!.x, pts[1]!.y - pts[0]!.y);
  if (lengthMm < 1e-4) return null;

  const offsetMm = line.transform.y;
  const world = nodeWorldMatrix(doc, g.id);
  const fromWorld = applyToPoint(world, { x: 0, y: 0 });
  const toWorld = applyToPoint(world, { x: lengthMm, y: 0 });
  const handleWorld = applyToPoint(world, { x: lengthMm / 2, y: offsetMm });
  const textCenterWorld = applyToPoint(world, { x: text.transform.x, y: text.transform.y });
  const angleDeg = (Math.atan2(toWorld.y - fromWorld.y, toWorld.x - fromWorld.x) * 180) / Math.PI;
  const color = line.style.stroke?.color ?? text.style.fill ?? convertColor(rgb(24, 34, 48), doc.colorMode);

  return {
    groupId: g.id,
    name: g.name?.trim() || "Cota",
    lengthMm,
    offsetMm,
    angleDeg,
    color,
    fontSizePt: text.font.size,
    fontFamily: text.font.family,
    lineWidthMm: line.style.stroke?.width ?? 0.3,
    fromWorld,
    toWorld,
    handleWorld,
    textCenterWorld,
    lineId: line.id,
    extId: ext.id,
    arrowsId: arrows.id,
    textId: text.id,
    ...(g.dimension ? { meta: g.dimension } : {}),
  };
}

/**
 * Builds undoable commands updating an existing dimension's perpendicular extension distance
 * (`nextOffsetMm`) while preserving its IDs, anchors, styling, color, font, and group transform.
 */
export function updateDimensionOffsetCommands(
  doc: VectorDocument,
  groupId: string,
  nextOffsetMm: number,
): Command[] {
  if (!Number.isFinite(nextOffsetMm) || !isEditable(doc, groupId)) return [];
  const info = readDimensionInfo(doc, groupId);
  if (!info) return [];
  const rounded = Math.round(nextOffsetMm * 100) / 100;
  if (Math.abs(rounded - info.offsetMm) < 1e-4) return [];

  const geom = buildDimensionGeometry(info.lengthMm, rounded, info.angleDeg, info.fontSizePt);
  const cmds: Command[] = [];

  if (info.meta) {
    cmds.push({
      type: "updateNode",
      id: info.groupId,
      patch: { dimension: { ...info.meta, offsetMm: rounded } },
    });
  }

  cmds.push(
    {
      type: "updateNode",
      id: info.extId,
      patch: { subpaths: geom.extSubpaths },
    },
    {
      type: "updateNode",
      id: info.lineId,
      patch: { transform: { x: 0, y: rounded, rotation: 0, scaleX: 1, scaleY: 1 } },
    },
    {
      type: "updateNode",
      id: info.arrowsId,
      patch: { transform: { x: 0, y: rounded, rotation: 0, scaleX: 1, scaleY: 1 } },
    },
    {
      type: "updateNode",
      id: info.textId,
      patch: {
        transform: {
          x: geom.textPos.x,
          y: geom.textPos.y,
          rotation: geom.textRotation,
          scaleX: 1,
          scaleY: 1,
        },
      },
    },
  );
  return cmds;
}

// ---------- Associative dimension auto-sync ----------

function collectCommandNodeIds(commands: readonly Command[], out: Set<string>): void {
  for (const c of commands) {
    if (c.type === "updateNode" || c.type === "moveNode" || c.type === "deleteNode") {
      out.add(c.id);
    } else if (c.type === "batch") {
      collectCommandNodeIds(c.commands, out);
    }
  }
}

function collectAssociativeDimensionIds(doc: VectorDocument): string[] {
  const ids: string[] = [];
  const visit = (nodes: readonly SceneNode[]) => {
    for (const n of nodes) {
      if (n.type === "group") {
        if (n.dimension && (n.dimension.anchorA || n.dimension.anchorB)) ids.push(n.id);
        visit(n.children);
      }
    }
  };
  for (const layer of doc.layers) visit(layer.children);
  return ids;
}

function isNodeOrAncestorTouched(doc: VectorDocument, nodeId: string, touched: ReadonlySet<string>): boolean {
  let cur: string | null = nodeId;
  while (cur) {
    if (touched.has(cur)) return true;
    const found = findNode(doc, cur);
    if (!found || !("type" in found.parent)) break;
    cur = found.parent.id;
  }
  return false;
}

/**
 * Generates `updateNode` commands to re-sync all associative dimensions in `docAfter` whose anchored
 * shapes were modified in `touchedIds` (or all associative dimensions if `touchedIds` is omitted).
 */
export function syncDimensionsCommands(
  docAfter: VectorDocument,
  touchedIds?: ReadonlySet<string>,
): Command[] {
  const dimIds = collectAssociativeDimensionIds(docAfter);
  if (dimIds.length === 0) return [];

  const cmds: Command[] = [];
  for (const dimId of dimIds) {
    if (!isEditable(docAfter, dimId)) continue;
    const info = readDimensionInfo(docAfter, dimId);
    const meta = info?.meta;
    if (!info || !meta) continue;

    if (touchedIds) {
      const aTouched = meta.anchorA ? isNodeOrAncestorTouched(docAfter, meta.anchorA.nodeId, touchedIds) : false;
      const bTouched = meta.anchorB ? isNodeOrAncestorTouched(docAfter, meta.anchorB.nodeId, touchedIds) : false;
      if (!aTouched && !bTouched) continue;
    }

    const nextFrom = resolveDimensionAnchor(docAfter, meta.anchorA, meta.from);
    const nextTo = resolveDimensionAnchor(docAfter, meta.anchorB, meta.to);
    const movedA = Math.hypot(nextFrom.x - info.fromWorld.x, nextFrom.y - info.fromWorld.y);
    const movedB = Math.hypot(nextTo.x - info.toWorld.x, nextTo.y - info.toWorld.y);
    if (movedA < 1e-4 && movedB < 1e-4) continue;

    // Convert world endpoints into the dimension group's parent coordinate space (identity for top-level layers).
    const found = findNode(docAfter, dimId);
    let localFrom = nextFrom;
    let localTo = nextTo;
    if (found && "type" in found.parent && found.parent.type === "group") {
      const invParent = invert(nodeWorldMatrix(docAfter, found.parent.id));
      if (invParent) {
        localFrom = applyToPoint(invParent, nextFrom);
        localTo = applyToPoint(invParent, nextTo);
      }
    }

    const dx = localTo.x - localFrom.x;
    const dy = localTo.y - localFrom.y;
    const nextLen = Math.max(0.01, Math.hypot(dx, dy));
    const nextAngle = (Math.atan2(dy, dx) * 180) / Math.PI;
    const nextWorldAngle = (Math.atan2(nextTo.y - nextFrom.y, nextTo.x - nextFrom.x) * 180) / Math.PI;
    const geom = buildDimensionGeometry(nextLen, info.offsetMm, nextWorldAngle, info.fontSizePt);

    const nextMeta: DimensionMeta = {
      ...meta,
      from: { x: nextFrom.x, y: nextFrom.y },
      to: { x: nextTo.x, y: nextTo.y },
      offsetMm: info.offsetMm,
    };

    cmds.push(
      {
        type: "updateNode",
        id: info.groupId,
        patch: {
          dimension: nextMeta,
          transform: { x: localFrom.x, y: localFrom.y, rotation: nextAngle, scaleX: 1, scaleY: 1 },
        },
      },
      {
        type: "updateNode",
        id: info.extId,
        patch: { subpaths: geom.extSubpaths },
      },
      {
        type: "updateNode",
        id: info.lineId,
        patch: {
          transform: { x: 0, y: info.offsetMm, rotation: 0, scaleX: 1, scaleY: 1 },
          subpaths: geom.lineSubpaths,
        },
      },
      {
        type: "updateNode",
        id: info.arrowsId,
        patch: {
          transform: { x: 0, y: info.offsetMm, rotation: 0, scaleX: 1, scaleY: 1 },
          subpaths: geom.arrowSubpaths,
        },
      },
      {
        type: "updateNode",
        id: info.textId,
        patch: {
          content: geom.label,
          transform: {
            x: geom.textPos.x,
            y: geom.textPos.y,
            rotation: geom.textRotation,
            scaleX: 1,
            scaleY: 1,
          },
        },
      },
    );
  }
  return cmds;
}

/**
 * Appends associative dimension sync commands when `commands` modify shapes anchored by any cota
 * in `docBefore`. Fast O(1) no-op when the document has no associative dimensions.
 */
export function withSyncedDimensions(docBefore: VectorDocument, commands: Command[]): Command[] {
  if (commands.length === 0) return commands;
  if (collectAssociativeDimensionIds(docBefore).length === 0) return commands;
  const touched = new Set<string>();
  collectCommandNodeIds(commands, touched);
  if (touched.size === 0) return commands;
  try {
    const docAfter = applyCommand(docBefore, { type: "batch", commands }).doc;
    const sync = syncDimensionsCommands(docAfter, touched);
    return sync.length > 0 ? [...commands, ...sync] : commands;
  } catch {
    return commands;
  }
}

/** Computes sync commands for an already-applied preview document `docAfter`. */
export function syncPreviewDimensions(
  docBefore: VectorDocument,
  docAfter: VectorDocument,
  previewCommands: readonly Command[],
): Command[] {
  if (previewCommands.length === 0) return [];
  if (collectAssociativeDimensionIds(docBefore).length === 0) return [];
  const touched = new Set<string>();
  collectCommandNodeIds(previewCommands, touched);
  if (touched.size === 0) return [];
  return syncDimensionsCommands(docAfter, touched);
}
