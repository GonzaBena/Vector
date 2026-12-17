import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  defaultStyle,
  findNode,
  fitPageToContentCommands,
  isEditable,
  PAGE_ANCHORS,
  resizePageAnchorCommands,
  type Color,
  type ColorMode,
  type Command,
  type ImageNode,
  type PageAnchor,
  type RectNode,
  type SceneNode,
  type Stroke,
  type TextNode,
  type VectorDocument,
} from "@vector/core";
import type { FileFlows } from "../actions/file";
import { colorModeWarning, convertColorMode } from "../actions/settings";
import type { DocStore } from "../doc/doc-store";
import { useDocSnapshot, useDocStore } from "../doc/store-context";
import { execGuardedEdit } from "../edit/run-edit";
import { pendingGuards } from "../actions/registry";
import type { Selection } from "../edit/selection";
import { mmShort } from "../view/format";
import { useOptionalView, type ViewState } from "../view/view-state";
import { BindButton, bindState, BoundChip } from "./BindButton";
import { ColorField, common, type ColorUpdate } from "./ColorField";
import { EffectsSection } from "./EffectsSection";
import { Field } from "./Field";
import { ImageSection, replaceImagePatch } from "./ImageSection";
import { matchingPresetId, PAGE_PRESETS } from "./page-presets";
import { previewDimensions } from "./dialogs/PagePreview";
import { TextSection } from "./TextSection";
import { TransformSection } from "./TransformSection";
import type { FontSupport, MeasureText } from "../tools/types";
import { measureFrame } from "../tools/types";
import { percent as percentField, size } from "./fields";

type Props = {
  selection: Selection;
  /** The canvas's text measurer and font loader (without them: the nodes' frames, no loading). */
  measure?: { current: MeasureText };
  fonts?: { current: FontSupport | undefined };
  flows?: FileFlows;
};

/** What a node's properties become; null leaves it as it is. */
type PatchFor = (node: SceneNode, doc: VectorDocument) => Record<string, unknown> | null;

const FILLED = new Set<SceneNode["type"]>(["rect", "ellipse", "path", "text"]);
const STROKED = new Set<SceneNode["type"]>(["rect", "ellipse", "line", "path", "text"]);

const CAPS: [Stroke["cap"], string][] = [["butt", "Recto"], ["round", "Redondo"], ["square", "Cuadrado"]];
const JOINS: [Stroke["join"], string][] = [["miter", "Inglete"], ["round", "Redonda"], ["bevel", "Bisel"]];

const RADIUS_LABELS = ["Superior izquierda", "Superior derecha", "Inferior derecha", "Inferior izquierda"];

const sameColor = (a: Color | null, b: Color | null) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The commands that apply `patchFor` to the objects of `ids` still editable in `doc` (one that was
 * deleted or locked meanwhile is skipped; hidden ones are kept).
 */
function commandsFor(doc: VectorDocument, ids: readonly string[], patchFor: PatchFor): Command[] {
  const out: Command[] = [];
  for (const id of ids) {
    const node = isEditable(doc, id) ? findNode(doc, id)?.node : undefined;
    const patch = node && patchFor(node, doc);
    if (patch) out.push({ type: "updateNode", id, patch });
  }
  return out;
}

/** Edits of the selected objects: each `apply` is one exec (one undo step) built at its turn. */
function edits(store: DocStore, ids: readonly string[]) {
  return {
    apply(label: string, patchFor: PatchFor): Promise<void> {
      return execGuardedEdit(store, (doc) => commandsFor(doc, ids, patchFor), label).then((sent) => {
        // A preview that ends in nothing to send (back to the old value) must not stay on screen.
        if (!sent && store.getSnapshot().preview !== null) store.setPreview(null);
      });
    },
    preview(patchFor: PatchFor | null): void {
      const show = () => {
        const doc = store.getSnapshot().document;
        const commands = patchFor && doc ? commandsFor(doc, ids, patchFor) : [];
        store.setPreview(commands.length > 0 ? commands : null);
      };
      // Not while a text being typed is committing: its preview must not be replaced.
      const pending = pendingGuards();
      if (pending === null) show();
      else void pending.then(show);
    },
  };
}
type Edits = ReturnType<typeof edits>;

