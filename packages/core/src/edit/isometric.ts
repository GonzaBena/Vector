// Linked isometric views: closed shapes with an `extrude` (height + elevation) become vertical
// prisms, drawn as plain vector faces inside a group that carries `isoView`. The view is 2.5D: every
// solid is a prism standing on the plan, seen from one of the plan's four corners.
import { convertColor, type Color, type ColorMode } from "../color";
import type { Command } from "../commands/types";
import { cubicExtrema, nodeBounds, nodeWorldMatrix, subpathsBounds, type Box } from "../geometry/bounds";
import { applyToPoint, fromTransform, IDENTITY, invert, type Matrix } from "../geometry/matrix";
import { nodeToSubpaths, transformSubpaths, type Subpath } from "../geometry/shapes";
import { createGroup, createPath } from "../model/factory";
import { findNode, walkNodes } from "../model/tree";
import type {
  EllipseNode,
  Extrude,
  GradientStop,
  GroupNode,
  IsoView,
  Layer,
  PathNode,
  PathPoint,
  Point,
  RectNode,
  SceneNode,
  Stroke,
  Style,
  VectorDocument,
} from "../model/types";
import { resolveDocument } from "../variables/resolve";
import { booleanSubpaths } from "./boolean";
import { topmost } from "./common";
import { hitTest, isEditable, type ScopeOptions } from "./hit";

export type IsoCorner = IsoView["corner"];
export type IsoShading = IsoView["shading"];
export type ExtrudableNode = RectNode | EllipseNode | PathNode;
type IsoGroup = GroupNode & { isoView: IsoView };

/** Gap in mm between the plan and a new view. */
const VIEW_GAP = 10;
const COS30 = Math.sqrt(3) / 2;
const SIN30 = 0.5;
/** Screen slope of an edge that runs along a plan axis. */
const AXIS_SLOPE = SIN30 / COS30;
const EPS = 1e-6;
/** Tolerance (mm) for "inside or on the edge of" another footprint: it absorbs the flattening of curves. */
const TOUCH = 0.08;
const CURVE_STEPS = 16;

export function isExtrudable(node: SceneNode | undefined): node is ExtrudableNode {
  if (node === undefined) return false;
  if (node.type === "rect" || node.type === "ellipse") return true;
  return node.type === "path" && (node.style.fill !== null || node.subpaths.some((s) => s.closed));
}

export function isIsoView(node: SceneNode | undefined): node is IsoGroup {
  return node !== undefined && node.type === "group" && node.isoView !== undefined;
}

/** The editable shapes among `ids`, looking inside groups, that can take a height. */
export function extrudableIds(doc: VectorDocument, ids: readonly string[]): string[] {
  const out = new Set<string>();
  const visit = (n: SceneNode) => {
    if (isExtrudable(n)) {
      if (isEditable(doc, n.id)) out.add(n.id);
    } else if (n.type === "group" && !n.dimension && !n.isoView && !n.clip) n.children.forEach(visit);
  };
  for (const id of ids) {
    const n = findNode(doc, id)?.node;
    if (n) visit(n);
  }
  return [...out];
}

// ---------- colors ----------

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const round = (n: number, f: number) => Math.round(n * f) / f + 0;

/** `amount` > 0 darkens (towards black), < 0 lightens (towards white). */
function shade(c: Color, amount: number): Color {
  const t = Math.abs(amount);
  if (t < 1e-9) return { ...c };
  if (c.space === "rgb") {
    const to = amount > 0 ? 0 : 255;
    const f = (v: number) => Math.round(lerp(v, to, t));
    return { ...c, r: f(c.r), g: f(c.g), b: f(c.b) };
  }
  if (amount > 0) return { ...c, k: round(lerp(c.k, 100, t), 10) };
  const f = (v: number) => round(lerp(v, 0, t), 10);
  return { ...c, c: f(c.c), m: f(c.m), y: f(c.y), k: f(c.k) };
}

function averageColor(stops: readonly GradientStop[], mode: ColorMode): Color {
  const colors = stops.map((s) => convertColor(s.color, mode));
  const mean = (key: string) => colors.reduce((sum, c) => sum + (c as unknown as Record<string, number>)[key]!, 0) / colors.length;
  return mode === "rgb"
    ? { space: "rgb", r: Math.round(mean("r")), g: Math.round(mean("g")), b: Math.round(mean("b")), a: mean("a") }
    : { space: "cmyk", c: round(mean("c"), 10), m: round(mean("m"), 10), y: round(mean("y"), 10), k: round(mean("k"), 10), a: mean("a") };
}

/** A shape without a fill still hides what is behind it: it is drawn white, as in a line drawing. */
function baseColor(style: Style, mode: ColorMode): Color {
  if (style.fillGradient) return averageColor(style.fillGradient.stops, mode);
  return style.fill ?? convertColor({ space: "rgb", r: 255, g: 255, b: 255, a: 1 }, mode);
}

/** `strength`: how much of the shading shows (0–1). `ownTop`: the top keeps the shape's own color, however dark. */
type Look = { strength: number; ownTop: boolean };
type Tones = { top: Color; side(t: number): Color };

/** The top's color and the walls' (`t`: 0 = facing the viewer's left, 1 = facing the right). */
function tonesOf(base: Color, shading: IsoShading, { strength, ownTop }: Look): Tones {
  if (shading === "none") return { top: base, side: () => base };
  const step = (shading === "strong" ? 0.27 : 0.14) * strength;
  const probe = convertColor(base, "rgb") as { r: number; g: number; b: number };
  // A nearly black shape has no room to darken: its lit faces go lighter instead.
  const dark = (0.2126 * probe.r + 0.7152 * probe.g + 0.0722 * probe.b) / 255 < 0.15;
  if (dark && ownTop) return { top: base, side: (t) => shade(base, -step * (2 - t)) };
  return dark
    ? { top: shade(base, -2 * step), side: (t) => shade(base, -step * (1 - t)) }
    : { top: base, side: (t) => shade(base, step * (1 + t)) };
}

// ---------- outlines ----------

type Piece = { p0: Point; c1: Point; c2: Point; p3: Point; curved: boolean };
type Ring = { pieces: Piece[]; flat: Point[] };

const pointAt = (s: Piece, t: number): Point => {
  if (!s.curved) return { x: lerp(s.p0.x, s.p3.x, t), y: lerp(s.p0.y, s.p3.y, t) };
  const u = 1 - t;
  const [a, b, c, d] = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
  return { x: a * s.p0.x + b * s.c1.x + c * s.c2.x + d * s.p3.x, y: a * s.p0.y + b * s.c1.y + c * s.c2.y + d * s.p3.y };
};

const mid = (a: Point, b: Point, t: number): Point => ({ x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t) });

function cut(s: Piece, t: number): [Piece, Piece] {
  const a = mid(s.p0, s.c1, t), b = mid(s.c1, s.c2, t), c = mid(s.c2, s.p3, t);
  const d = mid(a, b, t), e = mid(b, c, t), m = mid(d, e, t);
  return [
    { p0: s.p0, c1: a, c2: d, p3: m, curved: true },
    { p0: m, c1: e, c2: c, p3: s.p3, curved: true },
  ];
}

