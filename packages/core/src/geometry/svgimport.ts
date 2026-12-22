import { convertColor, rgb, type Color, type ColorMode, type RgbColor } from "../color";
import { createGroup, createLine, createPath, createRect, createEllipse } from "../model/factory";
import type { Gradient, GradientStop, PathNode, SceneNode, Stroke, Style } from "../model/types";
import { convertGradientColorMode } from "../render/gradient";
import { applyToPoint, IDENTITY, multiply, type Matrix } from "./matrix";
import { parseSvgColor, parseSvgPathData, parseSvgTransform, type PathSubpath } from "./svgparse";

export type ImportSvgOptions = {
  colorMode?: ColorMode;
  name?: string;
  /** Center position in page mm where the imported artwork should be placed. */
  center?: { x: number; y: number };
  /** Maximum width in mm; larger SVGs are scaled down proportionally. */
  maxWidth?: number;
};

export type ImportedSvgResult = {
  nodes: SceneNode[];
  widthMm: number;
  heightMm: number;
};

const PX_TO_MM = 25.4 / 96;

const EXTRA_COLORS: Record<string, [number, number, number]> = {
  orange: [255, 165, 0],
  purple: [128, 0, 128],
  pink: [255, 192, 203],
  brown: [165, 42, 42],
  navy: [0, 0, 128],
  teal: [0, 128, 128],
  olive: [128, 128, 0],
  maroon: [128, 0, 0],
  lime: [0, 255, 0],
  aqua: [0, 255, 255],
  fuchsia: [255, 0, 255],
  silver: [192, 192, 192],
  gold: [255, 215, 0],
  coral: [255, 127, 80],
  indigo: [75, 0, 130],
  violet: [238, 130, 238],
  crimson: [220, 20, 60],
  tomato: [255, 99, 71],
  turquoise: [64, 224, 208],
  salmon: [250, 128, 114],
  khaki: [240, 230, 140],
  chocolate: [210, 105, 30],
  steelblue: [70, 130, 180],
  dodgerblue: [30, 144, 255],
  royalblue: [65, 105, 225],
  skyblue: [135, 206, 235],
  forestgreen: [34, 139, 34],
  seagreen: [46, 139, 87],
  darkgray: [169, 169, 169],
  darkgrey: [169, 169, 169],
  lightgray: [211, 211, 211],
  lightgrey: [211, 211, 211],
  dimgray: [105, 105, 105],
  dimgrey: [105, 105, 105],
  slategray: [112, 128, 144],
  slategrey: [112, 128, 144],
  beige: [245, 245, 220],
  ivory: [255, 255, 240],
  linen: [250, 240, 230],
  tan: [210, 180, 140],
  wheat: [245, 222, 179],
};

function parseLengthMm(raw: string | undefined): number | null {
  if (!raw) return null;
  const m = /^\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*([a-z%]*)\s*$/i.exec(raw);
  if (!m) return null;
  const val = Number(m[1]);
  if (!Number.isFinite(val)) return null;
  const unit = m[2]!.toLowerCase();
  switch (unit) {
    case "mm":
      return val;
    case "cm":
      return val * 10;
    case "in":
      return val * 25.4;
    case "pt":
      return (val * 25.4) / 72;
    case "pc":
      return (val * 25.4) / 6;
    case "px":
    case "":
      return val * PX_TO_MM;
    default:
      return null;
  }
}

function parseNum(raw: string | undefined, fallback = 0): number {
  if (!raw) return fallback;
  const n = parseFloat(raw);
  return Number.isFinite(n) ? n : fallback;
}

function parseColorAny(raw: string, fallbackStops?: Map<string, RgbColor>): RgbColor | null {
  const s = raw.trim();
  if (!s || s.toLowerCase() === "none" || s.toLowerCase() === "transparent") return null;
  if (s.toLowerCase() === "currentcolor") return rgb(0, 0, 0, 1);
  const urlMatch = /^url\(\s*['"]?#([^'")\s]+)['"]?\s*\)$/i.exec(s);
  if (urlMatch && fallbackStops) {
    return fallbackStops.get(urlMatch[1]!) ?? null;
  }
  const basic = parseSvgColor(s);
  if (basic) return basic;
  const extra = EXTRA_COLORS[s.toLowerCase()];
  if (extra) return rgb(extra[0], extra[1], extra[2], 1);
  return null;
}