/**
 * Properties of the selection (corner radius, fill, stroke, opacity); with nothing selected, the
 * document's (name, page size, color mode).
 */
export function PropertiesPanel({ selection, measure, fonts, flows }: Props) {
  const store = useDocStore();
  const view = useOptionalView();
  const [transformAnchor, setTransformAnchor] = useState<PageAnchor>("nw");
  const viewSnap = useSyncExternalStore(
    view ? view.subscribe : NOOP_SUBSCRIBE,
    () => (view ? view.getSnapshot() : null),
  );
  const { document: doc } = useDocSnapshot();
  const ids = useSyncExternalStore(selection.onChange, () => selection.ids);
  if (doc === null) return <div className="props" />;
  const nodes = ids.flatMap((id) => findNode(doc, id)?.node ?? []);
  if (viewSnap?.tool === "artboard" || nodes.length === 0) {
    return (
      <DocumentProps
        doc={doc}
        store={store}
        view={view}
        flows={flows}
        tool={viewSnap?.tool ?? "select"}
        viewAnchor={viewSnap?.pageAnchor}
        measure={measure?.current ?? measureFrame}
      />
    );
  }
  // Keyed by the selection: local state (the radius link, a slider drag) starts over with it.
  return (
    <SelectionProps
      key={ids.join(" ")}
      doc={doc}
      nodes={nodes}
      ids={ids}
      selection={selection}
      edit={edits(store, ids)}
      measure={measure?.current ?? measureFrame}
      fonts={fonts?.current}
      flows={flows}
      anchor={transformAnchor}
      onAnchor={setTransformAnchor}
    />
  );
}

const NOOP_SUBSCRIBE = () => () => {};

type SelectionPropsProps = {
  doc: VectorDocument;
  nodes: SceneNode[];
  ids: readonly string[];
  selection: Selection;
  edit: Edits;
  measure: MeasureText;
  fonts: FontSupport | undefined;
  flows: FileFlows | undefined;
  anchor: PageAnchor;
  onAnchor(next: PageAnchor): void;
};

function SelectionProps({ doc, nodes, ids, selection, edit, measure, fonts, flows, anchor, onAnchor }: SelectionPropsProps) {
  const texts = nodes.filter((n): n is TextNode => n.type === "text");
  const rects = nodes.every((n) => n.type === "rect") ? (nodes as RectNode[]) : [];
  const filled = nodes.filter((n) => FILLED.has(n.type));
  const stroked = nodes.filter((n) => STROKED.has(n.type));
  const fillBound = bindState(filled, "style.fill");
  return (
    <div className="props">
      <TransformSection doc={doc} nodes={nodes} ids={ids} measure={measure} anchor={anchor} onAnchor={onAnchor} />
      {nodes.length === 1 && nodes[0]!.type === "image" && (
        <ImageSection
          doc={doc}
          image={nodes[0] as ImageNode}
          apply={edit.apply}
          onFit={(fit) => void edit.apply("Ajuste de imagen", (n) => (n.type === "image" && n.fit !== fit ? { fit } : null))}
          {...(flows
            ? {
                onReplace: () =>
                  flows.show({
                    kind: "import",
                    title: "Reemplazar imagen",
                    confirmLabel: "Reemplazar",
                    pickImage: (assetId) => {
                      void edit.apply("Reemplazar imagen", (n, d) => replaceImagePatch(n, d, assetId));
                    },
                  }),
                onRemoveBg: () => flows.show({ kind: "removeBackground" }),
                onTrace: () => flows.show({ kind: "imageTrace" }),
              }
            : {})}
        />
      )}
      {texts.length > 0 && texts.length === nodes.length && (
        <TextSection doc={doc} texts={texts} measure={measure} fonts={fonts} apply={edit.apply} />
      )}
      {rects.length > 0 && <RadiusGroup doc={doc} rects={rects} edit={edit} />}
      {filled.length > 0 && (
        <div className="prop-group" role="group" aria-label="Relleno">
          <div className="prop-title">Relleno</div>
          <div className="bindable">
            {fillBound.kind === "free" ? (
              <ColorField
                mode={doc.colorMode}
                colors={filled.map((n) => n.style.fill)}
                what="relleno"
                noneLabel="Sin relleno"
                onChange={(update) => void edit.apply("Relleno", fillPatch(update))}
                onPreview={(update) => edit.preview(update && fillPatch(update))}
              />
            ) : (
              <BoundChip state={fillBound} what="Relleno" />
            )}
            <BindButton doc={doc} nodes={filled} property="style.fill" what="relleno" apply={edit.apply} />
          </div>
        </div>
      )}
      {stroked.length > 0 && <StrokeGroup doc={doc} nodes={stroked} edit={edit} />}
      <EffectsSection nodes={nodes} selection={selection} {...(flows ? { flows } : {})} apply={edit.apply} />
      <OpacityRow doc={doc} nodes={nodes} edit={edit} />
    </div>
  );
}

