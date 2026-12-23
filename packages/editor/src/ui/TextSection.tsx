import {
  type SceneNode,
  type TextAlign,
  type TextNode,
  type TextTransform,
  type TextVerticalAlign,
  type VectorDocument,
} from "@vector/core";
import { pendingGuards } from "../actions/registry";
import type { FontSupport, MeasureText } from "../tools/types";
import { common } from "./ColorField";
import { Field } from "./Field";
import { FontPicker } from "./FontPicker";
import { fontSize, lineHeight, paragraphSpacing, spacingPercent } from "./fields";
import { useTextFonts } from "./use-text-fonts";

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

export const ALIGNS: { value: TextAlign; label: string; paths: string }[] = [
  { value: "left", label: "Izquierda", paths: "M2 3.5h12M2 7h8.5M2 10.5h11M2 14h6.5" },
  { value: "center", label: "Centro", paths: "M2 3.5h12M3.75 7h8.5M2.5 10.5h11M4.75 14h6.5" },
  { value: "right", label: "Derecha", paths: "M2 3.5h12M5.5 7h8.5M3 10.5h11M7.5 14h6.5" },
  { value: "justify", label: "Justificar", paths: "M2 3.5h12M2 7h12M2 10.5h12M2 14h12" },
];

const VERTICAL_ALIGNS: { value: TextVerticalAlign; label: string; paths: string }[] = [
  { value: "top", label: "Arriba", paths: "M2 2.5h12M8 5.2v8.3M5.5 7.7L8 5.2l2.5 2.5" },
  { value: "middle", label: "Medio", paths: "M2 8h12M8 2v3.8M5.8 3.8L8 6l2.2-2.2M8 14v-3.8M5.8 12.2L8 10l2.2 2.2" },
  { value: "bottom", label: "Abajo", paths: "M2 13.5h12M8 2.5v8.3M5.5 8.3L8 10.8l2.5-2.5" },
];

const TEXT_CASES: { value: TextTransform; label: string; glyph: string }[] = [
  { value: "none", label: "Normal", glyph: "—" },
  { value: "uppercase", label: "Mayúsculas", glyph: "AA" },
  { value: "lowercase", label: "Minúsculas", glyph: "aa" },
  { value: "capitalize", label: "Tipo título", glyph: "Aa" },
];

const asText = (n: SceneNode): TextNode | null => (n.type === "text" ? n : null);
const pctToEm = (pct: number) => Math.round(pct * 1e4) / 1e6;

/**
 * Typography controls for the selected text objects: font family, weight, italic, size, line
 * height, character/word/paragraph spacing, horizontal & vertical alignment, text case,
 * decorations (underline/strikethrough), OpenType ligatures & kerning, box/point mode, overflow,
 * and variable insertion. Text content itself is edited directly on the canvas.
 */
