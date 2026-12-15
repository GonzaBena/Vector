import { useEffect, useState } from "react";
import { type SceneNode, type TextNode, type VectorDocument } from "@vector/core";
import { listFonts, type FontFamily } from "../net/api";
import { setLastFont } from "../tools/text";
import type { FontSupport, MeasureText } from "../tools/types";
import { common } from "./ColorField";
import { Field } from "./Field";
import { FontPicker } from "./FontPicker";
import { fontSize, lineHeight } from "./fields";

type Face = FontFamily["faces"][number];
type PatchFor = (node: SceneNode) => Record<string, unknown> | null;

type Props = {
  doc: VectorDocument;
  texts: TextNode[];
  measure: MeasureText;
  fonts: FontSupport | undefined;
  /** Sends `patchFor` as one edit with `label`; resolves once it landed. */
  apply(label: string, patchFor: PatchFor): Promise<void>;
};

const WEIGHT_NAMES: Record<number, string> = {
  100: "Thin", 200: "ExtraLight", 300: "Light", 400: "Regular", 500: "Medium",
  600: "SemiBold", 700: "Bold", 800: "ExtraBold", 900: "Black",
};
const weightLabel = (w: number) => (WEIGHT_NAMES[w] ? `${w} ${WEIGHT_NAMES[w]}` : String(w));

const ALIGNS: [TextNode["align"], string][] = [["left", "Izquierda"], ["center", "Centro"], ["right", "Derecha"]];

const asText = (n: SceneNode): TextNode | null => (n.type === "text" ? n : null);

/** The faces of `family`: those embedded in `doc` and those the server has. */
function facesOf(doc: VectorDocument, system: FontFamily[], family: string): Face[] {
  const out: Face[] = [];
  const add = (f: Face) => {
    if (!out.some((o) => o.weight === f.weight && o.style === f.style)) out.push(f);
  };
  for (const a of Object.values(doc.assets)) {
    if (a.kind === "font" && a.family === family) add({ weight: a.weight ?? 400, style: a.style ?? "normal" });
  }
  system.find((s) => s.family === family)?.faces.forEach(add);
  return out;
}

/** The weight in `weights` nearest `want` (a tie goes to the heavier). */
function closest(weights: number[], want: number): number {
  return weights.reduce((best, w) => {
    const d = Math.abs(w - want);
    const bd = Math.abs(best - want);
    return d < bd || (d === bd && w > best) ? w : best;
  });
}

