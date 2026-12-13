import type { Subpath } from "./shapes";

function num(n: number): string {
  const r = Math.round(n * 1e4) / 1e4;
  return String(r === 0 ? 0 : r);
}

export function toSvgPathData(s: Subpath[]): string {
  let out = "";
  for (const sub of s) {
    for (const seg of sub) {
      if (seg.type === "Z") out += "Z";
      else if (seg.type === "C")
        out += `C${num(seg.x1)} ${num(seg.y1)} ${num(seg.x2)} ${num(seg.y2)} ${num(seg.x)} ${num(seg.y)}`;
      else out += `${seg.type}${num(seg.x)} ${num(seg.y)}`;
    }
  }
  return out;
}
