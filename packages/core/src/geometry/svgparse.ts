import { rgb, type RgbColor } from "../color";
import type { PathNode, PathPoint, Point } from "../model/types";
import { applyToPoint, IDENTITY, multiply, type Matrix } from "./matrix";

export type PathSubpath = PathNode["subpaths"][number];

export type ParsedSvgPath = {
  subpaths: PathSubpath[];
  fill: RgbColor;
  opacity: number;
};

export type ParsedSvg = {
  width: number;
  height: number;
  paths: ParsedSvgPath[];
};

const round4 = (n: number): number => {
  const r = Math.round(n * 1e4) / 1e4;
  return r === 0 ? 0 : r;
};

const pt = (x: number, y: number): Point => ({ x: round4(x), y: round4(y) });

function dist(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/**
 * True when cubic control points `c1`, `c2` lie collinearly on segment `p0 -> p3` within `eps`
 * (VTracer emits linear edges as 1/3–2/3 cubics; collapsing them yields crisp corner nodes).
 */
function isStraightCubic(p0: Point, c1: Point, c2: Point, p3: Point, eps: number): boolean {
  const dx = p3.x - p0.x;
  const dy = p3.y - p0.y;
  const len = Math.hypot(dx, dy);
  if (len <= eps) {
    return dist(p0, c1) <= eps && dist(p0, c2) <= eps;
  }
  const ux = dx / len;
  const uy = dy / len;
  for (const c of [c1, c2]) {
    const vx = c.x - p0.x;
    const vy = c.y - p0.y;
    const perp = Math.abs(vx * uy - vy * ux);
    if (perp > eps) return false;
    const proj = vx * ux + vy * uy;
    if (proj < -eps || proj > len + eps) return false;
  }
  return true;
}

/** Classifies a PathPoint's handle continuity from its `in` and `out` handles. */
function classifyPoint(p: PathPoint): PathPoint["kind"] {
  if (!p.in || !p.out) return "corner";
  const ix = p.in.x - p.x;
  const iy = p.in.y - p.y;
  const ox = p.out.x - p.x;
  const oy = p.out.y - p.y;
  const il = Math.hypot(ix, iy);
  const ol = Math.hypot(ox, oy);
  if (il < 1e-4 || ol < 1e-4) return "corner";
  // Opposite directions => dot / (il * ol) ≈ -1.
  const cos = (ix * ox + iy * oy) / (il * ol);
  if (cos > -0.996) return "corner"; // ~5 deg tolerance
  const ratio = Math.min(il, ol) / Math.max(il, ol);
  return ratio > 0.98 ? "symmetric" : "smooth";
}

/** Converts an SVG elliptical arc to 1..4 cubic Bezier segments in absolute coordinates. */
function arcToCubics(
  x1: number,
  y1: number,
  rxIn: number,
  ryIn: number,
  phiDeg: number,
  largeArc: boolean,
  sweep: boolean,
  x2: number,
  y2: number,
): [Point, Point, Point][] {
  if (Math.hypot(x2 - x1, y2 - y1) < 1e-6) return [];
  let rx = Math.abs(rxIn);
  let ry = Math.abs(ryIn);
  if (rx < 1e-6 || ry < 1e-6) {
    return [[{ x: x1, y: y1 }, { x: x2, y: y2 }, { x: x2, y: y2 }]];
  }
  const phi = (phiDeg * Math.PI) / 180;
  const cosP = Math.cos(phi);
  const sinP = Math.sin(phi);
  const dx2 = (x1 - x2) / 2;
  const dy2 = (y1 - y2) / 2;
  const x1p = cosP * dx2 + sinP * dy2;
  const y1p = -sinP * dx2 + cosP * dy2;

  const rx2 = rx * rx;
  const ry2 = ry * ry;
  const x1p2 = x1p * x1p;
  const y1p2 = y1p * y1p;
  const lambda = x1p2 / rx2 + y1p2 / ry2;
  if (lambda > 1) {
    const s = Math.sqrt(lambda);
    rx *= s;
    ry *= s;
  }

  const rx2s = rx * rx;
  const ry2s = ry * ry;
  const num = Math.max(0, rx2s * ry2s - rx2s * y1p2 - ry2s * x1p2);
  const den = rx2s * y1p2 + ry2s * x1p2;
  const factor = den === 0 ? 0 : Math.sqrt(num / den) * (largeArc === sweep ? -1 : 1);
  const cxp = (factor * rx * y1p) / ry;
  const cyp = (-factor * ry * x1p) / rx;
  const cx = cosP * cxp - sinP * cyp + (x1 + x2) / 2;
  const cy = sinP * cxp + cosP * cyp + (y1 + y2) / 2;

  const vecAngle = (ux: number, uy: number, vx: number, vy: number) => {
    const dot = ux * vx + uy * vy;
    const len = Math.hypot(ux, uy) * Math.hypot(vx, vy);
    const a = Math.acos(Math.max(-1, Math.min(1, len === 0 ? 1 : dot / len)));
    return ux * vy - uy * vx < 0 ? -a : a;
  };

  const ux = (x1p - cxp) / rx;
  const uy = (y1p - cyp) / ry;
  const vx = (-x1p - cxp) / rx;
  const vy = (-y1p - cyp) / ry;
  const theta1 = vecAngle(1, 0, ux, uy);
  let dTheta = vecAngle(ux, uy, vx, vy);
  if (!sweep && dTheta > 0) dTheta -= 2 * Math.PI;
  if (sweep && dTheta < 0) dTheta += 2 * Math.PI;

  const segs = Math.max(1, Math.ceil(Math.abs(dTheta) / (Math.PI / 2)));
  const delta = dTheta / segs;
  const alpha = (4 / 3) * Math.tan(delta / 4);

  const mapPt = (px: number, py: number): Point => ({
    x: cx + cosP * px * rx - sinP * py * ry,
    y: cy + sinP * px * rx + cosP * py * ry,
  });

  const out: [Point, Point, Point][] = [];
  for (let i = 0; i < segs; i++) {
    const t1 = theta1 + i * delta;
    const t2 = t1 + delta;
    const c1x = Math.cos(t1) - alpha * Math.sin(t1);
    const c1y = Math.sin(t1) + alpha * Math.cos(t1);
    const c2x = Math.cos(t2) + alpha * Math.sin(t2);
    const c2y = Math.sin(t2) - alpha * Math.cos(t2);
    out.push([mapPt(c1x, c1y), mapPt(c2x, c2y), mapPt(Math.cos(t2), Math.sin(t2))]);
  }
  return out;
}

class PathScanner {
  private pos = 0;
  constructor(private readonly src: string) {}

  skipSep(): void {
    while (this.pos < this.src.length) {
      const ch = this.src.charCodeAt(this.pos);
      if (ch === 32 || ch === 9 || ch === 10 || ch === 13 || ch === 44) this.pos++;
      else break;
    }
  }

  hasMore(): boolean {
    this.skipSep();
    return this.pos < this.src.length;
  }

  peekCommand(): string | null {
    this.skipSep();
    if (this.pos >= this.src.length) return null;
    const ch = this.src[this.pos]!;
    if (/[A-Za-z]/.test(ch)) {
      this.pos++;
      return ch;
    }
    return null;
  }

  hasNumber(): boolean {
    this.skipSep();
    if (this.pos >= this.src.length) return false;
    const ch = this.src[this.pos]!;
    return (ch >= "0" && ch <= "9") || ch === "+" || ch === "-" || ch === ".";
  }

  readNumber(): number {
    this.skipSep();
    const start = this.pos;
    if (this.pos < this.src.length && (this.src[this.pos] === "+" || this.src[this.pos] === "-")) {
      this.pos++;
    }
    let hasDigits = false;
    while (this.pos < this.src.length && this.src[this.pos]! >= "0" && this.src[this.pos]! <= "9") {
      hasDigits = true;
      this.pos++;
    }
    if (this.pos < this.src.length && this.src[this.pos] === ".") {
      this.pos++;
      while (this.pos < this.src.length && this.src[this.pos]! >= "0" && this.src[this.pos]! <= "9") {
        hasDigits = true;
        this.pos++;
      }
    }
    if (hasDigits && this.pos < this.src.length && (this.src[this.pos] === "e" || this.src[this.pos] === "E")) {
      const expStart = this.pos;
      this.pos++;
      if (this.pos < this.src.length && (this.src[this.pos] === "+" || this.src[this.pos] === "-")) {
        this.pos++;
      }
      let expDigits = false;
      while (this.pos < this.src.length && this.src[this.pos]! >= "0" && this.src[this.pos]! <= "9") {
        expDigits = true;
        this.pos++;
      }
      if (!expDigits) this.pos = expStart;
    }
    const raw = this.src.slice(start, this.pos);
    const n = Number(raw);
    return Number.isFinite(n) ? n : 0;
  }

  readFlag(): boolean {
    this.skipSep();
    if (this.pos >= this.src.length) return false;
    const ch = this.src[this.pos]!;
    if (ch === "0" || ch === "1") {
      this.pos++;
      return ch === "1";
    }
    return this.readNumber() !== 0;
  }
}

export type ParsePathOptions = {
  /** Affine transform applied to every parsed coordinate and handle. */
  matrix?: Matrix;
  /** Straight-line tolerance (in destination units) for collapsing linear cubic handles. Default 1e-3. */
  straightEps?: number;
};

/**
 * Parses an SVG `d` attribute into Vector `PathNode["subpaths"]` with cubic Bezier handles.
 * Straight-line cubics are simplified to clean corner handles, closing endpoints are merged,
 * and vertex continuity (`corner` / `smooth` / `symmetric`) is inferred automatically.
 */
export function parseSvgPathData(d: string, opts?: ParsePathOptions): PathSubpath[] {
  const matrix = opts?.matrix ?? IDENTITY;
  const straightEps = opts?.straightEps ?? 1e-3;
  const scanner = new PathScanner(d);
  const subpaths: PathSubpath[] = [];

  let current = null as { closed: boolean; points: PathPoint[] } | null;
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  let lastCmd = "";
  let lastC2 = null as Point | null;
  let lastQ1 = null as Point | null;

  const xf = (x: number, y: number): Point => {
    const p = applyToPoint(matrix, { x, y });
    return pt(p.x, p.y);
  };

  const finishCurrent = () => {
    if (!current || current.points.length === 0) {
      current = null;
      return;
    }
    const pts = current.points;
    if (current.closed && pts.length > 1) {
      const first = pts[0]!;
      const last = pts[pts.length - 1]!;
      if (dist(first, last) <= 1e-3) {
        if (last.in !== null) first.in = last.in;
        pts.pop();
      }
    }
    if (pts.length >= 2) {
      for (const p of pts) p.kind = classifyPoint(p);
      subpaths.push(current);
    }
    current = null;
  };

  const startSubpath = (x: number, y: number) => {
    finishCurrent();
    cx = x;
    cy = y;
    sx = x;
    sy = y;
    const p = xf(x, y);
    current = { closed: false, points: [{ x: p.x, y: p.y, in: null, out: null, kind: "corner" }] };
  };

  const addLine = (x: number, y: number) => {
    if (!current) startSubpath(cx, cy);
    const prev = current!.points[current!.points.length - 1]!;
    const p = xf(x, y);
    cx = x;
    cy = y;
    if (dist(prev, p) <= 1e-4) return;
    current!.points.push({ x: p.x, y: p.y, in: null, out: null, kind: "corner" });
  };

  const addCubic = (x1: number, y1: number, x2: number, y2: number, x: number, y: number) => {
    if (!current) startSubpath(cx, cy);
    const prev = current!.points[current!.points.length - 1]!;
    const p0: Point = { x: prev.x, y: prev.y };
    const c1 = xf(x1, y1);
    const c2 = xf(x2, y2);
    const p3 = xf(x, y);
    cx = x;
    cy = y;

    const straight = isStraightCubic(p0, c1, c2, p3, straightEps);
    if (dist(p0, p3) <= 1e-4 && straight) return;

    if (!straight) {
      prev.out = dist(p0, c1) <= 1e-4 ? null : c1;
    }
    current!.points.push({
      x: p3.x,
      y: p3.y,
      in: straight || dist(p3, c2) <= 1e-4 ? null : c2,
      out: null,
      kind: "corner",
    });
  };

  let cmd = "";
  while (scanner.hasMore()) {
    const nextCmd = scanner.peekCommand();
    if (nextCmd !== null) {
      cmd = nextCmd;
    } else if (cmd === "") {
      break;
    } else if (cmd === "M") {
      cmd = "L";
    } else if (cmd === "m") {
      cmd = "l";
    }

    const rel = cmd === cmd.toLowerCase();
    const op = cmd.toUpperCase();

    if (op === "Z") {
      const cur = current;
      if (cur !== null) cur.closed = true;
      cx = sx;
      cy = sy;
      lastC2 = null;
      lastQ1 = null;
      lastCmd = op;
      cmd = "";
      continue;
    }

    if (!scanner.hasNumber()) {
      cmd = "";
      continue;
    }

    switch (op) {
      case "M": {
        const x = scanner.readNumber() + (rel ? cx : 0);
        const y = scanner.readNumber() + (rel ? cy : 0);
        startSubpath(x, y);
        lastC2 = null;
        lastQ1 = null;
        break;
      }
      case "L": {
        const x = scanner.readNumber() + (rel ? cx : 0);
        const y = scanner.readNumber() + (rel ? cy : 0);
        addLine(x, y);
        lastC2 = null;
        lastQ1 = null;
        break;
      }
      case "H": {
        const x = scanner.readNumber() + (rel ? cx : 0);
        addLine(x, cy);
        lastC2 = null;
        lastQ1 = null;
        break;
      }
      case "V": {
        const y = scanner.readNumber() + (rel ? cy : 0);
        addLine(cx, y);
        lastC2 = null;
        lastQ1 = null;
        break;
      }
      case "C": {
        const bx = rel ? cx : 0;
        const by = rel ? cy : 0;
        const x1 = scanner.readNumber() + bx;
        const y1 = scanner.readNumber() + by;
        const x2 = scanner.readNumber() + bx;
        const y2 = scanner.readNumber() + by;
        const x = scanner.readNumber() + bx;
        const y = scanner.readNumber() + by;
        addCubic(x1, y1, x2, y2, x, y);
        lastC2 = { x: x2, y: y2 };
        lastQ1 = null;
        break;
      }
      case "S": {
        const bx = rel ? cx : 0;
        const by = rel ? cy : 0;
        const x1 = lastC2 && (lastCmd === "C" || lastCmd === "S") ? 2 * cx - lastC2.x : cx;
        const y1 = lastC2 && (lastCmd === "C" || lastCmd === "S") ? 2 * cy - lastC2.y : cy;
        const x2 = scanner.readNumber() + bx;
        const y2 = scanner.readNumber() + by;
        const x = scanner.readNumber() + bx;
        const y = scanner.readNumber() + by;
        addCubic(x1, y1, x2, y2, x, y);
        lastC2 = { x: x2, y: y2 };
        lastQ1 = null;
        break;
      }
      case "Q": {
        const bx = rel ? cx : 0;
        const by = rel ? cy : 0;
        const qx = scanner.readNumber() + bx;
        const qy = scanner.readNumber() + by;
        const x = scanner.readNumber() + bx;
        const y = scanner.readNumber() + by;
        const x1 = cx + (2 / 3) * (qx - cx);
        const y1 = cy + (2 / 3) * (qy - cy);
        const x2 = x + (2 / 3) * (qx - x);
        const y2 = y + (2 / 3) * (qy - y);
        addCubic(x1, y1, x2, y2, x, y);
        lastQ1 = { x: qx, y: qy };
        lastC2 = null;
        break;
      }
      case "T": {
        const bx = rel ? cx : 0;
        const by = rel ? cy : 0;
        const qx: number = lastQ1 !== null && (lastCmd === "Q" || lastCmd === "T") ? 2 * cx - lastQ1.x : cx;
        const qy: number = lastQ1 !== null && (lastCmd === "Q" || lastCmd === "T") ? 2 * cy - lastQ1.y : cy;
        const x = scanner.readNumber() + bx;
        const y = scanner.readNumber() + by;
        const x1 = cx + (2 / 3) * (qx - cx);
        const y1 = cy + (2 / 3) * (qy - cy);
        const x2 = x + (2 / 3) * (qx - x);
        const y2 = y + (2 / 3) * (qy - y);
        addCubic(x1, y1, x2, y2, x, y);
        lastQ1 = { x: qx, y: qy };
        lastC2 = null;
        break;
      }
      case "A": {
        const rx = scanner.readNumber();
        const ry = scanner.readNumber();
        const rot = scanner.readNumber();
        const largeArc = scanner.readFlag();
        const sweep = scanner.readFlag();
        const x = scanner.readNumber() + (rel ? cx : 0);
        const y = scanner.readNumber() + (rel ? cy : 0);
        const cubics = arcToCubics(cx, cy, rx, ry, rot, largeArc, sweep, x, y);
        for (const [c1, c2, p] of cubics) {
          addCubic(c1.x, c1.y, c2.x, c2.y, p.x, p.y);
        }
        lastC2 = null;
        lastQ1 = null;
        break;
      }
      default:
        cmd = "";
        break;
    }
    lastCmd = op;
  }

  finishCurrent();
  return subpaths;
}

const NAMED_COLORS: Record<string, [number, number, number]> = {
  black: [0, 0, 0],
  white: [255, 255, 255],
  red: [255, 0, 0],
  green: [0, 128, 0],
  blue: [0, 0, 255],
  yellow: [255, 255, 0],
  cyan: [0, 255, 255],
  magenta: [255, 0, 255],
  gray: [128, 128, 128],
  grey: [128, 128, 128],
};

/** Parses `#rgb`, `#rrggbb`, `#rrggbbaa`, `rgb(...)`, `rgba(...)`, or basic CSS color names. */
export function parseSvgColor(raw: string): RgbColor | null {
  const s = raw.trim().toLowerCase();
  if (!s || s === "none" || s === "transparent") return null;

  const named = NAMED_COLORS[s];
  if (named) return rgb(named[0], named[1], named[2], 1);

  if (s.startsWith("#")) {
    const hex = s.slice(1);
    if (hex.length === 3 && /^[0-9a-f]{3}$/.test(hex)) {
      return rgb(
        parseInt(hex[0]! + hex[0]!, 16),
        parseInt(hex[1]! + hex[1]!, 16),
        parseInt(hex[2]! + hex[2]!, 16),
        1,
      );
    }
    if (hex.length === 6 && /^[0-9a-f]{6}$/.test(hex)) {
      return rgb(
        parseInt(hex.slice(0, 2), 16),
        parseInt(hex.slice(2, 4), 16),
        parseInt(hex.slice(4, 6), 16),
        1,
      );
    }
    if (hex.length === 8 && /^[0-9a-f]{8}$/.test(hex)) {
      return rgb(
        parseInt(hex.slice(0, 2), 16),
        parseInt(hex.slice(2, 4), 16),
        parseInt(hex.slice(4, 6), 16),
        parseInt(hex.slice(6, 8), 16) / 255,
      );
    }
    return null;
  }

  const m = /^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)$/.exec(s);
  if (m) {
    const clamp255 = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
    const a = m[4] === undefined ? 1 : Math.max(0, Math.min(1, Number(m[4])));
    return rgb(clamp255(Number(m[1])), clamp255(Number(m[2])), clamp255(Number(m[3])), a);
  }
  return null;
}

