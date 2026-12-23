import { useEffect, useState } from "react";
import type { SceneNode, TextNode, VectorDocument } from "@vector/core";
import { toBase64 } from "../edit/clipboard";
import { listFonts, uploadFont, type FontFamily } from "../net/api";
import { setLastFont } from "../tools/text";
import type { FontSupport } from "../tools/types";
import { common } from "./ColorField";
import { fontSize } from "./fields";

type Face = FontFamily["faces"][number];

const asText = (n: SceneNode): TextNode | null => (n.type === "text" ? n : null);
/** From this weight on, a face is a bold one. */
const BOLD = 600;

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

/** Every mounted user of the font list: the panel and the floating toolbar show the same fonts. */
const uploads = new Set<(refreshed: FontFamily[], uploaded: string) => void>();

type Options = {
  doc: VectorDocument;
  /** The selected texts. */
  texts: TextNode[];
  fonts: FontSupport | undefined;
  /** Sends `patchFor` as one edit with `label`; resolves once it landed. */
  apply(label: string, patchFor: (node: SceneNode) => Record<string, unknown> | null): Promise<void>;
};

export type TextFonts = {
  /** Families embedded in the document, and those of the system. */
  embedded: string[];
  system: string[];
  /** Undefined when the texts differ (as `bold` and `italic`). */
  family: string | undefined;
  weights: number[];
  /** Families in use that are nowhere to be found. */
  missing: string[];
  hasItalic: boolean;
  /** Some text can turn bold in its current style. */
  hasBold: boolean;
  bold: boolean | undefined;
  italic: boolean | undefined;
  pickFamily(name: string): void;
  setWeight(w: number): void;
  setItalic(on: boolean): void;
  toggleBold(): void;
  /** Adds `delta` pt to each text's own size. */
  stepSize(delta: number): void;
  setSize(pt: number): void;
  upload(file: File): Promise<void>;
};

/** The fonts the selected texts can take and the edits that change them; each edit is one undo step. */
export function useTextFonts({ doc, texts, fonts, apply }: Options): TextFonts {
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

  useEffect(() => {
    const onUpload = (refreshed: FontFamily[], uploaded: string) => {
      setSystem(refreshed);
      setUnavailable((u) => (u.has(uploaded) ? new Set([...u].filter((f) => f !== uploaded)) : u));
    };
    uploads.add(onUpload);
    return () => void uploads.delete(onUpload);
  }, []);

  const embedded = [...new Set(Object.values(doc.assets).flatMap((a) => (a.kind === "font" && a.family ? [a.family] : [])))];
  const known = system ?? [];
  const family = common(texts.map((t) => t.font.family));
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
    for (const tell of [...uploads]) tell(refreshed, uploaded.family);
    pickFamily(uploaded.family, refreshed);
  };

  /** The bold faces of `t`'s family in its own style. */
  const boldsOf = (t: TextNode) => facesOf(doc, known, t.font.family).filter((f) => f.style === t.font.style && f.weight >= BOLD);
  const bold = common(texts.map((t) => t.font.weight >= BOLD));

  return {
    embedded,
    system: known.map((f) => f.family),
    family,
    weights,
    missing,
    hasItalic,
    hasBold: texts.some((t) => boldsOf(t).length > 0),
    bold,
    italic,
    pickFamily: (name) => pickFamily(name),
    setWeight: (w) => setFont("Fuente", (t) => snap(t, w, t.font.style)),
    setItalic: (on) => setFont("Fuente", (t) => snap(t, t.font.weight, on ? "italic" : "normal")),
    toggleBold: () =>
      setFont("Fuente", (t) => {
        if (bold === true) return snap(t, 400, t.font.style);
        const faces = boldsOf(t);
        return t.font.weight >= BOLD || faces.length === 0 ? {} : { weight: closest(faces.map((f) => f.weight), 700) };
      }),
    stepSize: (delta) =>
      setFont("Tamaño del texto", (t) => ({ size: Math.min(fontSize.max, Math.max(fontSize.min, t.font.size + delta)) })),
    setSize: (pt) => setFont("Tamaño del texto", () => ({ size: pt })),
    upload: handleUploadFont,
  };
}