export function TextSection({ doc, texts, measure, fonts, apply: applyNow }: Props) {
  /** Every edit waits for the text being edited on the canvas to commit (as an action does). */
  const apply: Props["apply"] = async (label, patchFor) => {
    await pendingGuards();
    return applyNow(label, patchFor);
  };
  const { embedded, system, family, weights, missing, hasItalic, italic, ...font } = useTextFonts({ doc, texts, fonts, apply });
  const weight = common(texts.map((t) => t.font.weight));

  const patch = (label: string, change: (t: TextNode) => Record<string, unknown> | null) =>
    void apply(label, (n) => {
      const t = asText(n);
      return t ? change(t) : null;
    });

  const boxes = texts.filter((t) => t.mode === "box");
  const mode = common(texts.map((t) => t.mode));
  const overflow = common(boxes.map((t) => t.overflow));
  const align = common(texts.map((t) => t.align));
  const verticalAlign = common(texts.map((t) => t.verticalAlign ?? "top"));
  const size = common(texts.map((t) => t.font.size));
  const lh = common(texts.map((t) => t.lineHeight));
  const ls = common(texts.map((t) => Math.round((t.letterSpacing ?? 0) * 1000) / 10));
  const ws = common(texts.map((t) => Math.round((t.wordSpacing ?? 0) * 1000) / 10));
  const ps = common(texts.map((t) => t.paragraphSpacing ?? 0));
  const ligatures = common(texts.map((t) => t.ligatures ?? true));
  const kerning = common(texts.map((t) => t.kerning ?? true));
  const textCase = common(texts.map((t) => t.textTransform ?? "none"));
  const underline = common(texts.map((t) => t.underline ?? false));
  const strikethrough = common(texts.map((t) => t.strikethrough ?? false));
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
          system={system}
          onPick={font.pickFamily}
          onUpload={font.upload}
        />
        <div className="font-style-row">
          <select
            className="vin"
            aria-label="Peso"
            value={weight === undefined ? "" : String(weight)}
            onChange={(e) => {
              const w = Number(e.target.value);
              if (w > 0) font.setWeight(w);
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
              onChange={(e) => font.setItalic(e.target.checked)}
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
                font.setSize(n);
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

        <div className="prop-grid-2">
          <div className="prop-field">
            <span className="prop-sub" title="Distancia entre caracteres">Caracteres</span>
            <Field
              label="Espaciado entre caracteres"
              number={spacingPercent}
              value={ls === undefined ? null : spacingPercent.format(ls)}
              onCommit={(text) => {
                const n = spacingPercent.parse(text);
                if (n === null) return false;
                const em = pctToEm(n);
                patch("Espaciado entre caracteres", (t) => ((t.letterSpacing ?? 0) === em ? null : { letterSpacing: em }));
                return true;
              }}
            />
          </div>
          <div className="prop-field">
            <span className="prop-sub" title="Distancia entre palabras">Palabras</span>
            <Field
              label="Espaciado entre palabras"
              number={spacingPercent}
              value={ws === undefined ? null : spacingPercent.format(ws)}
              onCommit={(text) => {
                const n = spacingPercent.parse(text);
                if (n === null) return false;
                const em = pctToEm(n);
                patch("Espaciado entre palabras", (t) => ((t.wordSpacing ?? 0) === em ? null : { wordSpacing: em }));
                return true;
              }}
            />
          </div>
        </div>

        <div className="prop-grid-2">
          <div className="prop-field">
            <span className="prop-sub" title="Espacio adicional entre párrafos">Párrafo</span>
            <Field
              label="Espaciado entre párrafos"
              number={paragraphSpacing}
              value={ps === undefined ? null : paragraphSpacing.format(ps)}
              onCommit={(text) => {
                const n = paragraphSpacing.parse(text);
                if (n === null) return false;
                patch("Espaciado entre párrafos", (t) => ((t.paragraphSpacing ?? 0) === n ? null : { paragraphSpacing: n }));
                return true;
              }}
            />
          </div>
          <div className="prop-field">
            <span className="prop-sub">Decoración</span>
            <div className="seg-group prop-seg" role="group" aria-label="Decoración">
              <button
                type="button"
                className="seg-btn"
                aria-label="Subrayado"
                title="Subrayado"
                aria-pressed={underline === true}
                onClick={() => {
                  const next = underline !== true;
                  patch("Subrayado", (t) => ((t.underline ?? false) === next ? null : { underline: next }));
                }}
              >
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M4.5 2.5v4.75a3.5 3.5 0 0 0 7 0V2.5M3 13.5h10" />
                </svg>
              </button>
              <button
                type="button"
                className="seg-btn"
                aria-label="Tachado"
                title="Tachado"
                aria-pressed={strikethrough === true}
                onClick={() => {
                  const next = strikethrough !== true;
                  patch("Tachado", (t) => ((t.strikethrough ?? false) === next ? null : { strikethrough: next }));
                }}
              >
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M11 4.8c0-1.2-1.3-2-3-2s-3 .8-3 2c0 1.1.9 1.6 2.8 2M5 11.2c0 1.2 1.3 2 3 2s3-.8 3-2c0-.7-.4-1.2-1.2-1.6M2.5 8h11" />
                </svg>
              </button>
            </div>
          </div>
        </div>

        <div className="prop-field">
          <span className="prop-sub">Alineación horizontal</span>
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
          <span className="prop-sub">Alineación vertical</span>
          <div className="seg-group prop-seg" role="group" aria-label="Alineación vertical">
            {VERTICAL_ALIGNS.map(({ value, label, paths }) => (
              <button
                key={value}
                type="button"
                className="seg-btn"
                aria-label={label}
                title={label}
                aria-pressed={verticalAlign === value}
                onClick={() =>
                  verticalAlign !== value &&
                  patch("Alineación vertical", (t) => ((t.verticalAlign ?? "top") === value ? null : { verticalAlign: value }))
                }
              >
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d={paths} />
                </svg>
              </button>
            ))}
          </div>
        </div>

        <div className="prop-field">
          <span className="prop-sub">Mayúsculas</span>
          <div className="seg-group prop-seg" role="group" aria-label="Mayúsculas">
            {TEXT_CASES.map(({ value, label, glyph }) => (
              <button
                key={value}
                type="button"
                className="seg-btn"
                aria-label={label}
                title={label}
                aria-pressed={textCase === value}
                onClick={() =>
                  textCase !== value &&
                  patch("Mayúsculas", (t) => ((t.textTransform ?? "none") === value ? null : { textTransform: value }))
                }
              >
                {glyph}
              </button>
            ))}
          </div>
        </div>

        <div className="prop-field">
          <span className="prop-sub">OpenType</span>
          <div className="prop-grid-2" role="group" aria-label="OpenType">
            <label className="chk italic-toggle">
              <input
                type="checkbox"
                aria-label="Ligaduras"
                checked={ligatures === true}
                ref={(el) => void (el && (el.indeterminate = ligatures === undefined))}
                onChange={(e) => {
                  const next = e.target.checked;
                  patch("Ligaduras", (t) => ((t.ligatures ?? true) === next ? null : { ligatures: next }));
                }}
              />
              <span>Ligaduras</span>
            </label>
            <label className="chk italic-toggle">
              <input
                type="checkbox"
                aria-label="Kerning"
                checked={kerning === true}
                ref={(el) => void (el && (el.indeterminate = kerning === undefined))}
                onChange={(e) => {
                  const next = e.target.checked;
                  patch("Kerning", (t) => ((t.kerning ?? true) === next ? null : { kerning: next }));
                }}
              />
              <span>Kerning</span>
            </label>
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