/** Parses an SVG `transform` attribute (`translate`, `scale`, `rotate`, `matrix`). */
export function parseSvgTransform(raw: string): Matrix {
  let m: Matrix = IDENTITY;
  const re = /([a-zA-Z]+)\s*\(([^)]*)\)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(raw)) !== null) {
    const fn = match[1]!.toLowerCase();
    const nums = match[2]!
      .trim()
      .split(/[\s,]+/)
      .filter(Boolean)
      .map(Number)
      .filter(Number.isFinite);
    let t: Matrix = IDENTITY;
    if (fn === "translate" && nums.length >= 1) {
      t = [1, 0, 0, 1, nums[0]!, nums[1] ?? 0];
    } else if (fn === "scale" && nums.length >= 1) {
      t = [nums[0]!, 0, 0, nums[1] ?? nums[0]!, 0, 0];
    } else if (fn === "matrix" && nums.length === 6) {
      t = [nums[0]!, nums[1]!, nums[2]!, nums[3]!, nums[4]!, nums[5]!];
    } else if (fn === "rotate" && nums.length >= 1) {
      const rad = (nums[0]! * Math.PI) / 180;
      const c = Math.cos(rad);
      const s = Math.sin(rad);
      if (nums.length >= 3) {
        const cx = nums[1]!;
        const cy = nums[2]!;
        t = multiply([1, 0, 0, 1, cx, cy], multiply([c, s, -s, c, 0, 0], [1, 0, 0, 1, -cx, -cy]));
      } else {
        t = [c, s, -s, c, 0, 0];
      }
    }
    m = multiply(m, t);
  }
  return m;
}

