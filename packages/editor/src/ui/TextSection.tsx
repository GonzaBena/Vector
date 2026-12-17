import { useEffect, useState } from "react";
import { type SceneNode, type TextNode, type VectorDocument } from "@vector/core";
import { pendingGuards } from "../actions/registry";
import { toBase64 } from "../edit/clipboard";
import { listFonts, uploadFont, type FontFamily } from "../net/api";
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

const ALIGNS: { value: TextNode["align"]; label: string; paths: string }[] = [
  { value: "left", label: "Izquierda", paths: "M2 3.5h12M2 7h8.5M2 10.5h11M2 14h6.5" },
  { value: "center", label: "Centro", paths: "M2 3.5h12M3.75 7h8.5M2.5 10.5h11M4.75 14h6.5" },
  { value: "right", label: "Derecha", paths: "M2 3.5h12M5.5 7h8.5M3 10.5h11M7.5 14h6.5" },
];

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

/**
 * Typography controls for the selected text objects: font family, weight, italic, size, line
 * height, alignment, box/point mode, overflow, and variable insertion. Text content itself is
 * edited directly on the canvas (double-click or Text tool).
 */
export function TextSection({ doc, texts, measure, fonts, apply: applyNow }: Props) {
  /** Every edit waits for the text being edited on the canvas to commit (as an action does). */
  const apply: Props["apply"] = async (label, patchFor) => {
    await pendingGuards();
    return applyNow(label, patchFor);
  };
  /** Families whose face could not be loaded (neither embedded nor on the server). */
  const [unavailable, setUnavailable] = useState<ReadonlySet<string>>(new Set());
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
  const shownStyle = italic === undefined ? null : italic ? "italic" : "normal";
  const weights = [
    ...new Set([...faces.filter((f) => shownStyle === null || f.style === shownStyle).map((f) => f.weight), ...texts.map((t) => t.font.weight)]),
  ].sort((a, b) => a - b);
  const missing = families.filter(
    (f) => unavailable.has(f) || (system !== null && !embedded.includes(f) && !system.some((s) => s.family === f)),
  );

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
      for (const f of picked) {
        void fonts?.ensureFont(f.family, f.weight, f.style).then(
          (ok) => ok || setUnavailable((u) => new Set(u).add(f.family)),
          () => {},
        );
      }
    }).catch(() => {});
  };

  /** `t`'s font with the face of its family nearest the wanted weight and style (as asked when the family has none). */
  const snap = (t: TextNode, weight: number, style: "normal" | "italic"): TextNode["font"] => {
    const fs = facesOf(doc, known, t.font.family);
    if (fs.length === 0) return { ...t.font, weight, style };
    const st = style === "italic" && fs.some((f) => f.style === "italic") ? "italic" : "normal";
    const same = fs.filter((f) => f.style === st);
    return { ...t.font, style: st, weight: same.length > 0 ? closest(same.map((f) => f.weight), weight) : weight };
  };

  const pickFamily = (name: string, pool: FontFamily[] = known) =>
    setFont("Fuente", (t) => {
      const fs = facesOf(doc, pool, name);
      if (fs.length === 0) return { family: name };
      const style = t.font.style === "italic" && fs.some((f) => f.style === "italic") ? "italic" : "normal";
      const same = fs.filter((f) => f.style === style);
      return { family: name, style, weight: closest(same.map((f) => f.weight), t.font.weight) };
    });

  const handleUploadFont = async (file: File) => {
    const bytes = typeof file.arrayBuffer === "function"
      ? new Uint8Array(await file.arrayBuffer())
      : new Uint8Array(await new Response(file).arrayBuffer());
    const uploader = fonts?.uploadFont ?? uploadFont;
    const uploaded = await uploader(file.name, toBase64(bytes));
    const refreshed = await list({ refresh: true }).catch(() => known);
    setSystem(refreshed);
    setUnavailable((u) => {
      if (!u.has(uploaded.family)) return u;
      const next = new Set(u);
      next.delete(uploaded.family);
      return next;
    });
    pickFamily(uploaded.family, refreshed);
  };

  const patch = (label: string, change: (t: TextNode) => Record<string, unknown> | null) =>
    void apply(label, (n) => {
      const t = asText(n);
      return t ? change(t) : null;
    });

  const boxes = texts.filter((t) => t.mode === "box");
  const mode = common(texts.map((t) => t.mode));
  const overflow = common(boxes.map((t) => t.overflow));
  const align = common(texts.map((t) => t.align));
  const size = common(texts.map((t) => t.font.size));
  const lh = common(texts.map((t) => t.lineHeight));
  const variables = doc.variables.filter((v) => v.type === "text" || v.type === "number").map((v) => v.name);

  const segmented = <T extends string>(options: [T, string][], current: T | undefined, label: string, onPick: (v: T) => void) => (
    <div className="seg-group prop-seg" role="group" aria-label={label}>
      {options.map(([v, text]) => (
        <button
          key={v}
          type="button"
          className="seg-btn"
          aria-pressed={current === v}
          onClick={() => current !== v && onPick(v)}
        >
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
        <FontPicker
          value={family ?? null}
          embedded={embedded}
          system={known.map((f) => f.family)}
          onPick={(name) => pickFamily(name)}
          onUpload={handleUploadFont}
        />
        <div className="font-style-row">
          <select
            className="vin"
            aria-label="Peso"
            value={weight === undefined ? "" : String(weight)}
            onChange={(e) => {
              const w = Number(e.target.value);
              if (w > 0) setFont("Fuente", (t) => snap(t, w, t.font.style));
            }}
          >
            {weight === undefined && <option value="" disabled>mixto</option>}
            {weights.map((w) => (
              <option key={w} value={w}>{weightLabel(w)}</option>
            ))}
          </select>
          <label className="chk italic-toggle">
            <input
              type="checkbox"
              aria-label="Cursiva"
              checked={italic === true}
              disabled={!hasItalic && texts.every((t) => t.font.style !== "italic")}
              ref={(el) => void (el && (el.indeterminate = italic === undefined))}
              onChange={(e) => {
                const style = e.target.checked ? "italic" : "normal";
                setFont("Fuente", (t) => snap(t, t.font.weight, style));
              }}
            />
            <span>Cursiva</span>
          </label>
        </div>
      </div>

      <div className="prop-group" role="group" aria-label="Texto">
        <div className="prop-title">Texto</div>

        <div className="prop-grid-2">
          <div className="prop-field">
            <span className="prop-sub">Tamaño</span>
            <Field
              label="Tamaño"
              number={fontSize}
              value={size === undefined ? null : fontSize.format(size)}
              onCommit={(text) => {
                const n = fontSize.parse(text);
                if (n === null) return false;
                setFont("Tamaño del texto", () => ({ size: n }));
                return true;
              }}
            />
          </div>
          <div className="prop-field">
            <span className="prop-sub">Interlineado</span>
            <Field
              label="Interlineado"
              number={lineHeight}
              value={lh === undefined ? null : lineHeight.format(lh)}
              onCommit={(text) => {
                const n = lineHeight.parse(text);
                if (n === null) return false;
                patch("Interlineado", (t) => (t.lineHeight === n ? null : { lineHeight: n }));
                return true;
              }}
            />
          </div>
        </div>

        <div className="prop-field">
          <span className="prop-sub">Alineación</span>
          <div className="seg-group prop-seg" role="group" aria-label="Alineación">
            {ALIGNS.map(({ value, label, paths }) => (
              <button
                key={value}
                type="button"
                className="seg-btn"
                aria-label={label}
                title={label}
                aria-pressed={align === value}
                onClick={() => align !== value && patch("Alineación", (t) => (t.align === value ? null : { align: value }))}
              >
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
                  <path d={paths} />
                </svg>
              </button>
            ))}
          </div>
        </div>

        <div className="prop-field">
          <span className="prop-sub">Tipo</span>
          {segmented<TextNode["mode"]>([["point", "Punto"], ["box", "Caja"]], mode, "Tipo", (m) =>
            patch("Tipo de texto", (t) => {
              if (t.mode === m) return null;
              if (m === "point") return { mode: "point" };
              const b = measure(t);
              return { mode: "box", width: b.width, height: b.height };
            }),
          )}
        </div>

        {boxes.length > 0 && (
          <div className="prop-field">
            <span className="prop-sub">Desborde</span>
            {segmented<TextNode["overflow"]>([["shrink", "Reducir"], ["visible", "Recortar"]], overflow, "Desborde", (o) =>
              patch("Desborde", (t) => (t.mode !== "box" || t.overflow === o ? null : { overflow: o })),
            )}
          </div>
        )}

        {variables.length > 0 && (
          <div className="prop-field">
            <span className="prop-sub">Variable</span>
            <select
              className="vin"
              aria-label="Insertar variable"
              value=""
              onChange={(e) => {
                const name = e.target.value;
                if (name !== "") {
                  patch("Insertar variable", (t) => ({ content: `${t.content}{{${name}}}` }));
                }
              }}
            >
              <option value="" disabled>Insertar variable…</option>
              {variables.map((n) => (
                <option key={n} value={n}>{`{{${n}}}`}</option>
              ))}
            </select>
          </div>
        )}
      </div>
    </>
  );
}
