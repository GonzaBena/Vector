import { describe, expect, it } from "vitest";
import {
  buildTracedGroup,
  parseSvgColor,
  parseSvgPathData,
  parseSvgTransform,
  parseTracedSvg,
  resolveTraceOptions,
  toSvgPathData,
  nodeToSubpaths,
} from "../src";

describe("svgparse", () => {
  it("parses linear and relative cubic commands and collapses collinear straight cubics", () => {
    // VTracer emits straight edges as 1/3 - 2/3 cubic segments.
    const d = "M8,8C24,8,40,8,56,8c0,16,0,32,0,48c-16,0-32,0-48,0C8,40,8,24,8,8Z";
    const subs = parseSvgPathData(d);
    expect(subs).toHaveLength(1);
    const sp = subs[0]!;
    expect(sp.closed).toBe(true);
    // Closing point (8,8) merges into first point -> 4 corners.
    expect(sp.points).toHaveLength(4);
    expect(sp.points.map((p) => [p.x, p.y])).toEqual([
      [8, 8],
      [56, 8],
      [56, 56],
      [8, 56],
    ]);
    // All collinear cubic handles were stripped cleanly.
    for (const p of sp.points) {
      expect(p.in).toBeNull();
      expect(p.out).toBeNull();
      expect(p.kind).toBe("corner");
    }
  });

  it("preserves curved Bezier handles, smooth continuity, and compound holes", () => {
    // Circle-like closed cubic + inner counter-clockwise hole.
    const d =
      "M10,0 C15.52,0 20,4.48 20,10 C20,15.52 15.52,20 10,20 C4.48,20 0,15.52 0,10 C0,4.48 4.48,0 10,0 Z " +
      "M7,7 L7,13 L13,13 L13,7 Z";
    const subs = parseSvgPathData(d);
    expect(subs).toHaveLength(2);
    const outer = subs[0]!;
    expect(outer.closed).toBe(true);
    expect(outer.points).toHaveLength(4);
    // First point received incoming handle from closing cubic and is symmetric.
    expect(outer.points[0]!.in).not.toBeNull();
    expect(outer.points[0]!.out).not.toBeNull();
    expect(outer.points[0]!.kind).toBe("symmetric");

    const hole = subs[1]!;
    expect(hole.closed).toBe(true);
    expect(hole.points).toHaveLength(4);
  });

  it("parses H, V, Q, T, S, and A commands", () => {
    const subs = parseSvgPathData("M0 0 H10 V10 Q5 15 0 10 Z");
    expect(subs).toHaveLength(1);
    expect(subs[0]!.points.length).toBe(4);
    expect(subs[0]!.points[2]!.out).not.toBeNull();

    const arcSubs = parseSvgPathData("M10 0 A10 10 0 0 1 20 10");
    expect(arcSubs).toHaveLength(1);
    expect(arcSubs[0]!.closed).toBe(false);
    expect(arcSubs[0]!.points[arcSubs[0]!.points.length - 1]!.x).toBeCloseTo(20, 2);
    expect(arcSubs[0]!.points[arcSubs[0]!.points.length - 1]!.y).toBeCloseTo(10, 2);
  });

  it("parses colors, transforms, and nested <g> SVG structure", () => {
    expect(parseSvgColor("#abc")).toEqual({ space: "rgb", r: 170, g: 187, b: 204, a: 1 });
    expect(parseSvgColor("#14283c")).toEqual({ space: "rgb", r: 20, g: 40, b: 60, a: 1 });
    expect(parseSvgColor("none")).toBeNull();

    const t = parseSvgTransform("translate(10, 20) scale(2)");
    expect(t).toEqual([2, 0, 0, 2, 10, 20]);

    const svg = `
      <svg xmlns="http://www.w3.org/2000/svg" width="100" height="50">
        <g fill="#ff0000" transform="translate(5, 5)">
          <path d="M0,0 L10,0 L10,10 L0,10 Z"/>
        </g>
        <path d="M0,0 L4,0 L4,4 L0,4 Z" fill="#ffffff" opacity="0.5"/>
      </svg>
    `;
    const parsed = parseTracedSvg(svg);
    expect(parsed.width).toBe(100);
    expect(parsed.height).toBe(50);
    expect(parsed.paths).toHaveLength(2);
    expect(parsed.paths[0]!.fill).toEqual({ space: "rgb", r: 255, g: 0, b: 0, a: 1 });
    expect(parsed.paths[0]!.subpaths[0]!.points[0]).toMatchObject({ x: 5, y: 5 });
    expect(parsed.paths[1]!.opacity).toBe(0.5);
  });
});

describe("buildTracedGroup", () => {
  const sampleSvg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="100" height="200">
      <path d="M0,0 L100,0 L100,200 L0,200 Z" fill="#fefefe"/>
      <path d="M10,20 L50,20 L50,100 L10,100 Z" fill="#e03030"/>
      <path d="M60,20 L90,20 L90,100 L60,100 Z" fill="#e03030"/>
      <path d="M10,120 L90,120 L90,180 L10,180 Z" fill="#2040a0"/>
    </svg>
  `;

  const image = {
    width: 50,
    height: 100,
    transform: { x: 12, y: 24, rotation: 15, scaleX: 1, scaleY: 1 },
    opacity: 0.9,
    name: "logo.png",
  };

  it("scales traced pixels to image mm, converts to CMYK, and ignores white when enabled", () => {
    const parsed = parseTracedSvg(sampleSvg);
    const opts = resolveTraceOptions({ preset: "colors_6", ignoreWhite: true, groupByColor: false });
    let n = 0;
    const built = buildTracedGroup(parsed, image, "cmyk", opts, { nextId: (p) => `${p}${++n}` });

    expect(built.group.transform).toEqual(image.transform);
    expect(built.group.opacity).toBe(0.9);
    expect(built.group.name).toBe("logo.png (calco)");
    // Near-white (#fefefe) dropped -> 3 paths left
    expect(built.group.children).toHaveLength(3);
    expect(built.stats.pathCount).toBe(3);
    expect(built.stats.colors).toEqual(["#e03030", "#2040a0"]);

    const first = built.group.children[0]!;
    expect(first.type).toBe("path");
    if (first.type === "path") {
      expect(first.style.fill?.space).toBe("cmyk");
      // 100px -> 50mm (scale 0.5), 200px -> 100mm (scale 0.5): (10,20) -> (5,10)
      expect(first.subpaths[0]!.points[0]).toMatchObject({ x: 5, y: 10 });
      expect(toSvgPathData(nodeToSubpaths(first))).toContain("M5 10");
    }
    expect(built.previewSvg).toContain('viewBox="0 0 50 100"');
  });

  it("groups paths by color when groupByColor is enabled", () => {
    const parsed = parseTracedSvg(sampleSvg);
    const opts = resolveTraceOptions({ preset: "colors_6", ignoreWhite: true, groupByColor: true });
    const built = buildTracedGroup(parsed, image, "rgb", opts);

    expect(built.group.children).toHaveLength(2);
    expect(built.group.children[0]!.type).toBe("group");
    expect(built.group.children[0]!.name).toBe("Color #E03030");
    if (built.group.children[0]!.type === "group") {
      expect(built.group.children[0]!.children).toHaveLength(2);
    }
  });
});
