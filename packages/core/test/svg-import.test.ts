import { describe, expect, it } from "vitest";
import {
  importSvgToNodes,
  type EllipseNode,
  type GroupNode,
  type LineNode,
  type PathNode,
  type RectNode,
} from "../src/index";

describe("importSvgToNodes", () => {
  it("imports rect, circle, line, polygon, path, and nested groups in mm with inherited styles", () => {
    const svg = `
      <svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="50mm" viewBox="0 0 100 50">
        <defs><linearGradient id="g1"><stop stop-color="#ff0000" /></linearGradient></defs>
        <g id="capa_logo" fill="#00ff00" stroke="#000000" stroke-width="2" stroke-dasharray="4 2">
          <rect id="fondo" x="5" y="5" width="40" height="20" rx="3" />
          <circle id="punto" cx="70" cy="25" r="10" fill="url(#g1)" stroke="none" />
          <line x1="0" y1="0" x2="10" y2="10" />
          <polygon points="10,30 20,40 0,40" />
          <path d="M50 10 C 60 0, 70 0, 80 10 Z" transform="translate(5, 5)" />
        </g>
      </svg>
    `;

    const res = importSvgToNodes(svg, { colorMode: "rgb", name: "logo.svg" });
    expect(res.widthMm).toBeCloseTo(100, 3);
    expect(res.heightMm).toBeCloseTo(50, 3);
    expect(res.nodes).toHaveLength(1);

    const group = res.nodes[0] as GroupNode;
    expect(group.type).toBe("group");
    expect(group.name).toBe("capa_logo");
    expect(group.children).toHaveLength(5);

    const rect = group.children[0] as RectNode;
    expect(rect.type).toBe("rect");
    expect(rect.width).toBeCloseTo(40, 3);
    expect(rect.height).toBeCloseTo(20, 3);
    expect(rect.radius).toEqual([3, 3, 3, 3]);
    expect(rect.style.stroke?.dash).toEqual([4, 2]);

    const circle = group.children[1] as EllipseNode;
    expect(circle.type).toBe("ellipse");
    expect(circle.width).toBeCloseTo(20, 3);
    expect(circle.style.fill).toEqual({ space: "rgb", r: 255, g: 0, b: 0, a: 1 });
    expect(circle.style.stroke).toBeNull();

    const line = group.children[2] as LineNode;
    expect(line.type).toBe("line");

    const poly = group.children[3] as PathNode;
    expect(poly.type).toBe("path");
    expect(poly.subpaths[0]!.closed).toBe(true);

    const path = group.children[4] as PathNode;
    expect(path.type).toBe("path");
    expect(path.transform.x).toBeCloseTo(55, 2);
  });

  it("converts colors to CMYK and scales down to maxWidth centered at target point", () => {
    const svg = `<svg width="200mm" height="100mm" viewBox="0 0 200 100"><rect x="0" y="0" width="200" height="100" fill="#ff0000" /></svg>`;
    const res = importSvgToNodes(svg, { colorMode: "cmyk", maxWidth: 100, center: { x: 80, y: 60 } });
    expect(res.widthMm).toBeCloseTo(100, 3);
    expect(res.heightMm).toBeCloseTo(50, 3);
    const rect = res.nodes[0] as RectNode;
    expect(rect.type).toBe("rect");
    expect(rect.style.fill?.space).toBe("cmyk");
    expect(rect.transform.x).toBeCloseTo(30, 3);
    expect(rect.transform.y).toBeCloseTo(35, 3);
  });
});
