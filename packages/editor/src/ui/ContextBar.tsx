import { useSyncExternalStore } from "react";
import {
  applyToPoint,
  blendCommands,
  canBlend,
  canDistort,
  DEFAULT_BLEND_OPTIONS,
  expandBlendCommands,
  findNode,
  fitPageToContentCommands,
  isBlendGroup,
  isEditable,
  moveCommands,
  releaseBlendCommands,
  resizeCommands,
  rotateCommands,
  selectionBox,
  updateBlendCommands,
  type BlendMeta,
  type BlendSpacingMode,
  type Command,
  type GroupNode,
  type SceneNode,
  type VectorDocument,
} from "@vector/core";
import type { FileFlows } from "../actions/file";
import { useDocSnapshot, useDocStore } from "../doc/store-context";
import { activeArtboardOf, resizeArtboardCommands } from "../edit/artboard-size";
import { createDimensionGroup, isDimensionNodeId, readDimensionInfo, resolveDimensionFont, updateDimensionOffsetCommands } from "../edit/dimension";
import { execGuardedEdit } from "../edit/run-edit";
import type { Selection } from "../edit/selection";
import { listFonts } from "../net/api";
import { createCommands, pickTarget, targetOk } from "../tools/shape";
import type { MeasureText } from "../tools/types";
import { mmShort } from "../view/format";
import { frameSize } from "../view/handles";
import { useView, useViewSnapshot } from "../view/view-state";
import { Field } from "./Field";
import { angle, length, percent, size, type NumberKind } from "./fields";

const blendStepsKind: NumberKind = {
  allowed: /[0-9]/,
  parse: (t) => (/^\s*\d{1,3}\s*$/.test(t) && Number(t) >= 1 && Number(t) <= 200 ? Number(t) : null),
  format: (n) => String(Math.round(n)),
  min: 1,
  max: 200,
  step: 1,
};
import { matchingPresetId, PAGE_PRESETS } from "./page-presets";

type Props = { selection: Selection; measure: { current: MeasureText }; flows?: FileFlows };

const KIND: Record<SceneNode["type"], string> = {
  rect: "Rectángulo",
  ellipse: "Elipse",
  line: "Línea",
  path: "Trazado",
  text: "Texto",
  image: "Imagen",
  reference: "Referencia",
  group: "Grupo",
};

function what(node: SceneNode): string {
  const kind = node.type === "group" && node.clip ? "Recorte" : KIND[node.type];
  return node.name ? `${kind} «${node.name}»` : kind;
}

type Sel = NonNullable<ReturnType<typeof selectionBox>>;
type Geometry = { label: string; width: number; kind: NumberKind;
  get(sel: Sel): number; edit(doc: VectorDocument, ids: string[], sel: Sel, n: number, measure: MeasureText): Command[];
  exec: string };

const EPS = 1e-9;
const origin = (sel: Sel) => applyToPoint(sel.matrix, { x: sel.box.x, y: sel.box.y });
/** The page point of the box' local point (fx, fy) given as fractions of its size. */
const at = (sel: Sel, fx: number, fy: number) =>
  applyToPoint(sel.matrix, { x: sel.box.x + fx * sel.box.width, y: sel.box.y + fy * sel.box.height });

/**
 * A new width or height: the se corner moves along the box' own axis, the nw corner stays put. A
 * negative size becomes 0.
 */
function resize(axis: "x" | "y") {
  return (doc: VectorDocument, ids: string[], sel: Sel, n: number, measure: MeasureText): Command[] => {
    const size = Math.max(0, n);
    const m = sel.matrix;
    const scale = axis === "x" ? Math.hypot(m[0], m[1]) : Math.hypot(m[2], m[3]);
    const cur = axis === "x" ? sel.box.width : sel.box.height;
    if (scale === 0 || Math.abs(cur * scale - size) < EPS) return [];
    const local = { x: sel.box.x + sel.box.width, y: sel.box.y + sel.box.height };
    const to = { ...local, [axis]: sel.box[axis] + size / scale };
    return resizeCommands(doc, ids, "se", applyToPoint(m, local), applyToPoint(m, to), { measureText: measure });
  };
}