/** Splits a curve where it turns back horizontally, so each part runs one way across the screen. */
function monotone(s: Piece): Piece[] {
  if (!s.curved) return [s];
  const ts = cubicExtrema(s.p0.x, s.c1.x, s.c2.x, s.p3.x).filter((t) => t > 1e-4 && t < 1 - 1e-4).sort((a, b) => a - b);
  const out: Piece[] = [];
  let rest = s;
  let done = 0;
  for (const t of ts) {
    const [a, b] = cut(rest, (t - done) / (1 - done));
    out.push(a);
    rest = b;
    done = t;
  }
  out.push(rest);
  return out;
}

const dist = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

/** The closed outlines of `subs`; an open one counts only when `closeOpen` (its fill closes it on screen). */
function ringsOf(subs: readonly Subpath[], closeOpen: boolean): Ring[] {
  const out: Ring[] = [];
  for (const sub of subs) {
    const first = sub[0];
    if (!first || first.type !== "M") continue;
    if (!closeOpen && sub[sub.length - 1]!.type !== "Z") continue;
    const start: Point = { x: first.x, y: first.y };
    const pieces: Piece[] = [];
    let at = start;
    const line = (to: Point) => {
      if (dist(at, to) > EPS) pieces.push({ p0: at, c1: at, c2: to, p3: to, curved: false });
      at = to;
    };
    for (const seg of sub) {
      if (seg.type === "L") line({ x: seg.x, y: seg.y });
      else if (seg.type === "C") {
        const p3 = { x: seg.x, y: seg.y };
        pieces.push({ p0: at, c1: { x: seg.x1, y: seg.y1 }, c2: { x: seg.x2, y: seg.y2 }, p3, curved: true });
        at = p3;
      }
    }
    line(start);
    const flat = pieces.flatMap((s) => {
      const n = s.curved ? CURVE_STEPS : 1;
      return Array.from({ length: n }, (_, i) => pointAt(s, i / n));
    });
    if (flat.length >= 3 && Math.abs(signedArea(flat)) > EPS) out.push({ pieces, flat });
  }
  return out;
}

function signedArea(p: readonly Point[]): number {
  let sum = 0;
  for (let i = 0; i < p.length; i++) {
    const a = p[i]!, b = p[(i + 1) % p.length]!;
    sum += a.x * b.y - b.x * a.y;
  }
  return sum / 2;
}

/** Winding number of `ring` around `p`, with the sign of `signedArea`. */
function winding(ring: readonly Point[], p: Point): number {
  let w = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!, b = ring[(i + 1) % ring.length]!;
    if (a.y <= p.y === b.y <= p.y) continue;
    const x = a.x + ((p.y - a.y) / (b.y - a.y)) * (b.x - a.x);
    if (x > p.x) w += b.y > a.y ? 1 : -1;
  }
  return w;
}

const windingAll = (rings: readonly Ring[], p: Point) => rings.reduce((w, r) => w + winding(r.flat, p), 0);

function nearEdge(rings: readonly Ring[], p: Point): boolean {
  for (const { flat } of rings) {
    for (let i = 0; i < flat.length; i++) {
      const a = flat[i]!, b = flat[(i + 1) % flat.length]!;
      const dx = b.x - a.x, dy = b.y - a.y;
      const len2 = dx * dx + dy * dy;
      const t = len2 === 0 ? 0 : Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
      if (Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy) <= TOUCH) return true;
    }
  }
  return false;
}

// ---------- solids ----------

type Solid<N extends SceneNode = ExtrudableNode> = {
  node: N;
  opacity: number;
  /** Footprint projected on the ground (z = 0), relative to the view's origin and before the scale. */
  subs: Subpath[];
  rings: Ring[];
  box: Box;
  base: number;
  top: number;
  /** Has no height of its own: a flat drawing that rests on whatever is under it. */
  flat: boolean;
};

type Source = { node: ExtrudableNode; extrude: Extrude | undefined; opacity: number };

function collectSources(doc: VectorDocument, ids: readonly string[]): Source[] {
  const wanted = new Set(ids);
  const out: Source[] = [];
  const visit = (n: SceneNode, inside: boolean, opacity: number, blended?: Extrude) => {
    const on = inside || wanted.has(n.id);
    if (n.type === "group") {
      if (n.isoView || n.dimension || n.clip) return;
      const last = n.children.length - 1;
      const a = n.children[0], b = n.children[last];
      n.children.forEach((c, i) => {
        // The steps of a live blend carry no height of their own: it runs between the two ends'.
        let step: Extrude | undefined;
        if (n.blend && i > 0 && i < last && isExtrudable(a) && isExtrudable(b) && (a.extrude || b.extrude)) {
          const t = i / last;
          step = {
            height: lerp(a.extrude?.height ?? 0, b.extrude?.height ?? 0, t),
            base: lerp(a.extrude?.base ?? 0, b.extrude?.base ?? 0, t),
          };
        }
        visit(c, on, on ? opacity * n.opacity : opacity, step);
      });
    } else if (on && isExtrudable(n)) out.push({ node: n, extrude: n.extrude ?? blended, opacity: opacity * n.opacity });
  };
  for (const layer of doc.layers) for (const n of layer.children) visit(n, false, 1);
  return out;
}

/** Plan → screen for the ground plane, around `center`. Plan axes keep their true length. */
function groundMatrix(corner: IsoCorner, center: Point): Matrix {
  // (x, y) → (u, v): turns the chosen corner towards the viewer, who looks from +u +v.
  const [ux, uy, vx, vy] = { se: [1, 0, 0, 1], sw: [0, 1, -1, 0], nw: [-1, 0, 0, -1], ne: [0, -1, 1, 0] }[corner] as [number, number, number, number];
  const a = (ux - vx) * COS30, c = (uy - vy) * COS30;
  const b = (ux + vx) * SIN30, d = (uy + vy) * SIN30;
  return [a, b, c, d, -(a * center.x + c * center.y), -(b * center.x + d * center.y)];
}

const disjoint = (a: Box, b: Box) =>
  a.x > b.x + b.width + TOUCH || b.x > a.x + a.width + TOUCH || a.y > b.y + b.height + TOUCH || b.y > a.y + a.height + TOUCH;

/** Whether the footprint of `inner` lies within that of `outer` (shared edges allowed). */
function within(inner: Solid<SceneNode>, outer: Solid<SceneNode>): boolean {
  const a = inner.box, b = outer.box;
  if (a.x < b.x - TOUCH || a.y < b.y - TOUCH || a.x + a.width > b.x + b.width + TOUCH || a.y + a.height > b.y + b.height + TOUCH) return false;
  return inner.rings.every((r) =>
    r.pieces.every((s) => {
      for (let i = 0; i < 8; i++) {
        const p = pointAt(s, i / 8);
        if (windingAll(outer.rings, p) === 0 && !nearEdge(outer.rings, p)) return false;
      }
      return true;
    }),
  );
}

/** Whether the footprints share some area (a common edge is not enough). */
function overlap(a: Solid<SceneNode>, b: Solid<SceneNode>): boolean {
  if (disjoint(a.box, b.box)) return false;
  if (within(a, b) || within(b, a)) return true;
  const reaches = (s: Solid<SceneNode>, o: Solid<SceneNode>) =>
    s.rings.some((r) =>
      r.pieces.some((q) => [0, 1, 2, 3, 4, 5, 6, 7].some((i) => {
        const p = pointAt(q, i / 8);
        return windingAll(o.rings, p) !== 0 && !nearEdge(o.rings, p);
      })),
    );
  if (reaches(a, b) || reaches(b, a)) return true;
  // Two crossed bars may have none of those points inside the other: look for edges that cross.
  const edges = (s: Solid<SceneNode>) => s.rings.flatMap(({ flat }) => flat.map((p, i) => [p, flat[(i + 1) % flat.length]!] as const));
  const side = (p: Point, q: Point, r: Point) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const others = edges(b);
  return edges(a).some(([p, q]) => others.some(([r, s]) => side(p, q, r) * side(p, q, s) < -EPS && side(r, s, p) * side(r, s, q) < -EPS));
}