function parseTransformFull(raw: string): Matrix {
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
    if (fn === "skewx" && nums.length >= 1) {
      const t: Matrix = [1, 0, Math.tan((nums[0]! * Math.PI) / 180), 1, 0, 0];
      m = multiply(m, t);
    } else if (fn === "skewy" && nums.length >= 1) {
      const t: Matrix = [1, Math.tan((nums[0]! * Math.PI) / 180), 0, 1, 0, 0];
      m = multiply(m, t);
    } else {
      m = multiply(m, parseSvgTransform(match[0]!));
    }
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

function parseStyleDecl(style: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const decl of style.split(";")) {
    const idx = decl.indexOf(":");
    if (idx === -1) continue;
    const key = decl.slice(0, idx).trim().toLowerCase();
    const val = decl.slice(idx + 1).trim();
    if (key && val) out[key] = val;
  }
  return out;
}

function parseCssRules(svg: string): Map<string, Record<string, string>> {
  const rules = new Map<string, Record<string, string>>();
  const styleRe = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
  let sm: RegExpExecArray | null;
  while ((sm = styleRe.exec(svg)) !== null) {
    const css = sm[1]!.replace(/\/\*[\s\S]*?\*\//g, "");
    const ruleRe = /([^{]+)\{([^}]*)\}/g;
    let rm: RegExpExecArray | null;
    while ((rm = ruleRe.exec(css)) !== null) {
      const decls = parseStyleDecl(rm[2]!);
      for (const sel of rm[1]!.split(",")) {
        const key = sel.trim();
        if (!key) continue;
        rules.set(key, { ...(rules.get(key) ?? {}), ...decls });
      }
    }
  }
  return rules;
}

function parseRatio(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const s = raw.trim();
  if (s.endsWith("%")) {
    const n = parseFloat(s.slice(0, -1));
    return Number.isFinite(n) ? n / 100 : fallback;
  }
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : fallback;
}

function parseSvgGradients(svg: string): { fallbacks: Map<string, RgbColor>; gradients: Map<string, Gradient> } {
  const fallbacks = new Map<string, RgbColor>();
  const gradients = new Map<string, Gradient>();
  const gradRe = /<(linearGradient|radialGradient)\b([^>]*)>([\s\S]*?)<\/(?:linearGradient|radialGradient)>/gi;
  let gm: RegExpExecArray | null;
  while ((gm = gradRe.exec(svg)) !== null) {
    const kind = gm[1]!.toLowerCase();
    const attrs = parseAttributes(gm[2]!);
    const id = attrs.id;
    if (!id) continue;
    const stops: GradientStop[] = [];
    const stopRe = /<stop\b([^>]*)\/?>/gi;
    let sm: RegExpExecArray | null;
    while ((sm = stopRe.exec(gm[3]!)) !== null) {
      const stopAttrs = parseAttributes(sm[1]!);
      const st = stopAttrs.style ? parseStyleDecl(stopAttrs.style) : {};
      const rawColor = stopAttrs["stop-color"] ?? st["stop-color"];
      if (!rawColor) continue;
      const c = parseColorAny(rawColor);
      if (!c) continue;
      const op = Number(stopAttrs["stop-opacity"] ?? st["stop-opacity"] ?? 1);
      const offset = Math.max(0, Math.min(1, parseRatio(stopAttrs.offset, stops.length === 0 ? 0 : 1)));
      stops.push({ offset, color: { ...c, a: c.a * (Number.isFinite(op) ? Math.max(0, Math.min(1, op)) : 1) } });
    }
    if (stops.length === 0) continue;
    fallbacks.set(id, stops[0]!.color as RgbColor);
    if (stops.length >= 2) {
      if (kind === "lineargradient") {
        const x1 = parseRatio(attrs.x1, 0);
        const y1 = parseRatio(attrs.y1, 0);
        const x2 = parseRatio(attrs.x2, 1);
        const y2 = parseRatio(attrs.y2, 0);
        const angle = (Math.atan2(y2 - y1, x2 - x1) * 180) / Math.PI;
        gradients.set(id, { type: "linear", angle: Math.round(angle * 100) / 100, stops });
      } else {
        const cx = Math.max(0, Math.min(1, parseRatio(attrs.cx, 0.5)));
        const cy = Math.max(0, Math.min(1, parseRatio(attrs.cy, 0.5)));
        const r = Math.max(0.01, parseRatio(attrs.r, 0.5));
        gradients.set(id, { type: "radial", cx, cy, r, stops });
      }
    }
  }
  return { fallbacks, gradients };
}

function matrixAvgScale(m: Matrix): number {
  const sx = Math.hypot(m[0], m[1]);
  const sy = Math.hypot(m[2], m[3]);
  return (sx + sy) * 0.5;
}

function isAxisAlignedNonNeg(m: Matrix): boolean {
  return Math.abs(m[1]) < 1e-6 && Math.abs(m[2]) < 1e-6 && m[0] > 0 && m[3] > 0;
}

type InheritedStyle = {
  fill: RgbColor | null;
  fillGradient: Gradient | null;
  fillOpacity: number;
  stroke: RgbColor | null;
  strokeOpacity: number;
  strokeWidth: number;
  strokeCap: Stroke["cap"];
  strokeJoin: Stroke["join"];
  strokeDash: number[];
  opacity: number;
  visible: boolean;
  matrix: Matrix;
};

function parseDashArray(raw: string | undefined): number[] {
  if (!raw || raw.trim().toLowerCase() === "none") return [];
  const nums = raw
    .trim()
    .split(/[\s,]+/)
    .map(Number)
    .filter((n) => Number.isFinite(n) && n >= 0);
  return nums.some((n) => n > 0) ? nums : [];
}

function parseCap(raw: string | undefined, fallback: Stroke["cap"]): Stroke["cap"] {
  if (raw === "butt" || raw === "round" || raw === "square") return raw;
  return fallback;
}

function parseJoin(raw: string | undefined, fallback: Stroke["join"]): Stroke["join"] {
  if (raw === "miter" || raw === "round" || raw === "bevel") return raw;
  return fallback;
}

function buildNodeStyle(state: InheritedStyle, colorMode: ColorMode): Style {
  const fillColor =
    state.fill === null
      ? null
      : convertColor({ ...state.fill, a: Math.max(0, Math.min(1, state.fill.a * state.fillOpacity)) }, colorMode);
  const fillGradient = state.fillGradient ? convertGradientColorMode(state.fillGradient, colorMode) : null;

  const scale = matrixAvgScale(state.matrix);
  const strokeWidth = Math.max(0, state.strokeWidth * scale);
  let stroke: Stroke | null = null;
  if (state.stroke !== null && strokeWidth > 0) {
    stroke = {
      color: convertColor(
        { ...state.stroke, a: Math.max(0, Math.min(1, state.stroke.a * state.strokeOpacity)) },
        colorMode,
      ),
      width: Math.round(strokeWidth * 1000) / 1000,
      cap: state.strokeCap,
      join: state.strokeJoin,
      dash: state.strokeDash.map((d) => Math.round(d * scale * 1000) / 1000),
    };
  }
  return { fill: fillColor, ...(fillGradient ? { fillGradient } : {}), stroke };
}

function normalizePathNode(
  subpaths: PathSubpath[],
  style: Style,
  opacity: number,
  visible: boolean,
  name: string | undefined,
  colorMode: ColorMode,
): PathNode | null {
  if (subpaths.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  for (const sp of subpaths) {
    for (const p of sp.points) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
    }
  }
  if (!Number.isFinite(minX)) minX = 0;
  if (!Number.isFinite(minY)) minY = 0;

  const shifted: PathSubpath[] = subpaths.map((sp) => ({
    closed: sp.closed,
    points: sp.points.map((p) => ({
      x: Math.round((p.x - minX) * 1e4) / 1e4,
      y: Math.round((p.y - minY) * 1e4) / 1e4,
      in: p.in ? { x: Math.round((p.in.x - minX) * 1e4) / 1e4, y: Math.round((p.in.y - minY) * 1e4) / 1e4 } : null,
      out: p.out ? { x: Math.round((p.out.x - minX) * 1e4) / 1e4, y: Math.round((p.out.y - minY) * 1e4) / 1e4 } : null,
      kind: p.kind,
    })),
  }));

  return createPath(
    {
      ...(name ? { name } : {}),
      transform: { x: Math.round(minX * 1e4) / 1e4, y: Math.round(minY * 1e4) / 1e4, rotation: 0, scaleX: 1, scaleY: 1 },
      opacity,
      visible,
      style,
      subpaths: shifted,
    },
    colorMode,
  );
}

function rectToPathD(x: number, y: number, w: number, h: number, rxIn: number, ryIn: number): string {
  const rx = Math.max(0, Math.min(rxIn, w / 2));
  const ry = Math.max(0, Math.min(ryIn, h / 2));
  if (rx <= 0 || ry <= 0) {
    return `M${x} ${y} H${x + w} V${y + h} H${x} Z`;
  }
  return [
    `M${x + rx} ${y}`,
    `H${x + w - rx}`,
    `A${rx} ${ry} 0 0 1 ${x + w} ${y + ry}`,
    `V${y + h - ry}`,
    `A${rx} ${ry} 0 0 1 ${x + w - rx} ${y + h}`,
    `H${x + rx}`,
    `A${rx} ${ry} 0 0 1 ${x} ${y + h - ry}`,
    `V${y + ry}`,
    `A${rx} ${ry} 0 0 1 ${x + rx} ${y}`,
    "Z",
  ].join(" ");
}

function ellipseToPathD(cx: number, cy: number, rx: number, ry: number): string {
  return `M${cx + rx} ${cy} A${rx} ${ry} 0 1 0 ${cx - rx} ${cy} A${rx} ${ry} 0 1 0 ${cx + rx} ${cy} Z`;
}

function parsePointsList(raw: string): { x: number; y: number }[] {
  const nums = raw
    .trim()
    .split(/[\s,]+/)
    .filter(Boolean)
    .map(Number)
    .filter(Number.isFinite);
  const pts: { x: number; y: number }[] = [];
  for (let i = 0; i + 1 < nums.length; i += 2) {
    pts.push({ x: nums[i]!, y: nums[i + 1]! });
  }
  return pts;
}

const SKIP_TAGS = new Set(["defs", "clippath", "mask", "style", "metadata", "title", "desc", "symbol", "filter", "pattern", "marker"]);

/**
 * Parses an SVG document into editable Vector scene nodes (`RectNode`, `EllipseNode`, `LineNode`,
 * `PathNode`, `GroupNode`), converting coordinates to mm, preserving group hierarchy and styles,
 * and converting colors into `colorMode`.
 */
export function importSvgToNodes(svg: string, opts: ImportSvgOptions = {}): ImportedSvgResult {
  const colorMode: ColorMode = opts.colorMode ?? "rgb";
  const cleanedSvg = svg.replace(/<!--[\s\S]*?-->/g, "");
  const cssRules = parseCssRules(cleanedSvg);
  const { fallbacks: gradFallbacks, gradients: svgGradients } = parseSvgGradients(cleanedSvg);

  // Extract root <svg> dimensions & viewBox
  const svgTagMatch = /<svg\b([^>]*)>/i.exec(cleanedSvg);
  if (!svgTagMatch) {
    return { nodes: [], widthMm: 0, heightMm: 0 };
  }
  const rootAttrs = parseAttributes(svgTagMatch[1]!);
  const vbParts = rootAttrs.viewBox
    ?.trim()
    .split(/[\s,]+/)
    .map(Number)
    .filter(Number.isFinite);
  const hasVb = vbParts !== undefined && vbParts.length === 4 && vbParts[2]! > 0 && vbParts[3]! > 0;

  let widthMm = parseLengthMm(rootAttrs.width);
  let heightMm = parseLengthMm(rootAttrs.height);
  if (widthMm === null && heightMm === null) {
    if (hasVb) {
      widthMm = vbParts![2]! * PX_TO_MM;
      heightMm = vbParts![3]! * PX_TO_MM;
    } else {
      widthMm = 100;
      heightMm = 100;
    }
  } else if (widthMm === null && heightMm !== null) {
    widthMm = hasVb ? heightMm * (vbParts![2]! / vbParts![3]!) : heightMm;
  } else if (heightMm === null && widthMm !== null) {
    heightMm = hasVb ? widthMm * (vbParts![3]! / vbParts![2]!) : widthMm;
  }

  let scaleFactor = 1;
  if (opts.maxWidth !== undefined && opts.maxWidth > 0 && widthMm! > opts.maxWidth) {
    scaleFactor = opts.maxWidth / widthMm!;
    widthMm = widthMm! * scaleFactor;
    heightMm = heightMm! * scaleFactor;
  }

  const offsetX = opts.center ? opts.center.x - widthMm! / 2 : 0;
  const offsetY = opts.center ? opts.center.y - heightMm! / 2 : 0;

  let rootMatrix: Matrix;
  if (hasVb) {
    const [vx, vy, vw, vh] = vbParts as [number, number, number, number];
    const sx = widthMm! / vw;
    const sy = heightMm! / vh;
    rootMatrix = [sx, 0, 0, sy, offsetX - vx * sx, offsetY - vy * sy];
  } else {
    const s = PX_TO_MM * scaleFactor;
    rootMatrix = [s, 0, 0, s, offsetX, offsetY];
  }

  type GroupFrame = {
    state: InheritedStyle;
    children: SceneNode[];
    name?: string;
    isRoot: boolean;
  };

  const rootState: InheritedStyle = {
    fill: rgb(0, 0, 0, 1),
    fillGradient: null,
    fillOpacity: 1,
    stroke: null,
    strokeOpacity: 1,
    strokeWidth: 1,
    strokeCap: "butt",
    strokeJoin: "miter",
    strokeDash: [],
    opacity: 1,
    visible: true,
    matrix: rootMatrix,
  };

  const stack: GroupFrame[] = [{ state: rootState, children: [], isRoot: true }];
  let skipDepth = 0;
  const tagRe = /<\s*(\/?)\s*([a-zA-Z][\w:-]*)([^>]*?)(\/?)\s*>/g;
  let match: RegExpExecArray | null;

  const resolveProps = (tag: string, attrs: Record<string, string>, parent: InheritedStyle): InheritedStyle => {
    const merged: Record<string, string> = {};
    const tagRule = cssRules.get(tag);
    if (tagRule) Object.assign(merged, tagRule);
    if (attrs.class) {
      for (const cls of attrs.class.trim().split(/\s+/)) {
        const r = cssRules.get(`.${cls}`);
        if (r) Object.assign(merged, r);
      }
    }
    if (attrs.id) {
      const r = cssRules.get(`#${attrs.id}`);
      if (r) Object.assign(merged, r);
    }
    for (const key of [
      "fill",
      "fill-opacity",
      "stroke",
      "stroke-opacity",
      "stroke-width",
      "stroke-linecap",
      "stroke-linejoin",
      "stroke-dasharray",
      "opacity",
      "display",
      "visibility",
    ]) {
      if (attrs[key] !== undefined) merged[key] = attrs[key]!;
    }
    if (attrs.style) Object.assign(merged, parseStyleDecl(attrs.style));

    const fill = merged.fill !== undefined ? parseColorAny(merged.fill, gradFallbacks) : parent.fill;
    let fillGradient = parent.fillGradient;
    if (merged.fill !== undefined) {
      const urlMatch = /^url\(\s*['"]?#([^'")\s]+)['"]?\s*\)$/i.exec(merged.fill.trim());
      fillGradient = urlMatch ? (svgGradients.get(urlMatch[1]!) ?? null) : null;
    }
    const stroke = merged.stroke !== undefined ? parseColorAny(merged.stroke, gradFallbacks) : parent.stroke;
    const fillOpacity =
      merged["fill-opacity"] !== undefined && Number.isFinite(Number(merged["fill-opacity"]))
        ? Math.max(0, Math.min(1, Number(merged["fill-opacity"])))
        : parent.fillOpacity;
    const strokeOpacity =
      merged["stroke-opacity"] !== undefined && Number.isFinite(Number(merged["stroke-opacity"]))
        ? Math.max(0, Math.min(1, Number(merged["stroke-opacity"])))
        : parent.strokeOpacity;
    const strokeWidth =
      merged["stroke-width"] !== undefined ? Math.max(0, parseNum(merged["stroke-width"], parent.strokeWidth)) : parent.strokeWidth;
    const strokeCap = parseCap(merged["stroke-linecap"], parent.strokeCap);
    const strokeJoin = parseJoin(merged["stroke-linejoin"], parent.strokeJoin);
    const strokeDash =
      merged["stroke-dasharray"] !== undefined ? parseDashArray(merged["stroke-dasharray"]) : parent.strokeDash;
    const ownOp =
      merged.opacity !== undefined && Number.isFinite(Number(merged.opacity))
        ? Math.max(0, Math.min(1, Number(merged.opacity)))
        : 1;
    const visible =
      parent.visible && merged.display?.toLowerCase() !== "none" && merged.visibility?.toLowerCase() !== "hidden";
    const matrix = attrs.transform ? multiply(parent.matrix, parseTransformFull(attrs.transform)) : parent.matrix;

    return {
      fill,
      fillGradient,
      fillOpacity,
      stroke,
      strokeOpacity,
      strokeWidth,
      strokeCap,
      strokeJoin,
      strokeDash,
      opacity: parent.opacity * ownOp,
      visible,
      matrix,
    };
  };

  while ((match = tagRe.exec(cleanedSvg)) !== null) {
    const closing = match[1] === "/";
    const rawTag = match[2]!.toLowerCase();
    const tag = rawTag.includes(":") ? rawTag.slice(rawTag.indexOf(":") + 1) : rawTag;
    const body = match[3] ?? "";
    const selfClosing = match[4] === "/";

    if (SKIP_TAGS.has(tag)) {
      if (closing) skipDepth = Math.max(0, skipDepth - 1);
      else if (!selfClosing) skipDepth++;
      continue;
    }
    if (skipDepth > 0) continue;

    if (closing) {
      if (tag === "g" && stack.length > 1) {
        const frame = stack.pop()!;
        const parent = stack[stack.length - 1]!;
        if (frame.children.length > 0) {
          if (frame.children.length === 1 && !frame.name) {
            parent.children.push(frame.children[0]!);
          } else {
            parent.children.push(
              createGroup(frame.children, frame.name ? { name: frame.name } : {}),
            );
          }
        }
      }
      continue;
    }

    if (tag === "svg") continue;

    const attrs = parseAttributes(body);
    const parentFrame = stack[stack.length - 1]!;
    const state = resolveProps(tag, attrs, parentFrame.state);
    const name = attrs["inkscape:label"] || attrs.id || undefined;

    if (tag === "g") {
      if (!selfClosing) {
        stack.push({ state, children: [], ...(name ? { name } : {}), isRoot: false });
      }
      continue;
    }

    const style = buildNodeStyle(state, colorMode);
    if (style.fill === null && !style.fillGradient && style.stroke === null) continue;

    let node: SceneNode | null = null;

    if (tag === "path" && attrs.d) {
      const subpaths = parseSvgPathData(attrs.d, { matrix: state.matrix });
      node = normalizePathNode(subpaths, style, state.opacity, state.visible, name, colorMode);
    } else if (tag === "rect") {
      const x = parseNum(attrs.x, 0);
      const y = parseNum(attrs.y, 0);
      const w = parseNum(attrs.width, 0);
      const h = parseNum(attrs.height, 0);
      if (w > 0 && h > 0) {
        let rx = attrs.rx !== undefined ? parseNum(attrs.rx, 0) : attrs.ry !== undefined ? parseNum(attrs.ry, 0) : 0;
        let ry = attrs.ry !== undefined ? parseNum(attrs.ry, 0) : rx;
        rx = Math.max(0, Math.min(rx, w / 2));
        ry = Math.max(0, Math.min(ry, h / 2));
        if (isAxisAlignedNonNeg(state.matrix) && Math.abs(rx * state.matrix[0] - ry * state.matrix[3]) < 1e-4) {
          const p0 = applyToPoint(state.matrix, { x, y });
          const rMm = Math.round(rx * state.matrix[0] * 1e4) / 1e4;
          node = createRect(
            {
              ...(name ? { name } : {}),
              width: Math.round(w * state.matrix[0] * 1e4) / 1e4,
              height: Math.round(h * state.matrix[3] * 1e4) / 1e4,
              radius: [rMm, rMm, rMm, rMm],
              transform: { x: Math.round(p0.x * 1e4) / 1e4, y: Math.round(p0.y * 1e4) / 1e4, rotation: 0, scaleX: 1, scaleY: 1 },
              opacity: state.opacity,
              visible: state.visible,
              style,
            },
            colorMode,
          );
        } else {
          const subpaths = parseSvgPathData(rectToPathD(x, y, w, h, rx, ry), { matrix: state.matrix });
          node = normalizePathNode(subpaths, style, state.opacity, state.visible, name, colorMode);
        }
      }
    } else if (tag === "circle" || tag === "ellipse") {
      const cx = parseNum(attrs.cx, 0);
      const cy = parseNum(attrs.cy, 0);
      const rx = tag === "circle" ? parseNum(attrs.r, 0) : parseNum(attrs.rx, 0);
      const ry = tag === "circle" ? rx : parseNum(attrs.ry, 0);
      if (rx > 0 && ry > 0) {
        if (isAxisAlignedNonNeg(state.matrix)) {
          const p0 = applyToPoint(state.matrix, { x: cx - rx, y: cy - ry });
          node = createEllipse(
            {
              ...(name ? { name } : {}),
              width: Math.round(rx * 2 * state.matrix[0] * 1e4) / 1e4,
              height: Math.round(ry * 2 * state.matrix[3] * 1e4) / 1e4,
              transform: { x: Math.round(p0.x * 1e4) / 1e4, y: Math.round(p0.y * 1e4) / 1e4, rotation: 0, scaleX: 1, scaleY: 1 },
              opacity: state.opacity,
              visible: state.visible,
              style,
            },
            colorMode,
          );
        } else {
          const subpaths = parseSvgPathData(ellipseToPathD(cx, cy, rx, ry), { matrix: state.matrix });
          node = normalizePathNode(subpaths, style, state.opacity, state.visible, name, colorMode);
        }
      }
    } else if (tag === "line") {
      const p1 = applyToPoint(state.matrix, { x: parseNum(attrs.x1, 0), y: parseNum(attrs.y1, 0) });
      const p2 = applyToPoint(state.matrix, { x: parseNum(attrs.x2, 0), y: parseNum(attrs.y2, 0) });
      const minX = Math.min(p1.x, p2.x);
      const minY = Math.min(p1.y, p2.y);
      node = createLine(
        {
          ...(name ? { name } : {}),
          points: [
            { x: Math.round((p1.x - minX) * 1e4) / 1e4, y: Math.round((p1.y - minY) * 1e4) / 1e4 },
            { x: Math.round((p2.x - minX) * 1e4) / 1e4, y: Math.round((p2.y - minY) * 1e4) / 1e4 },
          ],
          transform: { x: Math.round(minX * 1e4) / 1e4, y: Math.round(minY * 1e4) / 1e4, rotation: 0, scaleX: 1, scaleY: 1 },
          opacity: state.opacity,
          visible: state.visible,
          style: { fill: null, stroke: style.stroke },
        },
        colorMode,
      );
    } else if ((tag === "polyline" || tag === "polygon") && attrs.points) {
      const pts = parsePointsList(attrs.points);
      if (pts.length >= 2) {
        const d =
          `M${pts[0]!.x} ${pts[0]!.y} ` +
          pts
            .slice(1)
            .map((p) => `L${p.x} ${p.y}`)
            .join(" ") +
          (tag === "polygon" ? " Z" : "");
        const subpaths = parseSvgPathData(d, { matrix: state.matrix });
        node = normalizePathNode(subpaths, style, state.opacity, state.visible, name, colorMode);
      }
    }

    if (node) parentFrame.children.push(node);
  }

  // Close any unclosed groups gracefully
  while (stack.length > 1) {
    const frame = stack.pop()!;
    const parent = stack[stack.length - 1]!;
    if (frame.children.length > 0) {
      parent.children.push(createGroup(frame.children, frame.name ? { name: frame.name } : {}));
    }
  }

  const top = stack[0]!.children;
  if (top.length === 0) return { nodes: [], widthMm: widthMm!, heightMm: heightMm! };
  if (top.length === 1) {
    return { nodes: top, widthMm: widthMm!, heightMm: heightMm! };
  }
  const group = createGroup(top, {
    name: opts.name ?? "SVG importado",
  });
  return { nodes: [group], widthMm: widthMm!, heightMm: heightMm! };
}