function parseAttributes(tagBody: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([a-zA-Z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(tagBody)) !== null) {
    attrs[m[1]!] = m[2] ?? m[3] ?? "";
  }
  return attrs;
}

function parseStyleFill(style: string): { fill?: string; opacity?: number } {
  const out: { fill?: string; opacity?: number } = {};
  for (const decl of style.split(";")) {
    const idx = decl.indexOf(":");
    if (idx === -1) continue;
    const key = decl.slice(0, idx).trim().toLowerCase();
    const val = decl.slice(idx + 1).trim();
    if (key === "fill") out.fill = val;
    else if (key === "opacity" || key === "fill-opacity") {
      const n = Number(val);
      if (Number.isFinite(n)) out.opacity = (out.opacity ?? 1) * Math.max(0, Math.min(1, n));
    }
  }
  return out;
}

type GroupState = {
  fill: RgbColor | null;
  opacity: number;
  matrix: Matrix;
};

/**
 * Parses an SVG string (such as VTracer output, with flat `<path>` or nested `<g>` groups)
 * into Vector subpaths, RGB fills, and dimensions.
 */
export function parseTracedSvg(svg: string, opts?: { straightEps?: number }): ParsedSvg {
  let width = 0;
  let height = 0;
  const paths: ParsedSvgPath[] = [];

  const stack: GroupState[] = [{ fill: rgb(0, 0, 0, 1), opacity: 1, matrix: IDENTITY }];
  const tagRe = /<\s*(\/?)\s*([a-zA-Z][\w:-]*)([^>]*?)(\/?)\s*>/g;
  let match: RegExpExecArray | null;

  while ((match = tagRe.exec(svg)) !== null) {
    const closing = match[1] === "/";
    const tag = match[2]!.toLowerCase();
    const body = match[3] ?? "";
    const selfClosing = match[4] === "/";

    if (closing) {
      if (tag === "g" && stack.length > 1) stack.pop();
      continue;
    }

    const attrs = parseAttributes(body);
    if (tag === "svg") {
      const vb = attrs.viewBox?.trim().split(/[\s,]+/).map(Number);
      const wAttr = attrs.width ? parseFloat(attrs.width) : NaN;
      const hAttr = attrs.height ? parseFloat(attrs.height) : NaN;
      width = Number.isFinite(wAttr) && wAttr > 0 ? wAttr : vb && vb.length === 4 && Number.isFinite(vb[2]) ? vb[2]! : 0;
      height = Number.isFinite(hAttr) && hAttr > 0 ? hAttr : vb && vb.length === 4 && Number.isFinite(vb[3]) ? vb[3]! : 0;
      continue;
    }

    const parent = stack[stack.length - 1]!;
    const styleProps = attrs.style ? parseStyleFill(attrs.style) : {};
    const fillAttr = attrs.fill ?? styleProps.fill;
    const fill = fillAttr !== undefined ? parseSvgColor(fillAttr) : parent.fill;
    let opacity = parent.opacity * (styleProps.opacity ?? 1);
    if (attrs.opacity !== undefined) {
      const n = Number(attrs.opacity);
      if (Number.isFinite(n)) opacity *= Math.max(0, Math.min(1, n));
    }
    if (attrs["fill-opacity"] !== undefined) {
      const n = Number(attrs["fill-opacity"]);
      if (Number.isFinite(n)) opacity *= Math.max(0, Math.min(1, n));
    }
    const matrix = attrs.transform ? multiply(parent.matrix, parseSvgTransform(attrs.transform)) : parent.matrix;

    if (tag === "g") {
      if (!selfClosing) stack.push({ fill, opacity, matrix });
      continue;
    }

    if (tag === "path" && attrs.d && fill !== null && opacity > 0) {
      const subpaths = parseSvgPathData(attrs.d, {
        matrix,
        ...(opts?.straightEps !== undefined ? { straightEps: opts.straightEps } : {}),
      });
      if (subpaths.length > 0) {
        paths.push({ subpaths, fill, opacity });
      }
    }
  }

  return { width, height, paths };
}
