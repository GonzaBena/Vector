import { useEffect, useRef, useState } from "react";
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
        <FontPicker
          value={family ?? null}
          embedded={embedded}
          system={known.map((f) => f.family)}
          onPick={(name) => pickFamily(name)}
          onUpload={handleUploadFont}
        />
        <div className="stroke-row">
          <select className="vin" aria-label="Peso" value={weight === undefined ? "" : String(weight)}
            onChange={(e) => {
              const w = Number(e.target.value);
              if (w > 0) setFont("Fuente", (t) => snap(t, w, t.font.style));
            }}>
            {weight === undefined && <option value="" disabled>mixto</option>}
            {weights.map((w) => (
              <option key={w} value={w}>{weightLabel(w)}</option>
            ))}
          </select>
          <label className="check">
            <input type="checkbox" aria-label="Cursiva" checked={italic === true} disabled={!hasItalic && texts.every((t) => t.font.style !== "italic")}
              ref={(el) => void (el && (el.indeterminate = italic === undefined))}
              onChange={(e) => {
                const style = e.target.checked ? "italic" : "normal";
                setFont("Fuente", (t) => snap(t, t.font.weight, style));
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
          toggle<TextNode["overflow"]>([["shrink", "Reducir"], ["visible", "Recortar"]], overflow, "Desborde", (o) =>
            patch("Desborde", (t) => (t.mode !== "box" || t.overflow === o ? null : { overflow: o })))}
        <ContentField content={content ?? null}
          variables={doc.variables.filter((v) => v.type === "text" || v.type === "number").map((v) => v.name)}
          onCommit={(text) => patch("Texto", (t) => (t.content === text ? null : { content: text }))}
          onInsert={(text) => patch("Insertar variable", (t) => (t.content === text ? null : { content: text }))} />
      </div>
    </>
  );
}

/** The text's content: confirmed on blur or Ctrl+Enter, reverted on Esc; disabled while the texts differ. */
function ContentField({ content, variables, onCommit, onInsert }: {
  content: string | null;
  /** The names of the text and number variables that can be inserted. */
  variables: string[];
  onCommit(text: string): void;
  /** Sends the content with a variable inserted (its own undo step). */
  onInsert(text: string): void;
}) {
  const area = useRef<HTMLTextAreaElement>(null);
  /** The text and selection the area had when it last changed or lost focus (the menu takes focus before it is used). */
  const caret = useRef<{ text: string; start: number; end: number } | null>(null);
  /** The text the last blur sent (the content prop catches up after the exec). */
  const sent = useRef<string | null>(null);
  const remember = (el: HTMLTextAreaElement) => {
    caret.current = { text: el.value, start: el.selectionStart, end: el.selectionEnd };
  };
  const [draft, setDraftState] = useState<string | null>(null);
  const pending = useRef<{ draft: string | null; content: string | null; onCommit(text: string): void }>({ draft: null, content, onCommit });
  pending.current.content = content;
  pending.current.onCommit = onCommit;
  const setDraft = (text: string | null) => {
    pending.current.draft = text;
    setDraftState(text);
  };
  const commit = () => {
    const text = pending.current.draft;
    setDraft(null);
    sent.current = text;
    if (text !== null && text !== content) onCommit(text);
  };
  // A selection change unmounts the field before its blur: what was typed is not lost.
  useEffect(() => {
    const p = pending.current;
    return () => {
      if (p.draft !== null && p.content !== null && p.draft !== p.content) p.onCommit(p.draft);
    };
  }, []);
  const insert = (name: string) => {
    const current = draft ?? content ?? "";
    // The remembered caret counts only while its text is the field's (or the one just sent on blur); else the cursor is at the end.
    const at = caret.current !== null && (caret.current.text === current || caret.current.text === sent.current)
      ? caret.current
      : { text: current, start: current.length, end: current.length };
    const token = `{{${name}}}`;
    setDraft(null);
    caret.current = null;
    onInsert(at.text.slice(0, at.start) + token + at.text.slice(at.end));
  };
  return (
    <>
    <textarea
      ref={area}
      className="vin"
      aria-label="Texto"
      rows={3}
      disabled={content === null}
      placeholder={content === null ? "mixto" : undefined}
      value={draft ?? content ?? ""}
      onChange={(e) => {
        setDraft(e.target.value);
        remember(e.currentTarget);
      }}
      onSelect={(e) => remember(e.currentTarget)}
      onBlur={(e) => {
        remember(e.currentTarget);
        commit();
      }}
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
    <select className="vin" aria-label="Insertar variable" value="" disabled={content === null || variables.length === 0}
      onChange={(e) => e.target.value !== "" && insert(e.target.value)}>
      <option value="" disabled>{variables.length === 0 ? "Sin variables de texto o número" : "Insertar variable"}</option>
      {variables.map((n) => (
        <option key={n} value={n}>{`{{${n}}}`}</option>
      ))}
    </select>
    </>
  );
}