/**
 * Where the shadow of a solid in the air falls: on the highest one wholly under it (`on`), or on the ground.
 * `held`: those it rests on with only a part of it. Null if it rests whole on the ground or on another.
 */
function landing(s: Solid, standing: readonly Solid[]): { z: number; on: Solid | null; held: Solid[] } | null {
  if (s.base <= EPS) return null;
  const below = standing.filter((o) => o !== s && o.top <= s.base + EPS);
  const held = below.filter((o) => o.top >= s.base - EPS && overlap(s, o));
  if (held.some((o) => within(s, o))) return null;
  const on = below.filter((o) => within(s, o)).reduce<Solid | null>((a, b) => (a && a.top >= b.top ? a : b), null);
  return { z: on?.top ?? 0, on, held };
}

/**
 * A shape drawn inside a taller one's footprint would be buried in it: flat drawings go on top of
 * what they were drawn over, taller solids start where the container ends, buried ones are dropped.
 */
function settle<N extends SceneNode>(solids: Solid<N>[]): Solid<N>[] {
  const containers = solids.map((s, i) => solids.flatMap((o, j) => (i !== j && o.top > o.base && within(s, o) ? [j] : [])));
  for (const [i, s] of solids.entries()) {
    if (s.flat) s.base = s.top = Math.max(s.top, ...containers[i]!.filter((j) => j < i).map((j) => solids[j]!.top));
  }
  const buried = solids.map(
    (s, i) =>
      !s.flat &&
      containers[i]!.some((j) => {
        const o = solids[j]!;
        if (o.base > s.base || o.top < s.top) return false;
        // Two equal solids bury each other: the one in front stays.
        const twins = o.base === s.base && o.top === s.top && containers[j]!.includes(i);
        return !twins || j > i;
      }),
  );
  for (const [i, s] of solids.entries()) {
    if (s.flat || buried[i]) continue;
    const under = containers[i]!.filter((j) => !buried[j] && !solids[j]!.flat).map((j) => solids[j]!);
    for (let moved = true; moved; ) {
      moved = false;
      for (const o of under) {
        if (o.base <= s.base && s.base < o.top && o.top < s.top) {
          s.base = o.top;
          moved = true;
        }
      }
    }
  }
  return solids.filter((_, i) => !buried[i]);
}

// ---------- painting order ----------

/**
 * Indexes sorted so that `behind(i, j)` (i goes before j) holds. Among those free to go, the one
 * with the smallest `depth` is next; a cycle (interlocked shapes) is broken the same way.
 */
function paintOrder(n: number, relation: (i: number, j: number) => number, depth: (i: number) => number): number[] {
  const after: number[][] = Array.from({ length: n }, () => []);
  const waits = new Array<number>(n).fill(0);
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const r = relation(i, j);
      if (r === 0) continue;
      const [back, front] = r < 0 ? [i, j] : [j, i];
      after[back]!.push(front);
      waits[front]!++;
    }
  }
  const left = Array.from({ length: n }, (_, i) => i).sort((a, b) => depth(a) - depth(b) || a - b);
  const out: number[] = [];
  while (left.length > 0) {
    const k = Math.max(0, left.findIndex((i) => waits[i]! <= 0));
    const [i] = left.splice(k, 1) as [number];
    out.push(i);
    for (const j of after[i]!) waits[j]!--;
  }
  return out;
}

/** The nearest and farthest screen y of the footprint on the vertical line `x`. */
function spanAt(s: Solid, x: number): [number, number] | null {
  let lo = Infinity, hi = -Infinity;
  for (const { flat } of s.rings) {
    for (let i = 0; i < flat.length; i++) {
      const a = flat[i]!, b = flat[(i + 1) % flat.length]!;
      if (a.x <= x === b.x <= x) continue;
      const y = a.y + ((x - a.x) / (b.x - a.x)) * (b.y - a.y);
      lo = Math.min(lo, y);
      hi = Math.max(hi, y);
    }
  }
  return lo === Infinity ? null : [lo, hi];
}

/** Below 0 when `a` goes behind `b`, above 0 when in front, 0 when neither hides the other. */
function solidRelation(a: Solid, b: Solid): number {
  const from = Math.max(a.box.x, b.box.x), to = Math.min(a.box.x + a.box.width, b.box.x + b.box.width);
  if (to - from <= 1e-4) return 0;
  // Seen from above, whatever starts where another ends (or higher) is never hidden by it.
  if (a.top <= b.base + EPS) return -1;
  if (b.top <= a.base + EPS) return 1;
  let votes = 0;
  for (const f of [0.03, 0.27, 0.5, 0.73, 0.97]) {
    const x = lerp(from, to, f);
    const p = spanAt(a, x), q = spanAt(b, x);
    if (!p || !q) continue;
    votes += Math.sign(p[0] + p[1] - q[0] - q[1]);
  }
  return Math.sign(votes);
}

/** Two solids, by id, that go through each other: `high` reaches higher (or as high, drawn later). */
type Crossing = { low: string; high: string };

function crossings<N extends SceneNode>(solids: readonly Solid<N>[]): Crossing[] {
  const out: Crossing[] = [];
  for (const [j, b] of solids.entries()) {
    for (const a of solids.slice(0, j)) {
      if (a.top <= b.base + EPS || b.top <= a.base + EPS || !overlap(a, b)) continue;
      const [low, high] = a.top > b.top + EPS ? [b, a] : [a, b];
      out.push({ low: low.node.id, high: high.node.id });
    }
  }
  return out;
}

/** A solid to paint, whole or the `part` of it that goes again over the one it goes through. */
type Item = { solid: Solid; part?: { whole: Solid; over: Solid } };

const outlineOf = (rings: readonly Ring[]): Subpath[] =>
  rings.map(({ pieces }) => [
    { type: "M", ...pieces[0]!.p0 },
    ...pieces.map((s) => (s.curved ? { type: "C" as const, x1: s.c1.x, y1: s.c1.y, x2: s.c2.x, y2: s.c2.y, ...s.p3 } : { type: "L" as const, ...s.p3 })),
    { type: "Z" },
  ]);

/** The ground nearer to the viewer than `s`, as wide as it is and `margin` more on each side, down to `bottom`. */
function groundBefore(s: Solid, bottom: number, margin: number): Subpath {
  const xs = [...new Set(s.rings.flatMap((r) => r.flat.map((p) => round(p.x, 1e6))))].sort((a, b) => a - b);
  const front: Point[] = [];
  for (let i = 0; i + 1 < xs.length; i++) {
    const from = xs[i]!, to = xs[i + 1]!;
    const inset = (to - from) * 1e-6;
    for (const [x, at] of [[from, from + inset], [to, to - inset]] as const) {
      const span = spanAt(s, at);
      const last = front.at(-1);
      if (span && (!last || dist(last, { x, y: span[1] }) > 1e-4)) front.push({ x, y: span[1] });
    }
  }
  const left = xs[0]! - margin, right = xs.at(-1)! + margin;
  const points = [{ x: left, y: front[0]!.y }, ...front, { x: right, y: front.at(-1)!.y }, { x: right, y: bottom }, { x: left, y: bottom }];
  return [...points.map((p, i) => ({ type: i === 0 ? ("M" as const) : ("L" as const), ...p })), { type: "Z" }];
}