function fillPatch(update: ColorUpdate): PatchFor {
  return (node) => {
    if (!FILLED.has(node.type)) return null;
    const next = update(node.style.fill);
    return sameColor(next, node.style.fill) ? null : { style: { fill: next } };
  };
}

/** A stroke edit: objects without a stroke get the default one first (unless `change` removes it). */
function strokePatch(change: (s: Stroke) => Stroke | null): PatchFor {
  return (node, doc) => {
    if (!STROKED.has(node.type)) return null;
    const cur = node.style.stroke;
    const next = change(cur ?? defaultStyle("line", doc.colorMode).stroke!);
    if (next === null) return cur === null ? null : { style: { stroke: null } };
    return JSON.stringify(next) === JSON.stringify(cur) ? null : { style: { stroke: next } };
  };
}

function RadiusGroup({ doc, rects, edit }: { doc: VectorDocument; rects: RectNode[]; edit: Edits }) {
  const [linked, setLinked] = useState(() => rects.every((r) => r.radius.every((v) => v === r.radius[0])));
  const bound = bindState(rects, "radius");
  const commit = (corner: number, text: string): boolean => {
    const n = size.parse(text);
    if (n === null) return false;
    void edit.apply("Radio", (node) => {
      if (node.type !== "rect") return null;
      // Never more than half the short side (nor below 0).
      const v = Math.max(0, Math.min(n, Math.min(node.width, node.height) / 2));
      const next = node.radius.map((r, i) => (linked || i === corner ? v : r));
      return next.every((r, i) => r === node.radius[i]) ? null : { radius: next };
    });
    return true;
  };
  return (
    <div className="prop-group" role="group" aria-label="Radio de esquinas">
      <div className="prop-title">Radio de esquinas</div>
      <div className="bindable">
        {bound.kind !== "free" ? (
          <BoundChip state={bound} what="Radio" />
        ) : (
          <div className="radii">
            {RADIUS_LABELS.map((label, i) => {
              const v = common(rects.map((r) => r.radius[i]!));
              return <Field key={label} label={label} number={size} value={v === undefined ? null : size.format(v)} onCommit={(t) => commit(i, t)} />;
            })}
            <button type="button" className="btn" aria-label="Vincular las cuatro" title="Vincular las cuatro"
              aria-pressed={linked} onClick={() => setLinked(!linked)}>
              ∞
            </button>
          </div>
        )}
        <BindButton doc={doc} nodes={rects} property="radius" what="radio" apply={edit.apply} />
      </div>
    </div>
  );
}