const GEOMETRY: Geometry[] = [
  { label: "X", width: 70, kind: length, exec: "Mover", get: (s) => origin(s).x,
    edit: (doc, ids, sel, n) => (Math.abs(n - origin(sel).x) < EPS ? [] : moveCommands(doc, ids, n - origin(sel).x, 0)) },
  { label: "Y", width: 70, kind: length, exec: "Mover", get: (s) => origin(s).y,
    edit: (doc, ids, sel, n) => (Math.abs(n - origin(sel).y) < EPS ? [] : moveCommands(doc, ids, 0, n - origin(sel).y)) },
  { label: "An", width: 70, kind: size, exec: "Escalar", get: (s) => frameSize(s).width, edit: resize("x") },
  { label: "Al", width: 70, kind: size, exec: "Escalar", get: (s) => frameSize(s).height, edit: resize("y") },
  { label: "Rot", width: 54, kind: angle, exec: "Rotar", get: (s) => s.rotation,
    edit: (doc, ids, sel, n) => (Math.abs(n - sel.rotation) < EPS ? [] : rotateCommands(doc, ids, at(sel, 0.5, 0.5), n - sel.rotation)) },
];

/**
 * The selection's kind and name and its geometry (X, Y, An, Al, Rot from `selectionBox`); with
 * several objects, how many and their common box. Each field commits one exec (Mover, Escalar,
 * Rotar) built from the document current at its turn.
 */