/** The part of `s` nearer to the viewer than `over`, or null. It covers the outer half of the edges of `over` too. */
function partBefore(s: Solid, over: Solid, scale: number): Solid | null {
  const bottom = s.box.y + s.box.height + 1;
  if (bottom <= over.box.y) return null;
  const margin = (0.4 + (over.node.style.stroke?.width ?? 0)) / scale;
  const subpaths = booleanSubpaths([outlineOf(s.rings), [groundBefore(over, Math.max(bottom, over.box.y + over.box.height + 1), margin)]], "intersect");
  if (subpaths.length === 0) return null;
  const subs = nodeToSubpaths(createPath({ subpaths }));
  const rings = ringsOf(subs, true);
  return rings.length > 0 ? { ...s, subs, rings, box: subpathsBounds(subs)! } : null;
}

/**
 * The order to paint `solids` in. Of two that go through each other the lower is painted first, then
 * the other over it, and then again what the lower one has in front: so each hides what it should.
 */
function backToFront(solids: readonly Solid[], crossed: readonly Crossing[], scale = 1): Item[] {
  const items: Item[] = solids.map((solid) => ({ solid }));
  const byId = new Map(solids.map((s) => [s.node.id, s]));
  const over = new Map<string, Set<string>>();
  for (const c of crossed) {
    const low = byId.get(c.low), high = byId.get(c.high);
    if (!low || !high) continue;
    over.set(c.low, (over.get(c.low) ?? new Set()).add(c.high));
    const front = partBefore(low, high, scale);
    if (!front) continue;
    items.push({ solid: front, part: { whole: low, over: high } });
    // As high as it: that part would cover half of the edge of its top.
    if (high.top - low.top <= EPS) items.push({ solid: { ...high, base: high.top }, part: { whole: high, over: low } });
  }
  const relation = (a: Item, b: Item): number => {
    const p = a.solid, q = b.solid;
    if (p.top <= q.base + EPS || q.top <= p.base + EPS) return solidRelation(p, q);
    const i = p.node.id, j = q.node.id;
    if (i === j) return a.part && b.part ? 0 : a.part ? 1 : -1;
    if (over.get(i)?.has(j)) return a.part?.over.node.id === j ? 1 : -1;
    if (over.get(j)?.has(i)) return b.part?.over.node.id === i ? -1 : 1;
    return solidRelation(p, q);
  };
  return paintOrder(
    items.length,
    (i, j) => relation(items[i]!, items[j]!),
    (i) => items[i]!.solid.box.y + items[i]!.solid.box.height / 2 + items[i]!.solid.base,
  ).map((i) => items[i]!);
}

// ---------- faces ----------

/** Consecutive visible pieces joined without a corner: one continuous wall. Runs one way across the screen. */
type Wall = { pieces: Piece[]; from: number; to: number };

const direction = (s: Piece, end: "start" | "end"): Point => {
  const pts = end === "start" ? [s.p0, s.c1, s.c2, s.p3] : [s.p3, s.c2, s.c1, s.p0];
  const q = pts.find((p) => dist(p, pts[0]!) > EPS) ?? pts[3]!;
  const k = (end === "start" ? 1 : -1) / (dist(q, pts[0]!) || 1);
  return { x: (q.x - pts[0]!.x) * k, y: (q.y - pts[0]!.y) * k };
};

function smoothJoin(a: Piece, b: Piece): boolean {
  if (dist(a.p3, b.p0) > 1e-4) return false;
  const u = direction(a, "end"), v = direction(b, "start");
  return u.x * v.x + u.y * v.y > 0.9995;
}

function visibleWalls(rings: readonly Ring[]): Wall[] {
  const walls: Wall[] = [];
  for (const ring of rings) {
    const turn = Math.sign(signedArea(ring.flat));
    const longest = ring.pieces.reduce((a, b) => (dist(b.p0, b.p3) > dist(a.p0, a.p3) ? b : a));
    const around = windingAll(rings.filter((r) => r !== ring), pointAt(longest, 0.5));
    const inside = around + turn !== 0;
    if (inside === (around !== 0)) continue; // same material on both sides: no wall
    const facing = inside ? turn : -turn;
    const parts = ring.pieces.flatMap(monotone);
    const seen = parts.map((s) => (s.p3.x - s.p0.x) * facing < -1e-5);
    // Start after a break so a wall that crosses the outline's first point stays whole.
    const joined = (i: number) => {
      const prev = (i - 1 + parts.length) % parts.length;
      return seen[prev]! && seen[i]! && smoothJoin(parts[prev]!, parts[i]!);
    };
    const start = Math.max(0, parts.findIndex((_, i) => !joined(i)));
    let run: Piece[] | null = null;
    for (let k = 0; k < parts.length; k++) {
      const i = (start + k) % parts.length;
      if (!seen[i]) {
        run = null;
        continue;
      }
      if (run === null || !joined(i)) {
        run = [];
        walls.push({ pieces: run, from: 0, to: 0 });
      }
      run.push(parts[i]!);
    }
  }
  for (const w of walls) {
    const a = w.pieces[0]!.p0.x, b = w.pieces[w.pieces.length - 1]!.p3.x;
    w.from = Math.min(a, b);
    w.to = Math.max(a, b);
  }
  return walls;
}

function wallYAt(w: Wall, x: number): number {
  const s = w.pieces.find((p) => Math.min(p.p0.x, p.p3.x) <= x && x <= Math.max(p.p0.x, p.p3.x)) ?? w.pieces[0]!;
  let lo = 0, hi = 1;
  const up = s.p3.x > s.p0.x;
  for (let i = 0; i < 30; i++) {
    const t = (lo + hi) / 2;
    if (pointAt(s, t).x < x === up) lo = t;
    else hi = t;
  }
  return pointAt(s, (lo + hi) / 2).y;
}

function wallRelation(a: Wall, b: Wall): number {
  const from = Math.max(a.from, b.from), to = Math.min(a.to, b.to);
  if (to - from <= 1e-4) return 0;
  const x = (from + to) / 2;
  return Math.sign(wallYAt(a, x) - wallYAt(b, x));
}

/** Tone of a wall point from the direction its outline has there (see `Tones.side`). */
function toneAt(s: Piece, t: number, axisSlope: number): number {
  const a = pointAt(s, Math.max(0, t - 0.01)), b = pointAt(s, Math.min(1, t + 0.01));
  const dx = b.x - a.x;
  const slope = Math.abs(dx) < 1e-9 ? Math.sign((b.y - a.y) * (s.p3.x - s.p0.x)) * Infinity : (b.y - a.y) / dx;
  return Math.min(1, Math.max(0, (axisSlope - slope) / (2 * axisSlope)));
}