function StrokeGroup({ doc, nodes, edit }: { doc: VectorDocument; nodes: SceneNode[]; edit: Edits }) {
  const mode = doc.colorMode;
  const bound = bindState(nodes, "style.stroke.color");
  const strokes = nodes.map((n) => n.style.stroke);
  const allNone = strokes.every((s) => s === null);
  /** A stroke property shared by all; "" when none has a stroke; null when they differ. */
  const shared = <T,>(get: (s: Stroke) => T): T | "" | null => {
    if (allNone) return "";
    if (strokes.some((s) => s === null)) return null;
    return common(strokes.map((s) => get(s!))) ?? null;
  };
  const width = shared((s) => s.width);
  const select = (label: string, options: [string, string][], value: string | null, key: "cap" | "join") => (
    <select
      className="vin"
      aria-label={label}
      value={value ?? ""}
      onChange={(e) => {
        const v = e.target.value;
        if (v !== "") void edit.apply("Trazo", strokePatch((s) => ({ ...s, [key]: v })));
      }}
    >
      {(value === null || value === "") && (
        <option value="" disabled>
          {value === null ? "mixto" : "—"}
        </option>
      )}
      {options.map(([v, text]) => (
        <option key={v} value={v}>
          {text}
        </option>
      ))}
    </select>
  );
  return (
    <div className="prop-group" role="group" aria-label="Trazo">
      <div className="prop-title">Trazo</div>
      <div className="bindable">
        {bound.kind === "free" ? (
          <ColorField
            mode={mode}
            colors={strokes.map((s) => s?.color ?? null)}
            what="trazo"
            noneLabel="Sin trazo"
            onChange={(update) => void edit.apply("Trazo", colorStroke(update))}
            onPreview={(update) => edit.preview(update && colorStroke(update))}
          />
        ) : (
          <BoundChip state={bound} what="Color del trazo" />
        )}
        <BindButton doc={doc} nodes={nodes} property="style.stroke.color" what="color del trazo" apply={edit.apply} />
      </div>
      <div className="stroke-row">
        <div className="prop-field">
          <span className="prop-sub">Grosor</span>
          <Field
            label="Grosor"
            number={size}
            value={width === "" || width === null ? width : size.format(width)}
            onCommit={(text) => {
              const n = size.parse(text);
              if (n === null) return false;
              void edit.apply("Trazo", strokePatch((s) => ({ ...s, width: Math.max(0, n) })));
              return true;
            }}
          />
        </div>
        <div className="prop-field">
          <span className="prop-sub">Extremo</span>
          {select("Extremo", CAPS, shared((s) => s.cap), "cap")}
        </div>
        <div className="prop-field">
          <span className="prop-sub">Unión</span>
          {select("Unión", JOINS, shared((s) => s.join), "join")}
        </div>
      </div>
    </div>
  );
}

function colorStroke(update: ColorUpdate): PatchFor {
  return (node, doc) => {
    const had = node.style.stroke?.color ?? null;
    const color = update(had);
    if (color === null) return strokePatch(() => null)(node, doc);
    return strokePatch((s) => ({ ...s, color }))(node, doc);
  };
}

function OpacityRow({ doc, nodes, edit }: { doc: VectorDocument; nodes: SceneNode[]; edit: Edits }) {
  const bound = bindState(nodes, "opacity");
  if (bound.kind === "free") return <OpacityControls doc={doc} nodes={nodes} edit={edit} />;
  return (
    <div className="prop-group">
      <div className="prop-title">Opacidad</div>
      <div className="bindable">
        <BoundChip state={bound} what="Opacidad" />
        <BindButton doc={doc} nodes={nodes} property="opacity" what="opacidad" apply={edit.apply} />
      </div>
    </div>
  );
}

function OpacityControls({ doc, nodes, edit }: { doc: VectorDocument; nodes: SceneNode[]; edit: Edits }) {
  const shared = common(nodes.map((n) => n.opacity));
  /** The slider's value while it is dragged (percent). */
  const [drag, setDrag] = useState<number | null>(null);
  const slider = useRef<HTMLInputElement>(null);
  const set = (percent: number): PatchFor => (node) =>
    Math.abs(node.opacity - percent / 100) < 1e-9 ? null : { opacity: percent / 100 };

  // Released (pointer up, or a key step): one exec. React's onChange fires on every move.
  const release = useRef<() => void>(() => {});
  release.current = () => {
    const percent = Number(slider.current!.value);
    // Keep showing the dragged value until the document has it.
    void edit.apply("Opacidad", set(percent)).then(() => setDrag(null));
  };
  useEffect(() => {
    const el = slider.current!;
    const fn = () => release.current();
    el.addEventListener("change", fn);
    return () => el.removeEventListener("change", fn);
  }, []);

  const percent = drag ?? Math.round((shared ?? nodes[0]!.opacity) * 100);
  return (
    <div className="prop-group">
      <div className="prop-title">Opacidad</div>
      <div className="opacity">
        <input
          ref={slider}
          type="range"
          min={0}
          max={100}
          aria-label="Deslizador de opacidad"
          value={percent}
          onChange={(e) => {
            const v = Number(e.target.value);
            setDrag(v);
            edit.preview(set(v));
          }}
        />
        <Field
          label="Opacidad"
          number={percentField}
          style={{ width: 62, flex: "none" }}
          value={drag !== null ? percentField.format(drag) : shared === undefined ? null : percentField.format(shared * 100)}
          onCommit={(text) => {
            const n = percentField.parse(text);
            if (n === null) return false;
            void edit.apply("Opacidad", set(n));
            return true;
          }}
        />
        <BindButton doc={doc} nodes={nodes} property="opacity" what="opacidad" apply={edit.apply} />
      </div>
    </div>
  );
}