export function ContextBar({ selection, measure, flows }: Props) {
  const store = useDocStore();
  const view = useView();
  const {
    snap,
    snapGrid,
    tool,
    zoomMode,
    pageAnchor,
    activeArtboard,
    brushSize,
    brushSmooth,
    eraserSize,
    measurement,
    freeTransformMode,
    blendOptions,
  } = useViewSnapshot();
  const { document: doc } = useDocSnapshot();
  const ids = useSyncExternalStore(selection.onChange, () => selection.ids);
  const scope = useSyncExternalStore(selection.onChange, () => selection.scope);
  const editingArtboard = tool === "artboard" && doc !== null;
  const toolStrip =
    doc !== null &&
    (tool === "brush" ||
      tool === "eraser" ||
      tool === "measure" ||
      tool === "dimension" ||
      tool === "shapeBuilder" ||
      tool === "freeTransform" ||
      tool === "blend");
  const scopeNode = !editingArtboard && !toolStrip && doc !== null && scope !== null ? findNode(doc, scope)?.node : undefined;
  const transformIds = doc !== null ? ids.filter((id) => !isDimensionNodeId(doc, id)) : [];
  const sel = !editingArtboard && !toolStrip && doc !== null && transformIds.length > 0 ? selectionBox(doc, transformIds, measure.current) : null;
  const only = !editingArtboard && !toolStrip && doc !== null && ids.length === 1 ? findNode(doc, ids[0]!)?.node : undefined;
  const selectedDim = doc !== null && ids.length === 1 ? readDimensionInfo(doc, ids[0]!) : null;
  const selectedBlend =
    doc !== null && ids.length === 1
      ? (() => {
          const n = findNode(doc, ids[0]!)?.node;
          return isBlendGroup(n) ? n : null;
        })()
      : null;
  const onlyDimensions = !editingArtboard && !toolStrip && doc !== null && ids.length > 0 && transformIds.length === 0;
  const clipGroup: GroupNode | null = (() => {
    if (editingArtboard || doc === null) return null;
    if (only?.type === "group" && only.clip) return only;
    if (scopeNode?.type === "group" && scopeNode.clip) return scopeNode;
    if (ids.length > 0) {
      const parent = findNode(doc, ids[0]!)?.parent;
      if (
        parent &&
        "type" in parent &&
        parent.type === "group" &&
        parent.clip &&
        ids.every((id) => findNode(doc, id)?.parent.id === parent.id)
      ) {
        return parent;
      }
    }
    return null;
  })();
  const clipMaskNode = clipGroup && clipGroup.children.length >= 2 ? clipGroup.children[0]! : null;
  const clipContentIds =
    clipGroup && doc !== null
      ? clipGroup.children
          .slice(1)
          .map((c) => c.id)
          .filter((id) => isEditable(doc, id))
      : [];
  const editingClipMask = clipMaskNode !== null && ids.length === 1 && ids[0] === clipMaskNode.id;
  const editingClipContent =
    clipGroup !== null && ids.length > 0 && clipContentIds.length > 0 && ids.every((id) => clipContentIds.includes(id));

  const selectClipMask = () => {
    if (doc === null || clipGroup === null || clipMaskNode === null || !isEditable(doc, clipMaskNode.id)) return;
    if (selection.scope !== clipGroup.id) selection.enter(clipGroup.id);
    selection.set([clipMaskNode.id]);
  };

  const selectClipContent = () => {
    if (doc === null || clipGroup === null || clipContentIds.length === 0) return;
    if (selection.scope !== clipGroup.id) selection.enter(clipGroup.id);
    selection.set(clipContentIds);
  };

  const commit = (g: Geometry, text: string): boolean => {
    const n = g.kind.parse(text);
    if (n === null) return false;
    const chosen = [...transformIds];
    void execGuardedEdit(
      store,
      (d) => {
        const live = chosen.filter((id) => isEditable(d, id) && !isDimensionNodeId(d, id));
        const now = live.length > 0 ? selectionBox(d, live, measure.current) : null;
        return now ? g.edit(d, live, now, n, measure.current) : [];
      },
      g.exec,
    );
    return true;
  };

  const art = doc !== null ? activeArtboardOf(doc, activeArtboard) : null;
  const artId = art?.id ?? "";
  const isPage = doc === null || artId === doc.artboards[0]!.id;
  const several = doc !== null && doc.artboards.length > 1;
  const sizeLabel = isPage ? "Tamaño de página" : "Tamaño de mesa";

  const commitPageSide = (axis: "width" | "height", text: string): boolean => {
    const n = size.parse(text);
    if (n === null || n <= 0) return false;
    void execGuardedEdit(
      store,
      (d) => {
        const cur = activeArtboardOf(d, artId);
        const width = axis === "width" ? n : cur.width;
        const height = axis === "height" ? n : cur.height;
        return resizeArtboardCommands(d, cur.id, width, height, pageAnchor);
      },
      sizeLabel,
    );
    return true;
  };

  const applyPreset = (id: string) => {
    const preset = PAGE_PRESETS.find((p) => p.id === id);
    if (!preset) return;
    void execGuardedEdit(
      store,
      (d) => resizeArtboardCommands(d, artId, preset.width, preset.height, pageAnchor),
      sizeLabel,
    );
  };

  const flipPage = () => {
    void execGuardedEdit(
      store,
      (d) => {
        const cur = activeArtboardOf(d, artId);
        return resizeArtboardCommands(d, cur.id, cur.height, cur.width, "center");
      },
      isPage ? "Orientación de página" : "Orientación de mesa",
    );
  };

  const commitDimensionOffset = (groupId: string, text: string): boolean => {
    const n = length.parse(text);
    if (n === null) return false;
    void execGuardedEdit(
      store,
      (d) => updateDimensionOffsetCommands(d, groupId, n),
      "Ajustar cota",
    );
    return true;
  };

  const createDimensionFromMeasurement = () => {
    if (doc === null || measurement === null || measurement.distMm < 0.5) return;
    const snapDoc = doc;
    const snapMeasure = measurement;
    const target = pickTarget(snapDoc, selection, view.getSnapshot().drawMode);
    const paint = view.getSnapshot().activePaint;
    view.setMeasurement(null);
    void resolveDimensionFont(snapDoc, listFonts).then((font) => {
      const group = createDimensionGroup(snapMeasure.from, snapMeasure.to, -10, snapDoc, {
        ...(paint?.stroke ? { color: paint.stroke.color } : {}),
        fontFamily: font.family,
        fontWeight: font.weight,
        fontStyle: font.style,
      });
      const groupId = group.id;
      void execGuardedEdit(
        store,
        (d) => (targetOk(d, target) ? createCommands(target, group, d) : []),
        "Crear cota",
      ).then((done) => {
        if (done) selection.set([groupId]);
      });
    });
  };

  const activeBlendMeta: BlendMeta = selectedBlend
    ? { ...DEFAULT_BLEND_OPTIONS, ...selectedBlend.blend }
    : { ...DEFAULT_BLEND_OPTIONS, ...blendOptions };

  const applyBlendChange = (patch: Partial<BlendMeta>) => {
    const next: BlendMeta = { ...activeBlendMeta, ...patch };
    view.setBlendOptions(next);
    if (selectedBlend) {
      const gid = selectedBlend.id;
      void execGuardedEdit(store, (d) => updateBlendCommands(d, gid, next), "Editar fusión");
    }
  };

  const runBlendSelection = () => {
    if (doc === null || !canBlend(doc, ids)) return;
    const chosen = [...ids];
    const opts = { ...blendOptions };
    let createdId: string | null = null;
    void execGuardedEdit(
      store,
      (d) => {
        const res = blendCommands(d, chosen, opts);
        createdId = res.resultId;
        return res.commands;
      },
      "Crear fusión",
    ).then((done) => {
      if (done && createdId) selection.set([createdId]);
    });
  };

  const runExpandBlend = () => {
    if (!selectedBlend) return;
    const gid = selectedBlend.id;
    void execGuardedEdit(store, (d) => expandBlendCommands(d, gid), "Expandir fusión");
  };

  const runReleaseBlend = () => {
    if (!selectedBlend) return;
    const gid = selectedBlend.id;
    let released: string[] = [];
    void execGuardedEdit(
      store,
      (d) => {
        const res = releaseBlendCommands(d, gid);
        released = res.releasedIds;
        return res.commands;
      },
      "Soltar fusión",
    ).then((done) => {
      if (done) selection.set(released);
    });
  };

  const fitContent = () => {
    void execGuardedEdit(
      store,
      (d) => fitPageToContentCommands(d, { measureText: measure.current }),
      "Ajustar página al contenido",
    );
  };

  return (
    <div className="contextbar">
      {editingArtboard && (
        <>
          <span className="what">{several && art ? art.name : "Hoja"}</span>
          <label>
            An{" "}
            <Field
              label="Ancho de hoja"
              number={size}
              style={{ width: 74 }}
              value={size.format(art!.width)}
              onCommit={(t) => commitPageSide("width", t)}
            />
          </label>
          <label>
            Al{" "}
            <Field
              label="Alto de hoja"
              number={size}
              style={{ width: 74 }}
              value={size.format(art!.height)}
              onCommit={(t) => commitPageSide("height", t)}
            />
          </label>
          <select
            className="vin artboard-preset"
            aria-label="Formato de página"
            value={matchingPresetId(art!)}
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
            className="btn ctx-btn"
            aria-label="Invertir orientación"
            title="Invertir orientación"
            disabled={Math.abs(art!.width - art!.height) < EPS}
            onClick={flipPage}
          >
            ⇄
          </button>
          <button type="button" className="btn ctx-btn" disabled={!isPage} title={isPage ? undefined : "Solo para la primera mesa (la página)"} onClick={fitContent}>
            Ajustar al contenido
          </button>
          <button type="button" className="btn pri ctx-btn" onClick={() => view.setTool("select")}>
            Listo
          </button>
        </>
      )}
      {tool === "shapeBuilder" && doc !== null && (
        <>
          <span className="what">Creador de formas</span>
          <span className="ctx-hint">
            {ids.length > 0
              ? "Arrastrá sobre regiones para unir (+) · Alt + clic/arrastre para eliminar (−)"
              : "Seleccioná dos o más figuras superpuestas para unir o restar regiones"}
          </span>
        </>
      )}
      {tool === "freeTransform" && doc !== null && (
        <>
          <span className="what">Transformar</span>
          <div className="zoom-mode" role="group" aria-label="Modo de transformación libre">
            <button
              type="button"
              className={freeTransformMode === "free" ? "btn pri" : "btn"}
              aria-pressed={freeTransformMode === "free"}
              title="Mover cada esquina libremente (Shift fija eje)"
              onClick={() => view.setFreeTransformMode("free")}
            >
              Libre
            </button>
            <button
              type="button"
              className={freeTransformMode === "perspective" ? "btn pri" : "btn"}
              aria-pressed={freeTransformMode === "perspective"}
              title="Perspectiva simétrica desde las esquinas"
              onClick={() => view.setFreeTransformMode("perspective")}
            >
              Perspectiva
            </button>
            <button
              type="button"
              className={freeTransformMode === "shear" ? "btn pri" : "btn"}
              aria-pressed={freeTransformMode === "shear"}
              title="Sesgar bordes horizontal o verticalmente"
              onClick={() => view.setFreeTransformMode("shear")}
            >
              Sesgado
            </button>
          </div>
          <span className="ctx-hint">
            {canDistort(doc, transformIds)
              ? "Arrastrá las esquinas o los rombos laterales"
              : "Seleccioná una o más figuras para distorsionar"}
          </span>
        </>
      )}
      {tool === "blend" && doc !== null && (
        <>
          <span className="what">Fusión</span>
          <select
            className="vin"
            style={{ height: 24, width: 102 }}
            aria-label="Modo de fusión"
            value={activeBlendMeta.mode}
            onChange={(e) => applyBlendChange({ mode: e.target.value as BlendSpacingMode })}
          >
            <option value="smooth">Suavizado</option>
            <option value="steps">Pasos</option>
            <option value="distance">Distancia</option>
          </select>
          {activeBlendMeta.mode === "steps" && (
            <label>
              Pasos{" "}
              <Field
                label="Pasos de fusión"
                number={blendStepsKind}
                style={{ width: 52 }}
                value={blendStepsKind.format(activeBlendMeta.steps)}
                onCommit={(t) => {
                  const n = blendStepsKind.parse(t);
                  if (n === null) return false;
                  applyBlendChange({ steps: n });
                  return true;
                }}
              />
            </label>
          )}
          {activeBlendMeta.mode === "distance" && (
            <label>
              Paso{" "}
              <Field
                label="Distancia de fusión"
                number={size}
                style={{ width: 66 }}
                value={size.format(activeBlendMeta.distanceMm)}
                onCommit={(t) => {
                  const n = size.parse(t);
                  if (n === null || n < 0.5) return false;
                  applyBlendChange({ distanceMm: n });
                  return true;
                }}
              />
            </label>
          )}
          <div className="zoom-mode" role="group" aria-label="Orientación de fusión">
            <button
              type="button"
              className={(activeBlendMeta.orientation ?? "page") === "page" ? "btn pri" : "btn"}
              aria-label="Alinear con la página"
              aria-pressed={(activeBlendMeta.orientation ?? "page") === "page"}
              title="Alinear con la página"
              onClick={() => applyBlendChange({ orientation: "page" })}
            >
              Página
            </button>
            <button
              type="button"
              className={activeBlendMeta.orientation === "path" ? "btn pri" : "btn"}
              aria-label="Alinear con el trazado"
              aria-pressed={activeBlendMeta.orientation === "path"}
              title="Alinear con el trazado"
              onClick={() => applyBlendChange({ orientation: "path" })}
            >
              Trazado
            </button>
          </div>
          <button
            type="button"
            className={activeBlendMeta.reverse ? "btn pri ctx-btn" : "btn ctx-btn"}
            aria-pressed={Boolean(activeBlendMeta.reverse)}
            title="Invertir dirección delante/detrás"
            onClick={() => applyBlendChange({ reverse: !activeBlendMeta.reverse })}
          >
            ⇄
          </button>
          {selectedBlend ? (
            <>
              <button type="button" className="btn ctx-btn" onClick={runExpandBlend}>
                Expandir
              </button>
              <button type="button" className="btn ctx-btn" onClick={runReleaseBlend}>
                Soltar
              </button>
            </>
          ) : canBlend(doc, ids) ? (
            <button type="button" className="btn pri ctx-btn" onClick={runBlendSelection}>
              Fusionar selección
            </button>
          ) : (
            <span className="ctx-hint">Clic en 2 figuras o en 2 vértices (para rotar intermedios)</span>
          )}
        </>
      )}
      {tool === "brush" && doc !== null && (
        <>
          <span className="what">Pincel</span>
          <label title="Grosor del trazo (atajos [ y ])">
            Grosor{" "}
            <Field
              label="Grosor de pincel"
              number={size}
              style={{ width: 68 }}
              value={size.format(brushSize)}
              onCommit={(t) => {
                const n = size.parse(t);
                if (n === null || n <= 0) return false;
                view.setBrushSize(n);
                return true;
              }}
            />
          </label>
          <label title="Suavizado de curvas Bézier (0% fiel, 100% suave)">
            Suavizado{" "}
            <Field
              label="Suavizado de pincel"
              number={percent}
              style={{ width: 56 }}
              value={percent.format(brushSmooth)}
              onCommit={(t) => {
                const n = percent.parse(t);
                if (n === null) return false;
                view.setBrushSmooth(n);
                return true;
              }}
            />
          </label>
          <span className="ctx-hint">[ / ] tamaño</span>
        </>
      )}
      {tool === "eraser" && doc !== null && (
        <>
          <span className="what">Goma</span>
          <label title="Diámetro de la goma (atajos [ y ])">
            Tamaño{" "}
            <Field
              label="Tamaño de goma"
              number={size}
              style={{ width: 68 }}
              value={size.format(eraserSize)}
              onCommit={(t) => {
                const n = size.parse(t);
                if (n === null || n <= 0) return false;
                view.setEraserSize(n);
                return true;
              }}
            />
          </label>
          <span className="ctx-hint">
            {ids.length > 0 ? `Borrando en ${ids.length} seleccionado${ids.length === 1 ? "" : "s"}` : "Borrando en todo el lienzo"} · [ / ]
          </span>
        </>
      )}
      {tool === "measure" && doc !== null && (
        <>
          <span className="what">Medidas</span>
          {measurement ? (
            <>
              <span className="measure-stat">
                <strong>Dist</strong> {mmShort(measurement.distMm)} mm
              </span>
              <span className="measure-stat">
                <strong>ΔX</strong> {mmShort(measurement.dxMm)} mm
              </span>
              <span className="measure-stat">
                <strong>ΔY</strong> {mmShort(measurement.dyMm)} mm
              </span>
              <span className="measure-stat">
                <strong>∠</strong> {angle.format(measurement.angleDeg)}°
              </span>
              {measurement.distMm >= 0.5 && (
                <button
                  type="button"
                  className="btn pri ctx-btn"
                  title="Convertir esta medición en una cota vectorial editable"
                  onClick={createDimensionFromMeasurement}
                >
                  Crear cota
                </button>
              )}
              <button
                type="button"
                className="btn ctx-btn"
                onClick={() => view.setMeasurement(null)}
              >
                Limpiar
              </button>
            </>
          ) : selectedDim ? (
            <>
              <span className="what">{selectedDim.name}</span>
              <span className="measure-stat">{mmShort(selectedDim.lengthMm)} mm</span>
              <label key={`dim-sep:${selectedDim.groupId}`} title="Distancia perpendicular de la línea y el texto de la cota (negativo = lado opuesto)">
                Separación{" "}
                <Field
                  label="Separación de cota"
                  number={length}
                  style={{ width: 68 }}
                  value={length.format(selectedDim.offsetMm)}
                  onCommit={(t) => commitDimensionOffset(selectedDim.groupId, t)}
                />
              </label>
              <span className="ctx-hint">Arrastrá el rombo en el lienzo para alargar o acortar</span>
            </>
          ) : (
            <span className="ctx-hint">Arrastrá entre dos puntos para medir (Shift = 45°)</span>
          )}
        </>
      )}
      {tool === "dimension" && doc !== null && (
        <>
          <span className="what">Cota</span>
          {measurement ? (
            <>
              <span className="measure-stat">
                <strong>Dist</strong> {mmShort(measurement.distMm)} mm
              </span>
              <span className="measure-stat">
                <strong>∠</strong> {angle.format(measurement.angleDeg)}°
              </span>
              <span className="ctx-hint">Mové para ajustar la separación y hacé clic para fijar (Shift = 5 mm · Esc cancela)</span>
            </>
          ) : selectedDim ? (
            <>
              <span className="what">{selectedDim.name}</span>
              <span className="measure-stat">{mmShort(selectedDim.lengthMm)} mm</span>
              <label key={`dim-sep:${selectedDim.groupId}`} title="Distancia perpendicular de la línea y el texto de la cota (negativo = lado opuesto)">
                Separación{" "}
                <Field
                  label="Separación de cota"
                  number={length}
                  style={{ width: 68 }}
                  value={length.format(selectedDim.offsetMm)}
                  onCommit={(t) => commitDimensionOffset(selectedDim.groupId, t)}
                />
              </label>
              <span className="ctx-hint">Arrastrá el rombo en el lienzo para alargar o acortar</span>
            </>
          ) : (
            <span className="ctx-hint">Elegí 2 puntos y mové para ajustar la separación de la cota (Shift = 45° / 5 mm)</span>
          )}
        </>
      )}
      {!editingArtboard && !toolStrip && !onlyDimensions && doc !== null && sel === null && (
        <>
          <span className="doc-label">Documento</span>
          <span className="doc-size">{`${mmShort(doc.page.width)} × ${mmShort(doc.page.height)} mm`}</span>
          <button
            type="button"
            className="btn ctx-btn"
            onClick={() => (flows ? flows.show({ kind: "document" }) : view.setTool("artboard"))}
          >
            Editar documento
          </button>
          {flows && (
            <button type="button" className="btn ctx-btn" title="Mesa de trabajo (Shift+O)" onClick={() => view.setTool("artboard")}>
              Editar hoja
            </button>
          )}
        </>
      )}
      {scopeNode && <span className="scope">{scopeNode.name ? `Grupo «${scopeNode.name}» ›` : "Grupo ›"}</span>}
      {sel && <span className="what">{only ? what(only) : `${ids.length} objetos`}</span>}
      {onlyDimensions && selectedDim && (
        <>
          <span className="what">{selectedDim.name}</span>
          <span className="measure-stat">{mmShort(selectedDim.lengthMm)} mm</span>
          <label key={`sel-dim-sep:${selectedDim.groupId}`} title="Distancia perpendicular de la cota (negativo = lado opuesto)">
            Separación{" "}
            <Field
              label="Separación de cota"
              number={length}
              style={{ width: 68 }}
              value={length.format(selectedDim.offsetMm)}
              onCommit={(t) => commitDimensionOffset(selectedDim.groupId, t)}
            />
          </label>
          <span className="ctx-hint">Arrastrá el número para alargar o acortar</span>
        </>
      )}
      {onlyDimensions && !selectedDim && <span className="what">{`${ids.length} cotas`}</span>}
      {sel &&
        GEOMETRY.map((g) => (
          // Keyed by the selection too: a draft typed for one selection never commits to another.
          <label key={`${g.label}:${transformIds.join(" ")}`}>
            {g.label}{" "}
            <Field label={g.label} number={g.kind} style={{ width: g.width }} value={g.kind.format(g.get(sel))} onCommit={(t) => commit(g, t)} />
          </label>
        ))}
      {clipGroup !== null && clipMaskNode !== null && doc !== null && (
        <div className="zoom-mode" role="group" aria-label="Recorte">
          <button
            type="button"
            className={editingClipMask ? "btn pri" : "btn"}
            aria-pressed={editingClipMask}
            disabled={!isEditable(doc, clipMaskNode.id)}
            title="Seleccionar la forma de la máscara para editarla"
            onClick={selectClipMask}
          >
            Máscara
          </button>
          <button
            type="button"
            className={editingClipContent ? "btn pri" : "btn"}
            aria-pressed={editingClipContent}
            disabled={clipContentIds.length === 0}
            title="Seleccionar el contenido recortado"
            onClick={selectClipContent}
          >
            Contenido
          </button>
        </div>
      )}
      {tool === "zoom" && (
        <div className="zoom-mode" role="group" aria-label="Modo de zoom">
          <button
            type="button"
            className={zoomMode === "in" ? "btn pri" : "btn"}
            aria-pressed={zoomMode === "in"}
            onClick={() => view.setZoomMode("in")}
          >
            Acercar (+)
          </button>
          <button
            type="button"
            className={zoomMode === "out" ? "btn pri" : "btn"}
            aria-pressed={zoomMode === "out"}
            onClick={() => view.setZoomMode("out")}
          >
            Alejar (−)
          </button>
        </div>
      )}
      <span style={{ flex: 1 }} />
      <div className="snap-group" role="group" aria-label="Ajuste magnético">
        <button
          type="button"
          className={snap ? "snap-toggle" : "snap-toggle off"}
          aria-label="Ajustar a objetos y página"
          aria-pressed={snap}
          title={
            snap
              ? "Ajuste a objetos y página activo (Ctrl+Shift+') — Mantené Ctrl/Cmd al arrastrar para desactivarlo temporalmente"
              : "Activar ajuste magnético a objetos y página (Ctrl+Shift+')"
          }
          onClick={() => view.toggleSnap()}
        >
          <svg className="snap-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path
              d="M4 2.5v5.5a4 4 0 0 0 8 0V2.5M4 5.5h2.5M9.5 5.5H12"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path d="M4 2.5h2.5v3H4zM9.5 2.5H12v3H9.5z" fill="currentColor" opacity="0.25" />
          </svg>
        </button>
        <button
          type="button"
          className={snapGrid ? "snap-toggle" : "snap-toggle off"}
          aria-label="Ajustar a cuadrícula"
          aria-pressed={snapGrid}
          title={
            snapGrid
              ? "Ajuste a cuadrícula activo — Mantené Ctrl/Cmd al arrastrar para desactivarlo temporalmente"
              : "Activar ajuste magnético a la cuadrícula"
          }
          onClick={() => view.toggleSnapGrid()}
        >
          <svg className="snap-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path
              d="M2.5 5.5h11M2.5 10.5h11M5.5 2.5v11M10.5 2.5v11"
              stroke="currentColor"
              strokeWidth="1.35"
              strokeLinecap="round"
              opacity="0.7"
            />
            <circle cx="5.5" cy="5.5" r="1.4" fill="currentColor" />
            <circle cx="10.5" cy="10.5" r="1.4" fill="currentColor" />
          </svg>
        </button>
      </div>
    </div>
  );
}