/** A path node from absolute outlines, its origin at the outlines' corner like any other path. */
function pathFrom(outlines: Piece[][], closed: boolean, style: Style, name: string): PathNode {
  const box = subpathsBounds(
    outlines.map((o): Subpath => [
      { type: "M", ...o[0]!.p0 },
      ...o.map((s) => ({ type: "C" as const, x1: s.c1.x, y1: s.c1.y, x2: s.c2.x, y2: s.c2.y, x: s.p3.x, y: s.p3.y })),
    ]),
  )!;
  const at = (p: Point): Point => ({ x: round(p.x - box.x, 1e5), y: round(p.y - box.y, 1e5) });
  const subpaths = outlines.map((o) => {
    const points = o.map((s, i): PathPoint => {
      const prev = i > 0 ? o[i - 1]! : closed ? o[o.length - 1]! : null;
      return { ...at(s.p0), in: prev?.curved ? at(prev.c2) : null, out: s.curved ? at(s.c1) : null, kind: "corner" };
    });
    const last = o[o.length - 1]!;
    if (!closed) points.push({ ...at(last.p3), in: last.curved ? at(last.c2) : null, out: null, kind: "corner" });
    return { closed, points };
  });
  return createPath({
    name,
    transform: { x: round(box.x, 1e5), y: round(box.y, 1e5), rotation: 0, scaleX: 1, scaleY: 1 },
    style,
    subpaths,
  });
}

const reversed = (s: Piece): Piece => ({ p0: s.p3, c1: s.c2, c2: s.c1, p3: s.p0, curved: s.curved });

/**
 * How solids already on the ground plane become faces: `rise` is the screen length of 1 mm of height
 * and `axisSlope` the slope at which a wall is fully left- or right-facing.
 */
type Facing = Look & { scale: number; rise: number; axisSlope: number; shading: IsoShading };

function solidFaces({ solid: s, part }: Item, view: Facing, mode: ColorMode): { walls: PathNode[]; top: PathNode; rim: PathNode[] } {
  const k = view.scale;
  const lift = (z: number) => (p: Point): Point => ({ x: p.x * k, y: (p.y - z * view.rise) * k });
  const placed = (pieces: readonly Piece[], z: number): Piece[] => {
    const f = lift(z);
    return pieces.map((q) => ({ p0: f(q.p0), c1: f(q.c1), c2: f(q.c2), p3: f(q.p3), curved: q.curved }));
  };
  const straight = (a: Point, b: Point): Piece => ({ p0: a, c1: a, c2: b, p3: b, curved: false });
  const strip = (pieces: readonly Piece[]): Piece[] => {
    const upper = placed(pieces, s.top), lower = placed(pieces, s.base).map(reversed).reverse();
    const a = upper[0]!.p0, b = upper[upper.length - 1]!.p3;
    return [...upper, straight(b, lower[0]!.p0), ...lower, straight(lower[lower.length - 1]!.p3, a)];
  };

  const tones = tonesOf(baseColor(s.node.style, mode), view.shading, view);
  const src = s.node.style.stroke;
  const edge: Stroke | null = src && src.width > 0 ? { color: src.color, width: src.width, cap: "round", join: "round", dash: [] } : null;
  // Without edges, neighbouring faces would show a hairline of the background between them.
  const seal = (color: Color): Stroke | null => (color.a < 1 ? null : { color, width: 0.05, cap: "round", join: "round", dash: [] });

  // A part has sides that are only where it was cut: they are no wall and get no edge.
  const isCut = (q: Piece) => part !== undefined && !nearEdge(part.whole.rings, pointAt(q, 0.5));
  const cuts = part ? s.rings.flatMap((r) => r.pieces.filter(isCut)) : [];
  const atCut = (p: Point) => cuts.some((q) => dist(q.p0, p) < TOUCH || dist(q.p3, p) < TOUCH);
  const line = (pieces: Piece[]) => pathFrom([pieces], false, { fill: null, stroke: edge }, "Borde");

  const faces: PathNode[] = [];
  if (s.top > s.base) {
    const walls = visibleWalls(s.rings).filter((w) => !w.pieces.every(isCut));
    const order = paintOrder(
      walls.length,
      (i, j) => wallRelation(walls[i]!, walls[j]!),
      (i) => wallYAt(walls[i]!, (walls[i]!.from + walls[i]!.to) / 2),
    );
    for (const i of order) {
      const wall = walls[i]!;
      // Flat and curved stretches are separate faces: a flat one has a single tone.
      const runs: Piece[][] = [];
      for (const p of wall.pieces) {
        const last = runs[runs.length - 1];
        if (last && p.curved && last[0]!.curved) last.push(p);
        else runs.push([p]);
      }
      for (const run of runs) {
        const x0 = run[0]!.p0.x, x1 = run[run.length - 1]!.p3.x;
        const samples = run
          .flatMap((p) => (p.curved ? [0, 0.25, 0.5, 0.75, 1] : [0.5]).map((t) => ({ x: pointAt(p, t).x, tone: toneAt(p, t, view.axisSlope) })))
          .map((q) => ({ offset: round((q.x - Math.min(x0, x1)) / Math.abs(x1 - x0), 1e4), tone: q.tone }))
          .sort((a, b) => a.offset - b.offset);
        const middle = tones.side(samples[samples.length >> 1]!.tone);
        const varies = view.shading !== "none" && samples.some((q) => Math.abs(q.tone - samples[0]!.tone) > 0.02);
        const style: Style = {
          fill: middle,
          ...(varies
            ? { fillGradient: { type: "linear" as const, angle: 0, stops: samples.map((q) => ({ offset: Math.min(1, Math.max(0, q.offset)), color: tones.side(q.tone) })) } }
            : {}),
          stroke: part ? null : edge && runs.length === 1 ? edge : varies ? null : seal(middle),
        };
        faces.push(pathFrom([strip(run)], true, style, "Cara"));
      }
      if (edge && part) {
        const [a, b] = [wall.pieces[0]!.p0, wall.pieces.at(-1)!.p3];
        faces.push(line(placed(wall.pieces, s.base)));
        for (const p of [a, b]) if (!atCut(p) || nearEdge(part.over.rings, p)) faces.push(line([straight(lift(s.base)(p), lift(s.top)(p))]));
      } else if (edge && runs.length > 1) faces.push(pathFrom([strip(wall.pieces)], true, { fill: null, stroke: edge }, "Borde"));
    }
  }
  const top = s.rings.map((r) => placed(r.pieces, s.top));
  const whole = !part || part.whole.rings === s.rings;
  // Where it meets the solid it goes through there is an edge too.
  const rim = edge && !whole ? s.rings.flatMap((r) => r.pieces.filter((q) => !isCut(q) || nearEdge(part.over.rings, pointAt(q, 0.5)))).map((q) => line(placed([q], s.top))) : [];
  return { walls: faces, top: pathFrom(top, true, { fill: tones.top, stroke: whole ? (edge ?? seal(tones.top)) : null }, "Tapa"), rim };
}

function solidNode(item: Item, view: IsoView, mode: ColorMode): GroupNode {
  const s = item.solid;
  const facing: Facing = { scale: view.scale, rise: 1, axisSlope: AXIS_SLOPE, shading: view.shading, strength: 1, ownTop: false };
  const { walls, top, rim } = solidFaces(item, facing, mode);
  return createGroup([...walls, top, ...rim], { name: s.node.name ?? "Pieza", ...(s.opacity < 1 ? { opacity: s.opacity } : {}) });
}