/** The properties of the selected texts: font, size, line height, alignment, type, overflow and content. */
export function TextSection({ doc, texts, measure, fonts, apply }: Props) {
  const [system, setSystem] = useState<FontFamily[] | null>(null);
  const list = fonts?.listFonts ?? listFonts;
  useEffect(() => {
    let live = true;
    list().then((f) => live && setSystem(f), () => {});
    return () => {
      live = false;
    };
  }, [list]);

  const embedded = [...new Set(Object.values(doc.assets).flatMap((a) => (a.kind === "font" && a.family ? [a.family] : [])))];
  const known = system ?? [];
  const family = common(texts.map((t) => t.font.family));
  const weight = common(texts.map((t) => t.font.weight));
  const italic = common(texts.map((t) => t.font.style === "italic"));
  const families = [...new Set(texts.map((t) => t.font.family))];
  const faces = families.flatMap((f) => facesOf(doc, known, f));
  const hasItalic = faces.some((f) => f.style === "italic");
  const weights = [...new Set([...faces.map((f) => f.weight), ...texts.map((t) => t.font.weight)])].sort((a, b) => a - b);
  const missing = system === null ? [] : families.filter((f) => !embedded.includes(f) && !system.some((s) => s.family === f));

  /** Applies a font change; then makes sure each new face is loaded (the exec does not wait for it). */
  const setFont = (label: string, change: (t: TextNode) => Partial<TextNode["font"]>) => {
    const picked: TextNode["font"][] = [];
    void apply(label, (node) => {
      const t = asText(node);
      if (!t) return null;
      const font = { ...t.font, ...change(t) };
      if (JSON.stringify(font) === JSON.stringify(t.font)) return null;
      picked.push(font);
      return { font };
    }).then(() => {
      if (picked[0]) setLastFont(picked[0]);
      for (const f of picked) void fonts?.ensureFont(f.family, f.weight, f.style).catch(() => {});
    });
  };

  const pickFamily = (name: string) =>
    setFont("Fuente", (t) => {
      const fs = facesOf(doc, known, name);
      if (fs.length === 0) return { family: name };
      const style = t.font.style === "italic" && fs.some((f) => f.style === "italic") ? "italic" : "normal";
      const same = fs.filter((f) => f.style === style);
      return { family: name, style, weight: closest(same.map((f) => f.weight), t.font.weight) };
    });

  const patch = (label: string, change: (t: TextNode) => Record<string, unknown> | null) =>
    void apply(label, (n) => {
      const t = asText(n);
      return t ? change(t) : null;
    });

  const boxes = texts.filter((t) => t.mode === "box");
  const mode = common(texts.map((t) => t.mode));
  const overflow = common(boxes.map((t) => t.overflow));
  const size = common(texts.map((t) => t.font.size));
  const lh = common(texts.map((t) => t.lineHeight));
  const content = common(texts.map((t) => t.content));

  const toggle = <T extends string>(options: [T, string][], current: T | undefined, label: string, onPick: (v: T) => void) => (
    <div className="mode-buttons" role="group" aria-label={label}>
      {options.map(([v, text]) => (
        <button key={v} type="button" className={current === v ? "btn pri" : "btn"} aria-pressed={current === v} onClick={() => current !== v && onPick(v)}>
          {text}
        </button>
      ))}
    </div>
  );

  return (
    <>
      <div className="prop-group" role="group" aria-label="Fuente">
        <div className="prop-title">Fuente</div>
        {missing.length > 0 && (
          <div role="alert" className="font-missing">
            {`Falta la fuente «${missing[0]}». Elegí otra.`}
          </div>
        )}
        <FontPicker value={family ?? null} embedded={embedded} system={known.map((f) => f.family)} onPick={pickFamily} />
        <div className="stroke-row">
          <select className="vin" aria-label="Peso" value={weight === undefined ? "" : String(weight)}
            onChange={(e) => {
              const w = Number(e.target.value);
              if (w > 0) setFont("Fuente", () => ({ weight: w }));
            }}>
            {weight === undefined && <option value="" disabled>mixto</option>}
            {weights.map((w) => (
              <option key={w} value={w}>{weightLabel(w)}</option>
            ))}
          </select>
          <label className="check">
            <input type="checkbox" aria-label="Cursiva" checked={italic === true} disabled={!hasItalic && italic !== true}
              ref={(el) => void (el && (el.indeterminate = italic === undefined))}
              onChange={(e) => {
                const style = e.target.checked ? "italic" : "normal";
                setFont("Fuente", () => ({ style }));
              }} />
            Cursiva
          </label>
        </div>
      </div>
      <div className="prop-group" role="group" aria-label="Texto">
        <div className="prop-title">Texto</div>
        <div className="stroke-row">
          <Field label="Tamaño" number={fontSize} value={size === undefined ? null : fontSize.format(size)}
            onCommit={(text) => {
              const n = fontSize.parse(text);
              if (n === null) return false;
              setFont("Tamaño del texto", () => ({ size: n }));
              return true;
            }} />
          <Field label="Interlineado" number={lineHeight} value={lh === undefined ? null : lineHeight.format(lh)}
            onCommit={(text) => {
              const n = lineHeight.parse(text);
              if (n === null) return false;
              patch("Interlineado", (t) => (t.lineHeight === n ? null : { lineHeight: n }));
              return true;
            }} />
        </div>
        {toggle(ALIGNS, common(texts.map((t) => t.align)), "Alineación", (align) =>
          patch("Alineación", (t) => (t.align === align ? null : { align })))}
        {toggle<TextNode["mode"]>([["point", "Punto"], ["box", "Caja"]], mode, "Tipo", (m) =>
          patch("Tipo de texto", (t) => {
            if (t.mode === m) return null;
            if (m === "point") return { mode: "point" };
            const b = measure(t);
            return { mode: "box", width: b.width, height: b.height };
          }))}
        {boxes.length > 0 &&
          toggle<TextNode["overflow"]>([["shrink", "Reducir"], ["visible", "Visible"]], overflow, "Desborde", (o) =>
            patch("Desborde", (t) => (t.mode !== "box" || t.overflow === o ? null : { overflow: o })))}
        <ContentField content={content ?? null}
          onCommit={(text) => patch("Texto", (t) => (t.content === text ? null : { content: text }))} />
      </div>
    </>
  );
}

/** The text's content: confirmed on blur or Ctrl+Enter, reverted on Esc; disabled while the texts differ. */
function ContentField({ content, onCommit }: { content: string | null; onCommit(text: string): void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    const text = draft;
    setDraft(null);
    if (text !== null && text !== content) onCommit(text);
  };
  return (
    <textarea
      className="vin"
      aria-label="Texto"
      rows={3}
      disabled={content === null}
      placeholder={content === null ? "mixto" : undefined}
      value={draft ?? content ?? ""}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          commit();
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          setDraft(null);
        }
      }}
    />
  );
}
