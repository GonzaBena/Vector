import type { TextNode } from "@vector/core";
import type { Edits } from "../../edit/node-edits";
import { common } from "../ColorField";
import { fontSize } from "../fields";
import { FontPicker } from "../FontPicker";
import { ALIGNS, sizePatch } from "../TextSection";
import type { TextFonts } from "../use-text-fonts";
import type { Entry } from "./FloatingToolbar";
import { Stepper } from "./Stepper";

/** The bar's text controls: font, size, bold, italic and alignment. */
export function textEntries(texts: TextNode[], font: TextFonts, { apply, field }: Edits): Entry[] {
  const size = common(texts.map((t) => t.font.size));
  const align = common(texts.map((t) => t.align));
  const setAlign = (value: TextNode["align"]) =>
    void apply("Alineación", (n) => (n.type !== "text" || n.align === value ? null : { align: value }));
  const lacks = (style: string) =>
    font.family === undefined ? `Estas fuentes no tienen ${style}` : `${font.family} no tiene ${style}`;

  /** N and K: a toggle in the bar, a checked item in ⋯. */
  const toggle = (id: string, label: string, glyph: string, on: boolean | undefined, missing: string | null, run: () => void): Entry => ({
    id,
    node: (
      <button type="button" className={`bar-btn bar-toggle ${id}`} aria-label={label} title={missing ?? label} aria-pressed={on === true} disabled={missing !== null} onClick={run}>
        {glyph}
      </button>
    ),
    overflow: [{ id: `bar.${id}`, label, checked: on === true, disabled: missing !== null, run }],
  });

  return [
    {
      id: "font",
      keep: true,
      node: <FontPicker value={font.family ?? null} embedded={font.embedded} system={font.system} onPick={font.pickFamily} onUpload={font.upload} />,
      overflow: [],
    },
    {
      id: "size",
      keep: true,
      node: (
        <Stepper
          label="tamaño"
          number={fontSize}
          value={size === undefined ? null : fontSize.format(size)}
          onPreview={field("Tamaño del texto", fontSize, (pt) => (n) => (n.type === "text" ? sizePatch(n, pt) : null)).onPreview}
          onCommit={(text) => {
            const n = fontSize.parse(text);
            if (n === null) return false;
            font.setSize(n);
            return true;
          }}
          onStep={font.stepSize}
        />
      ),
      overflow: [],
    },
    toggle("bold", "Negrita", "N", font.bold, !font.hasBold && font.bold !== true ? lacks(font.italic === true ? "negrita cursiva" : "negrita") : null, font.toggleBold),
    toggle("italic", "Cursiva", "K", font.italic, !font.hasItalic && font.italic === false ? lacks("cursiva") : null, () => font.setItalic(font.italic !== true)),
    {
      id: "align",
      node: (
        <span className="bar-group" role="group" aria-label="Alineación">
          {ALIGNS.filter((a) => a.value !== "justify").map(({ value, label, paths }) => (
            <button key={value} type="button" className="bar-btn bar-toggle" aria-label={label} title={label} aria-pressed={align === value} onClick={() => setAlign(value)}>
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
                <path d={paths} />
              </svg>
            </button>
          ))}
        </span>
      ),
      overflow: ALIGNS.filter((a) => a.value !== "justify").map(({ value, label }) => ({
        id: `bar.align.${value}`,
        label,
        checked: align === value,
        run: () => setAlign(value),
      })),
    },
  ];
}