/** The faces of `view`, one group per solid from back to front, in the view group's own coordinates. */
export function buildIsoView(doc: VectorDocument, view: IsoView): GroupNode[] {
  // Bound heights, sizes and colors count with their variables' values.
  const rdoc = doc.variables.length > 0 ? resolveDocument(doc).doc : doc;
  const sources = collectSources(rdoc, view.sourceIds).flatMap((s) => {
    const subs = transformSubpaths(nodeToSubpaths(s.node), nodeWorldMatrix(rdoc, s.node.id));
    const rings = ringsOf(subs, s.node.style.fill !== null);
    return rings.length > 0 ? [{ ...s, subs }] : [];
  });
  const all = subpathsBounds(sources.flatMap((s) => s.subs));
  if (!all) return [];
  // Around the plan's center, so changing a height never moves the ground.
  const m = groundMatrix(view.corner, { x: all.x + all.width / 2, y: all.y + all.height / 2 });
  const solids = sources.map(({ node, extrude, opacity, subs }): Solid => {
    const ground = transformSubpaths(subs, m);
    const base = extrude?.base ?? 0;
    const height = extrude?.height ?? 0;
    return {
      node,
      opacity,
      subs: ground,
      rings: ringsOf(ground, node.style.fill !== null),
      box: subpathsBounds(ground)!,
      base,
      top: base + height,
      flat: base === 0 && height === 0,
    };
  });
  const kept = settle(solids).filter((s) => s.rings.length > 0);
  return backToFront(kept, crossings(kept), view.scale).map((item) => solidNode(item, view, doc.colorMode));
}

// ---------- the whole document in 3D (the editor's 3D view) ----------

type Measure = Parameters<typeof nodeBounds>[2];

/** Where the 3D view looks from. With `tilt` 0 and `yaw` 0 it is the plan as drawn; with `tilt` 1, isometric. */
export type IsoCamera = {
  /** Degrees the plan is turned, clockwise on screen (see ISO_YAW). */
  yaw: number;
  tilt: number;
  /** The plan point (mm) that stays where it is. */
  pivot: Point;
};

/** The yaw that brings each corner of the plan to the front. */
export const ISO_YAW: Record<IsoCorner, number> = { se: 45, ne: 135, nw: 225, sw: 315 };

type SceneSolid = {
  solid: Solid;
  /** The shape with what is drawn on top of it. */
  doc: VectorDocument;
  /** For one in the air: the height its shadow falls at, and the shape there (null: the ground). */
  landing: { z: number; on: string | null; held: Solid[] } | null;
};
type SceneFlat = { id: string; subs: Subpath[]; z: number };

/** What of a document does not depend on the camera: which shapes stand up and what lies on what. */
export type IsoScene = { doc: VectorDocument; ground: VectorDocument; solids: SceneSolid[]; flats: SceneFlat[]; crossed: Crossing[] };

/** `doc` with only the leaves (or whole groups) of `keep`, inside their own groups and layers. */
function only(doc: VectorDocument, keep: ReadonlySet<string>): VectorDocument {
  const prune = (children: readonly SceneNode[]): SceneNode[] =>
    children.flatMap((n) => {
      if (keep.has(n.id)) return [n];
      if (n.type !== "group") return [];
      const inside = prune(n.children);
      return inside.length > 0 ? [{ ...n, children: inside }] : [];
    });
  return { ...doc, layers: doc.layers.flatMap((l) => (l.visible ? [{ ...l, children: prune(l.children) }] : [])) };
}

/** Reads `doc` for the 3D view: every visible object, standing up if it has a height, flat if not. */
export function prepareIsoScene(doc: VectorDocument, measureText?: Measure): IsoScene {
  const rdoc = doc.variables.length > 0 ? resolveDocument(doc).doc : doc;
  const heights = new Map(
    collectSources(rdoc, rdoc.layers.flatMap((l) => l.children.map((n) => n.id))).map((s) => [s.node.id, s]),
  );
  const solids: Solid<SceneNode>[] = [];
  const visit = (n: SceneNode) => {
    if (!n.visible) return;
    if (n.type === "group" && !n.isoView && !n.dimension && !n.clip) return n.children.forEach(visit);
    const source = heights.get(n.id);
    const base = source?.extrude?.base ?? 0, height = source?.extrude?.height ?? 0;
    let subs = isExtrudable(n) ? transformSubpaths(nodeToSubpaths(n), nodeWorldMatrix(rdoc, n.id)) : [];
    let rings = ringsOf(subs, isExtrudable(n) && n.style.fill !== null);
    if (rings.length === 0) {
      // A line, a text, an image…: the box around it says what it lies on.
      const b = nodeBounds(rdoc, n.id, measureText);
      if (!b) return;
      const pad = TOUCH / 4;
      const [x0, y0, x1, y1] = [b.x - pad, b.y - pad, b.x + b.width + pad, b.y + b.height + pad];
      subs = [[{ type: "M", x: x0, y: y0 }, { type: "L", x: x1, y: y0 }, { type: "L", x: x1, y: y1 }, { type: "L", x: x0, y: y1 }, { type: "Z" }]];
      rings = ringsOf(subs, false);
    }
    solids.push({ node: n, opacity: source?.opacity ?? 1, subs, rings, box: subpathsBounds(subs)!, base, top: base + height, flat: base === 0 && height === 0 });
  };
  for (const layer of rdoc.layers) if (layer.visible) layer.children.forEach(visit);

  const order = new Map(solids.map((s, i) => [s, i]));
  const kept = settle(solids);
  const standing = kept.filter((s): s is Solid => !s.flat && isExtrudable(s.node));
  const ground = new Set<string>();
  const on = new Map(standing.map((s) => [s, new Set([s.node.id])]));
  const flats: SceneFlat[] = [];
  for (const s of kept) {
    if (!s.flat) continue;
    const host = s.top > 0 ? standing.findLast((o) => order.get(o)! < order.get(s)! && Math.abs(o.top - s.top) < EPS && within(s, o)) : undefined;
    (host ? on.get(host)! : ground).add(s.node.id);
    flats.push({ id: s.node.id, subs: s.subs, z: host ? s.top : 0 });
  }
  return {
    doc,
    ground: standing.length === 0 ? doc : only(doc, ground),
    solids: standing.map((solid) => {
      const at = landing(solid, standing);
      return { solid, doc: only(doc, on.get(solid)!), landing: at && { z: at.z, on: at.on?.node.id ?? null, held: at.held } };
    }),
    flats,
    crossed: crossings(standing),
  };
}

/** One standing shape, seen from the camera. Paint `walls` (view mm), then `doc` (plan mm) under `matrix`. */
export type IsoPiece = { id: string; walls: VectorDocument; doc: VectorDocument; matrix: Matrix; /** Its visible edges, in view mm (none in a part painted again). */ edges: Subpath[]; /** Paint only this of `doc` (view mm). */ clip?: Subpath[]; solid: Solid; rise: number };

/** What tells how high a floating shape is: its shadow straight below, and lines from its corners down to it. View mm. */
export type IsoHover = {
  id: string;
  shadow: Subpath[];
  /** The shadow is painted before the piece of this index. */
  before: number;
  /** Each from the shape's base to the shadow, painted before the piece of its index. */
  drops: { from: Point; to: Point; before: number }[];
};

export type IsoProjection = {
  scene: IsoScene;
  hovers: IsoHover[];
  /** How far the camera has tilted: the shadows fade in with it. */
  tilt: number;
  /** Plan → view (mm) on the ground. */
  ground: Matrix;
  /** View mm that 1 mm of height takes. */
  rise: number;
  /** From back to front. */
  pieces: IsoPiece[];
};

/** More corners than this and only the sides of the outline get a line. */
const MAX_DROPS = 8;