const ANCHOR_LABELS: Record<PageAnchor, string> = {
  nw: "Arriba izquierda",
  n: "Arriba centro",
  ne: "Arriba derecha",
  w: "Centro izquierda",
  center: "Centro",
  e: "Centro derecha",
  sw: "Abajo izquierda",
  s: "Abajo centro",
  se: "Abajo derecha",
};

function DocumentProps({
  doc,
  store,
  view,
  flows,
  tool,
  viewAnchor,
  measure,
}: {
  doc: VectorDocument;
  store: DocStore;
  view: ViewState | null;
  flows: FileFlows | undefined;
  tool: string;
  viewAnchor: PageAnchor | undefined;
  measure: MeasureText;
}) {
  const [asking, setAsking] = useState<ColorMode | null>(null);
  const [localAnchor, setLocalAnchor] = useState<PageAnchor>("nw");
  const anchor = viewAnchor ?? localAnchor;
  const setAnchor = (next: PageAnchor) => {
    if (view) view.setPageAnchor(next);
    else setLocalAnchor(next);
  };
  const convert = (mode: ColorMode) => {
    setAsking(null);
    void convertColorMode(store, mode);
  };
  const commitSide = (axis: "width" | "height", text: string): boolean => {
    const n = size.parse(text);
    if (n === null || n <= 0) return false;
    void execGuardedEdit(
      store,
      (d) => {
        const width = axis === "width" ? n : d.page.width;
        const height = axis === "height" ? n : d.page.height;
        return resizePageAnchorCommands(d, width, height, anchor);
      },
      "Tamaño de página",
    );
    return true;
  };
  const applyPreset = (id: string) => {
    const preset = PAGE_PRESETS.find((p) => p.id === id);
    if (!preset) return;
    void execGuardedEdit(
      store,
      (d) => resizePageAnchorCommands(d, preset.width, preset.height, anchor),
      "Tamaño de página",
    );
  };
  const flipPage = () => {
    void execGuardedEdit(
      store,
      (d) => resizePageAnchorCommands(d, d.page.height, d.page.width, "center"),
      "Orientación de página",
    );
  };
  const fitContent = () => {
    void execGuardedEdit(
      store,
      (d) => fitPageToContentCommands(d, { measureText: measure }),
      "Ajustar página al contenido",
    );
  };
  const mini = previewDimensions(doc.page.width, doc.page.height, 26);

  // Outside the artboard tool, show a compact document summary card and delegate full editing to
  // the dedicated wide modal (`DocumentDialog`), keeping the right sidebar uncluttered.
  if (tool !== "artboard" && flows !== undefined) {
    return (
      <div className="props">
        <div className="prop-group" role="group" aria-label="Documento">
          <div className="prop-title">Documento</div>
          <div className="doc-card">
            <div className="doc-card-top">
              <div className="doc-card-mini" aria-hidden="true">
                <span className="doc-card-sheet" style={{ width: mini.w, height: mini.h }} />
              </div>
              <div className="doc-card-meta">
                <span className="doc-card-name" title={doc.name}>
                  {doc.name}
                </span>
                <span className="doc-card-dims">
                  <span>{`${mmShort(doc.page.width)} × ${mmShort(doc.page.height)} mm`}</span>
                  <span className="doc-mode-pill">{doc.colorMode.toUpperCase()}</span>
                </span>
              </div>
            </div>
            <div className="doc-card-actions">
              <button type="button" className="btn pri" onClick={() => flows.show({ kind: "document" })}>
                Editar documento…
              </button>
              {view !== null && (
                <button type="button" className="btn" title="Mesa de trabajo (Shift+O)" onClick={() => view.setTool("artboard")}>
                  Editar hoja
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  const modeButton = (mode: ColorMode, label: string) => (
    <button
      type="button"
      className={doc.colorMode === mode ? "btn pri" : "btn"}
      aria-pressed={doc.colorMode === mode}
      onClick={() => setAsking(doc.colorMode === mode ? null : mode)}
    >
      {label}
    </button>
  );
  return (
    <div className="props">
      <div className="prop-group" role="group" aria-label="Documento">
        <div className="prop-title">{tool === "artboard" ? "Mesa de trabajo" : "Documento"}</div>
        <div className="prop-row">
          <span>Nombre</span>
          <span className="prop-value">{doc.name}</span>
        </div>
        <div className="prop-row">
          <span>Página</span>
          <span className="prop-value">{`${mmShort(doc.page.width)} × ${mmShort(doc.page.height)} mm`}</span>
        </div>
        <div className="page-dims">
          <label className="page-dim">
            <span>Ancho</span>
            <Field
              label="Ancho de página"
              number={size}
              value={size.format(doc.page.width)}
              onCommit={(t) => commitSide("width", t)}
            />
          </label>
          <label className="page-dim">
            <span>Alto</span>
            <Field
              label="Alto de página"
              number={size}
              value={size.format(doc.page.height)}
              onCommit={(t) => commitSide("height", t)}
            />
          </label>
        </div>
        <div className="page-preset-row">
          <select
            className="vin"
            aria-label="Formato de página"
            value={matchingPresetId(doc.page)}
            onChange={(e) => applyPreset(e.target.value)}
          >
            <option value="custom" disabled>
              Personalizado
            </option>
            {PAGE_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn"
            aria-label="Invertir orientación"
            title="Invertir orientación"
            disabled={Math.abs(doc.page.width - doc.page.height) < 1e-9}
            onClick={flipPage}
          >
            ⇄
          </button>
        </div>
        <div className="prop-row">
          <span>Anclaje</span>
          <div className="anchor-grid" role="group" aria-label="Anclaje de página">
            {PAGE_ANCHORS.map((a) => (
              <button
                key={a}
                type="button"
                className={anchor === a ? "anchor-cell active" : "anchor-cell"}
                aria-label={ANCHOR_LABELS[a]}
                title={ANCHOR_LABELS[a]}
                aria-pressed={anchor === a}
                onClick={() => setAnchor(a)}
              />
            ))}
          </div>
        </div>
        <div className="page-actions">
          <button type="button" className="btn" onClick={fitContent}>
            Ajustar al contenido
          </button>
          {view !== null && (
            <button
              type="button"
              className={tool === "artboard" ? "btn pri" : "btn"}
              onClick={() => view.setTool(tool === "artboard" ? "select" : "artboard")}
            >
              {tool === "artboard" ? "Listo" : "Editar hoja"}
            </button>
          )}
        </div>
        {flows !== undefined && (
          <button type="button" className="btn" style={{ justifyContent: "center" }} onClick={() => flows.show({ kind: "document" })}>
            Más opciones del documento…
          </button>
        )}
        <div className="prop-row">
          <span>Modo de color</span>
          <div className="mode-buttons">
            {modeButton("rgb", "RGB")}
            {modeButton("cmyk", "CMYK")}
          </div>
        </div>
        {asking !== null && (
          <div role="alertdialog" aria-label="Cambiar el modo de color" className="confirm">
            <p>{colorModeWarning(asking)}</p>
            <div className="confirm-actions">
              <button type="button" className="btn" onClick={() => setAsking(null)}>
                Cancelar
              </button>
              <button type="button" className="btn pri" onClick={() => convert(asking)}>
                Convertir
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