/** The points of a footprint that get a line down: its corners, or its two sides when it is round or has too many. */
function dropPoints(rings: readonly Ring[]): Point[] {
  const corners = rings.flatMap(({ pieces }) => pieces.filter((s, i) => !smoothJoin(pieces.at(i - 1)!, s)).map((s) => s.p0));
  if (corners.length >= 3 && corners.length <= MAX_DROPS) return corners;
  const all = rings.flatMap((r) => r.flat);
  return [all.reduce((a, b) => (b.x < a.x ? b : a)), all.reduce((a, b) => (b.x > a.x ? b : a))];
}

function hoversOf(scene: IsoScene, items: readonly Item[], rise: number): IsoHover[] {
  const solids = items.map((i) => i.solid);
  const indexOf = new Map(items.flatMap(({ solid, part }, i) => (part ? [] : [[solid.node.id, i] as const])));
  return scene.solids.flatMap(({ solid: { node }, landing }): IsoHover[] => {
    const own = indexOf.get(node.id);
    if (!landing || own === undefined) return [];
    const solid = solids[own]!;
    const host = landing.on === null ? undefined : indexOf.get(landing.on);
    const before = host === undefined ? 0 : host + 1;
    const down = lifted(IDENTITY, landing.z * rise);
    // Where it rests on another there is nothing to go down.
    const held = landing.held.map((h) => solids[indexOf.get(h.node.id)!]!);
    const loose = dropPoints(solid.rings).filter((p) => !held.some((h) => windingAll(h.rings, p) !== 0 || nearEdge(h.rings, p)));
    const drops = loose.map((p) => {
      // Shapes standing nearer to the viewer than the line hide it; its own piece always may.
      const front = solids.findIndex((o, i) => {
        if (i < before || i >= own) return false;
        const span = spanAt(o, p.x);
        return span !== null && span[0] + span[1] > 2 * p.y;
      });
      return { from: { x: p.x, y: p.y - solid.base * rise }, to: { x: p.x, y: p.y - landing.z * rise }, before: front < 0 ? own : front };
    });
    return [{ id: node.id, shadow: transformSubpaths(solid.subs, down), before, drops }];
  });
}

/** Elevation of the isometric camera over the ground: asin(1/√3). */
const ISO_ELEVATION = Math.asin(1 / Math.sqrt(3));

const lifted = (m: Matrix, by: number): Matrix => [m[0], m[1], m[2], m[3], m[4], m[5] - by];

export function projectIsoScene(scene: IsoScene, camera: IsoCamera): IsoProjection {
  const { tilt, pivot } = camera;
  const elevation = lerp(Math.PI / 2, ISO_ELEVATION, tilt);
  // Grows on the way so that, once isometric, the plan's axes measure their true length.
  const size = lerp(1, Math.sqrt(1.5), tilt);
  const flatten = Math.sin(elevation);
  const rise = size * Math.cos(elevation);
  const yaw = (camera.yaw * Math.PI) / 180;
  const a = size * Math.cos(yaw), c = -size * Math.sin(yaw);
  const b = -c * flatten, d = a * flatten;
  const ground: Matrix = [a, b, c, d, pivot.x - a * pivot.x - c * pivot.y, pivot.y - b * pivot.x - d * pivot.y];

  const docs = new Map(scene.solids.map((s) => [s.solid.node.id, s.doc]));
  const seen = scene.solids.flatMap(({ solid }) => {
    const subs = transformSubpaths(solid.subs, ground);
    const rings = ringsOf(subs, solid.node.style.fill !== null);
    return rings.length > 0 ? [{ ...solid, subs, rings, box: subpathsBounds(subs)! }] : [];
  });
  const facing: Facing = { scale: 1, rise, axisSlope: flatten, shading: "soft", strength: tilt, ownTop: true };
  const plain: Omit<Layer, "children"> = { id: "walls", name: "", visible: true, locked: false };
  const sorted = backToFront(seen, scene.crossed);
  const pieces = sorted.map((item): IsoPiece => {
    const { solid, part } = item;
    const { walls, top, rim } = solidFaces(item, facing, scene.doc.colorMode);
    // The shape itself is drawn as the top. Under it goes a plain lid: without a fill the ground would
    // show through, and with one its edge seals the joint with the walls.
    const { fill, fillGradient } = solid.node.style;
    const { blendMode, effects } = solid.node;
    const open = fill === null && !fillGradient;
    const sealed = solid.opacity === 1 && !blendMode && !effects && top.style.fill!.a === 1;
    const lid = open ? [{ ...top, opacity: Math.min(1, tilt * 4), style: { ...top.style, stroke: null } }] : sealed ? [top] : [];
    const group = createGroup([...walls, ...lid, ...rim], { opacity: solid.opacity });
    return {
      id: solid.node.id,
      walls: { ...scene.doc, variables: [], assets: {}, layers: [{ ...plain, children: [group] }] },
      doc: docs.get(solid.node.id)!,
      matrix: lifted(ground, solid.top * rise),
      edges: part ? [] : [...walls, top].flatMap((f) => transformSubpaths(nodeToSubpaths(f), fromTransform(f.transform))),
      ...(part ? { clip: transformSubpaths(outlineOf(solid.rings), lifted(IDENTITY, solid.top * rise)) } : {}),
      solid,
      rise,
    };
  });
  return { scene, ground, rise, pieces, hovers: hoversOf(scene, sorted, rise), tilt };
}

/** Whether the piece covers view point `p`, and if it does so with its top. */
function pieceAt(piece: IsoPiece, p: Point): "top" | "side" | null {
  const { rings, top, base } = piece.solid;
  const y1 = p.y + top * piece.rise, y0 = p.y + base * piece.rise;
  if (windingAll(rings, { x: p.x, y: y1 }) !== 0) return "top";
  if (windingAll(rings, { x: p.x, y: y0 }) !== 0) return "side";
  // The line of sight may cross the shape between its base and its top.
  const crosses = rings.some(({ flat }) =>
    flat.some((a, i) => {
      const b = flat[(i + 1) % flat.length]!;
      if (a.x <= p.x === b.x <= p.x) return false;
      const y = a.y + ((p.x - a.x) / (b.x - a.x)) * (b.y - a.y);
      return y >= y0 && y <= y1;
    }),
  );
  return crosses ? "side" : null;
}

/** The selectable object seen at view point `p` (mm): like `hitTest`, but in the 3D view. */
export function hitIsoScene(view: IsoProjection, p: Point, tolerance: number, measureText?: Measure, opts: ScopeOptions = {}): string | null {
  const { doc } = view.scene;
  const under = (d: VectorDocument, m: Matrix) => hitTest(d, applyToPoint(invert(m), p), tolerance, measureText, opts);
  for (const piece of view.pieces.toReversed()) {
    const where = pieceAt(piece, p);
    if (where === null) continue;
    const onTop = where === "top" ? under(piece.doc, piece.matrix) : null;
    if (onTop !== null) return onTop;
    if (!isEditable(doc, piece.id)) continue;
    // Up to what a click selects: the layer's child, or the scope group's.
    let found = findNode(doc, piece.id);
    while (found && found.parent.id !== opts.scope && !doc.layers.some((l) => l.id === found!.parent.id)) found = findNode(doc, found.parent.id);
    if (found && (opts.scope === undefined || found.parent.id === opts.scope)) return found.node.id;
  }
  return under(view.scene.ground, view.ground);
}

/** The outlines (view mm) of the objects `ids`, groups included: what the selection highlights. */
export function isoOutlines(view: IsoProjection, ids: readonly string[]): Subpath[] {
  if (ids.length === 0) return [];
  const wanted = new Set<string>();
  const add = (n: SceneNode) => {
    wanted.add(n.id);
    if (n.type === "group") n.children.forEach(add);
  };
  for (const id of ids) {
    const n = findNode(view.scene.doc, id)?.node;
    if (n) add(n);
  }
  return [
    ...view.scene.flats.filter((f) => wanted.has(f.id)).flatMap((f) => transformSubpaths(f.subs, lifted(view.ground, f.z * view.rise))),
    ...view.pieces.filter((p) => wanted.has(p.id)).flatMap((p) => p.edges),
  ];
}

/** The box (view mm) around the artboards and everything that stands on them. */
export function isoSceneBounds(view: IsoProjection): Box {
  const sheets = view.scene.doc.artboards.map((a): Subpath => {
    const at = (x: number, y: number) => applyToPoint(view.ground, { x, y });
    const [p, ...rest] = [at(a.x, a.y), at(a.x + a.width, a.y), at(a.x + a.width, a.y + a.height), at(a.x, a.y + a.height)];
    return [{ type: "M", ...p! }, ...rest.map((q) => ({ type: "L" as const, ...q })), { type: "Z" }];
  });
  return subpathsBounds([...sheets, ...view.hovers.flatMap((h) => h.shadow), ...view.pieces.flatMap((p) => p.edges)])!;
}

// ---------- commands ----------

export const DEFAULT_ISO_VIEW: Omit<IsoView, "sourceIds"> = { corner: "se", scale: 1, shading: "soft" };

/** The top-level objects of `ids` that a view can show (shapes, or groups with some shape inside). */
function viewSources(doc: VectorDocument, ids: readonly string[]): string[] {
  return topmost(doc, ids)
    .map((f) => f.node.id)
    .filter((id) => collectSources(doc, [id]).length > 0);
}

export const canCreateIsoView = (doc: VectorDocument, ids: readonly string[]): boolean => viewSources(doc, ids).length > 0;

/** Creates the linked view of `ids` to the right of them, on top of their layer. */
export function createIsoViewCommands(
  doc: VectorDocument,
  ids: readonly string[],
  options: Partial<Omit<IsoView, "sourceIds">> = {},
): { commands: Command[]; resultId: string | null } {
  const none = { commands: [], resultId: null };
  const sourceIds = viewSources(doc, ids);
  if (sourceIds.length === 0) return none;
  const isoView: IsoView = { ...DEFAULT_ISO_VIEW, ...options, sourceIds };
  const children = buildIsoView(doc, isoView);
  if (children.length === 0) return none;

  const group = createGroup(children, { name: "Vista isométrica", isoView });
  const layer = doc.layers.find((l) => {
    let up = findNode(doc, sourceIds[0]!);
    while (up && up.parent.id !== l.id) up = findNode(doc, up.parent.id);
    return up !== undefined && up !== null;
  });
  const target = layer && !layer.locked ? layer : doc.layers.find((l) => !l.locked);
  if (!target) return none;

  const probe: VectorDocument = { ...doc, layers: [{ ...target, children: [group] }] };
  const view = nodeBounds(probe, group.id);
  let right = -Infinity, top = Infinity, bottom = -Infinity;
  for (const id of sourceIds) {
    const b = nodeBounds(doc, id);
    if (!b) continue;
    right = Math.max(right, b.x + b.width);
    top = Math.min(top, b.y);
    bottom = Math.max(bottom, b.y + b.height);
  }
  if (!view || right === -Infinity) return none;
  group.transform = {
    ...group.transform,
    x: round(right + VIEW_GAP - view.x, 1e3),
    y: round((top + bottom) / 2 - view.y - view.height / 2, 1e3),
  };
  return { commands: [{ type: "createNode", parentId: target.id, node: group }], resultId: group.id };
}

/** Breaks the link: the view stays as it is, an ordinary group. */
export function unlinkIsoViewCommands(doc: VectorDocument, id: string): Command[] {
  return isEditable(doc, id) && isIsoView(findNode(doc, id)?.node) ? [{ type: "updateNode", id, patch: { isoView: null } }] : [];
}

/** Breaks the link and takes the faces out of their per-solid groups, ready to edit one by one. */
export function expandIsoViewCommands(doc: VectorDocument, id: string): Command[] {
  const commands = unlinkIsoViewCommands(doc, id);
  const view = findNode(doc, id)?.node;
  if (commands.length === 0 || !isIsoView(view)) return [];
  let index = 0;
  for (const solid of view.children) {
    const t = solid.transform;
    const plain = t.x === 0 && t.y === 0 && t.rotation === 0 && t.scaleX === 1 && t.scaleY === 1;
    if (solid.type !== "group" || !plain || solid.opacity < 1 || solid.effects || solid.blendMode || !solid.visible) {
      index++;
      continue;
    }
    for (const face of solid.children) commands.push({ type: "moveNode", id: face.id, parentId: id, index: index++ });
    commands.push({ type: "deleteNode", id: solid.id });
  }
  return commands;
}

// ---------- link ----------

/** `value` as text without ids and with sorted keys: equal for faces that look the same. */
function look(value: unknown): string {
  return JSON.stringify(value, (key, v: unknown) => {
    if (key === "id") return undefined;
    if (typeof v !== "object" || v === null || Array.isArray(v)) return v;
    return Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)));
  });
}

/** Everything of the document a view is drawn from. Edits share what they do not touch, so identity is enough. */
function inputsOf(doc: VectorDocument, view: IsoView): unknown[] {
  const out: unknown[] = [view, doc.variables, doc.colorMode];
  for (const id of view.sourceIds) {
    const found = findNode(doc, id);
    out.push(found?.node);
    for (let up = found && findNode(doc, found.parent.id); up; up = findNode(doc, up.parent.id)) {
      out.push(up.node.transform, up.node.bindings);
    }
  }
  return out;
}

const siblingOrder = (doc: VectorDocument, view: IsoView) => collectSources(doc, view.sourceIds).map((s) => s.node.id).join();

/**
 * The commands that bring every linked view of `after` up to date with an edit made on `before`.
 * A deleted original leaves its views; a view left without originals becomes an ordinary group.
 */
export function syncIsoViewsCommands(before: VectorDocument, after: VectorDocument): Command[] {
  if (before === after) return [];
  const views: IsoGroup[] = [];
  walkNodes(after, (n) => {
    if (isIsoView(n)) views.push(n);
  });
  const out: Command[] = [];
  for (const g of views) {
    const old = findNode(before, g.id)?.node;
    if (isIsoView(old)) {
      const a = inputsOf(before, old.isoView), b = inputsOf(after, g.isoView);
      if (a.length === b.length && a.every((v, i) => v === b[i]) && siblingOrder(before, old.isoView) === siblingOrder(after, g.isoView)) continue;
    }
    const sourceIds = g.isoView.sourceIds.filter((id) => findNode(after, id));
    if (sourceIds.length === 0) {
      out.push({ type: "updateNode", id: g.id, patch: { isoView: null } });
      continue;
    }
    const isoView = { ...g.isoView, sourceIds };
    if (sourceIds.length < g.isoView.sourceIds.length) out.push({ type: "updateNode", id: g.id, patch: { isoView } });
    const children = buildIsoView(after, isoView);
    // Originals that show nothing for now (an outline left open while editing) keep the last drawing.
    if (children.length === 0 || look(children) === look(g.children)) continue;
    for (const c of g.children) out.push({ type: "deleteNode", id: c.id });
    for (const node of children) out.push({ type: "createNode", parentId: g.id, node });
  }
  return out;
}
