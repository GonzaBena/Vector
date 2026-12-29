import {
  convertColor,
  emptySnapVisuals,
  rgb,
  type Color,
  type Point,
  type SnapPointResult,
  type SnapVisuals,
  type VectorDocument,
} from "@vector/core";
import {
  createDimensionGroup,
  isOverDimensionNumber,
  readDimensionInfo,
  resolveDimensionFont,
  signedPerpOffset,
  updateDimensionOffsetCommands,
  type DimensionInfo,
} from "../edit/dimension";
import { execEdit } from "../edit/run-edit";
import { hasSnapVisuals, type Snapper } from "../edit/snapper";
import { mmShort } from "../view/format";
import type { ActivePaint, Measurement } from "../view/view-state";
import { createCommands, lineDelta, pickTarget, targetOk } from "./shape";
import type { Hover, Overlay, Tool, ToolContext, ToolPointer } from "./types";

const HANDLE_HIT_PX = 10;
const MIN_DIM_MM = 0.5;

export function computeMeasurement(from: Point, to: Point): Measurement {
  const dxMm = to.x - from.x;
  const dyMm = to.y - from.y;
  const distMm = Math.hypot(dxMm, dyMm);
  // Screen/page y points down; report Illustrator-style counter-clockwise math angle (-180..180°).
  const angleDeg = distMm < 1e-9 ? 0 : (-Math.atan2(dyMm, dxMm) * 180) / Math.PI;
  return { from, to, distMm, dxMm, dyMm, angleDeg };
}

function buildSnapOverlay(
  raw: Point,
  snapped: SnapPointResult,
  extra?: Partial<Overlay>,
): Overlay | null {
  const moved = Math.hypot(snapped.p.x - raw.x, snapped.p.y - raw.y) > 1e-6;
  const hasGuides = snapped.guides.length > 0;
  let visuals: SnapVisuals | undefined = hasSnapVisuals(snapped.visuals) ? snapped.visuals : undefined;

  if ((moved || hasGuides) && (!visuals || visuals.markers.length === 0)) {
    const base = visuals ?? emptySnapVisuals();
    visuals = {
      ...base,
      markers: [
        ...base.markers,
        {
          x: snapped.p.x,
          y: snapped.p.y,
          kind: hasGuides ? "edge" : "intersection",
        },
      ],
    };
  }

  const hasExtra = extra !== undefined && Object.keys(extra).length > 0;
  if (!hasExtra && !hasGuides && !visuals) return null;
  return {
    ...extra,
    ...(hasGuides ? { guides: snapped.guides } : {}),
    ...(visuals ? { snapVisuals: visuals } : {}),
  };
}

function selectedDimension(ctx: ToolContext): DimensionInfo | null {
  const doc = ctx.store.displayDocument;
  if (!doc || ctx.selection.ids.length !== 1) return null;
  return readDimensionInfo(doc, ctx.selection.ids[0]!);
}

function nearHandle(screen: Point | null, dim: DimensionInfo | null, ctx: ToolContext): boolean {
  if (!screen || !dim) return false;
  const hp = ctx.viewport.toScreen(dim.handleWorld);
  if (Math.hypot(screen.x - hp.x, screen.y - hp.y) <= HANDLE_HIT_PX) return true;
  const doc = ctx.store.displayDocument;
  if (!doc) return false;
  return isOverDimensionNumber(doc, dim, ctx.viewport.toPage(screen), ctx.measureText, 6 / ctx.viewport.pxPerMm());
}

function dimensionColorFor(doc: VectorDocument, paint: ActivePaint | null | undefined): Color {
  if (paint?.stroke) return convertColor(paint.stroke.color, doc.colorMode);
  return convertColor(rgb(24, 34, 48), doc.colorMode);
}

function constrainedPoint(from: Point, raw: Point, shift: boolean): Point {
  if (!shift) return raw;
  const d = lineDelta({ x: raw.x - from.x, y: raw.y - from.y }, true);
  return { x: from.x + d.x, y: from.y + d.y };
}

function quantizeOffset(raw: number, shift: boolean): number {
  return shift ? Math.round(raw / 5) * 5 : Math.round(raw * 10) / 10;
}

/**
 * Herramienta de Medidas y Cotas (K):
 * - Modo "Medir": mide distancia, ΔX, ΔY y ángulo entre dos puntos con magnetismo en vivo (en hover
 *   antes del primer clic y durante el arrastre; Shift restringe a 45°).
 * - Modo "Cota": crea una cota técnica vectorial entre 2 puntos y permite arrastrar/mover la
 *   separación perpendicular del texto y la línea de cota (tanto al crearla como después arrastrando
 *   su tirador o editando el campo Separación en la barra contextual).
 */
export function measureTool(kind: "measure" | "dimension" = "measure"): Tool {
  // Active gesture state:
  // - "measure": dragging a quick measurement from A to B
  // - "dimDrag": dragging B from A in dimension mode (if click without drag, moves to "dimPickB")
  // - "dimPickB": A is set by click, hovering to pick B on next click
  // - "dimOffset": A and B are set, hovering to adjust perpendicular offset before clicking to commit
  // - "handleDrag": dragging an existing selected dimension's offset handle
  type Phase = "idle" | "measure" | "dimDrag" | "dimPickB" | "dimOffset" | "handleDrag";
  let phase: Phase = "idle";
  let from: Point | null = null;
  let to: Point | null = null;
  let offsetMm = -10;
  let current: Measurement | null = null;
  let snapper: Snapper | null = null;
  let dragDim: DimensionInfo | null = null;
  let dragDeltaMm = 0;
  let hoverOverHandle = false;

  const resetGesture = (ctx: ToolContext, clearMeasurement = false) => {
    const wasHandle = phase === "handleDrag";
    phase = "idle";
    from = null;
    to = null;
    snapper = null;
    dragDim = null;
    if (wasHandle) ctx.store.setPreview(null);
    if (clearMeasurement) {
      current = null;
      ctx.setMeasurement?.(null);
    }
    ctx.setOverlay(null);
  };

  const commitDimension = (ctx: ToolContext) => {
    if (!from || !to) {
      resetGesture(ctx);
      return;
    }
    const a = from;
    const b = to;
    const off = offsetMm;
    const doc = ctx.store.getSnapshot().document;
    if (!doc) {
      resetGesture(ctx);
      return;
    }
    const target = pickTarget(doc, ctx.selection, ctx.drawMode?.() ?? "normal");
    const paint = ctx.activePaint?.();
    const listFontsFn = ctx.text?.listFonts;
    const ensureFontFn = ctx.text?.ensureFont;
    resetGesture(ctx, true);

    void resolveDimensionFont(doc, listFontsFn).then((font) => {
      if (ensureFontFn) void ensureFontFn(font.family, font.weight, font.style);
      const group = createDimensionGroup(a, b, off, doc, {
        color: dimensionColorFor(doc, paint),
        fontFamily: font.family,
        fontWeight: font.weight,
        fontStyle: font.style,
      });
      const groupId = group.id;
      void execEdit(
        ctx.store,
        (now) => (targetOk(now, target) ? createCommands(target, group, now) : []),
        "Crear cota",
      ).then((done) => {
        if (done) ctx.selection.set([groupId]);
      });
    });
  };

  return {
    id: kind,
    cursor: "crosshair",
    frameless: true,

    cursorAt(h: Hover, ctx: ToolContext) {
      if (phase === "handleDrag") return "grabbing";
      if (phase === "idle" && nearHandle(h.screen, selectedDimension(ctx), ctx)) return "grab";
      return "crosshair";
    },

    overlay(ctx) {
      const m = ctx.measurement ? ctx.measurement() : current;
      const dim = phase === "idle" ? selectedDimension(ctx) : null;
      const dimPreview =
        phase === "dimOffset" && from && to
          ? { from, to, offsetMm, label: `${mmShort(Math.hypot(to.x - from.x, to.y - from.y))} mm` }
          : undefined;
      if (!m && !dim && !dimPreview) return null;
      return {
        ...(m && phase !== "dimOffset" ? { measure: m } : {}),
        ...(dimPreview ? { dimensionPreview: dimPreview } : {}),
        ...(dim ? { dimensionHandle: { p: dim.handleWorld, active: hoverOverHandle } } : {}),
      };
    },

    onHover(e: ToolPointer, ctx: ToolContext) {
      if (ctx.store.getSnapshot().document === null) return;

      if (phase === "dimPickB" && from) {
        const snapped = (snapper ??= ctx.snapper([])).point(e.page, e);
        const pt = constrainedPoint(from, snapped.p, e.shift);
        to = pt;
        current = computeMeasurement(from, pt);
        ctx.setMeasurement?.(current);
        ctx.setOverlay(buildSnapOverlay(e.page, { ...snapped, p: pt }, { measure: current }));
        return;
      }

      if (phase === "dimOffset" && from && to) {
        offsetMm = quantizeOffset(signedPerpOffset(from, to, e.page), e.shift);
        ctx.setOverlay({
          dimensionPreview: {
            from,
            to,
            offsetMm,
            label: `${mmShort(Math.hypot(to.x - from.x, to.y - from.y))} mm`,
          },
        });
        return;
      }

      if (phase !== "idle") return;

      const dim = selectedDimension(ctx);
      hoverOverHandle = nearHandle(e.screen, dim, ctx);
      if (hoverOverHandle && dim) {
        ctx.setOverlay({ dimensionHandle: { p: dim.handleWorld, active: true } });
        return;
      }

      const snapped = ctx.snapper([]).point(e.page, e);
      ctx.setOverlay(buildSnapOverlay(e.page, snapped));
    },

    onPointerDown(e: ToolPointer, ctx: ToolContext) {
      if (e.button !== 0) return;
      const doc = ctx.store.getSnapshot().document;
      if (doc === null) return;

      // Step 3 of dimension creation: click confirms the chosen perpendicular offset.
      if (phase === "dimOffset" && from && to) {
        offsetMm = quantizeOffset(signedPerpOffset(from, to, e.page), e.shift);
        commitDimension(ctx);
        return;
      }

      // Step 2 (click-click workflow) of dimension creation: second click fixes point B.
      if (phase === "dimPickB" && from) {
        const snapped = (snapper ??= ctx.snapper([])).point(e.page, e);
        const pt = constrainedPoint(from, snapped.p, e.shift);
        if (Math.hypot(pt.x - from.x, pt.y - from.y) < MIN_DIM_MM) {
          resetGesture(ctx, true);
          return;
        }
        to = pt;
        snapper = null;
        phase = "dimOffset";
        offsetMm = -10;
        current = computeMeasurement(from, to);
        ctx.setMeasurement?.(current);
        ctx.setOverlay({
          dimensionPreview: {
            from,
            to,
            offsetMm,
            label: `${mmShort(current.distMm)} mm`,
          },
        });
        return;
      }

      // Grabbing the number/handle of a selected dimension edits its perpendicular separation directly.
      const dim = selectedDimension(ctx);
      if (dim && nearHandle(e.screen, dim, ctx)) {
        phase = "handleDrag";
        dragDim = dim;
        dragDeltaMm = signedPerpOffset(dim.fromWorld, dim.toWorld, e.page) - dim.offsetMm;
        offsetMm = dim.offsetMm;
        ctx.setOverlay({
          dimensionHandle: { p: dim.handleWorld, active: true },
          hint: `Separación: ${mmShort(Math.abs(offsetMm))} mm`,
        });
        return;
      }

      snapper = ctx.snapper([]);
      const snapped = snapper.point(e.page, e);
      from = snapped.p;
      to = snapped.p;
      phase = kind === "dimension" ? "dimDrag" : "measure";
      current = computeMeasurement(from, from);
      ctx.setMeasurement?.(current);
      ctx.setOverlay(buildSnapOverlay(e.page, snapped, { measure: current }));
    },

    onPointerMove(e: ToolPointer, ctx: ToolContext) {
      if (phase === "handleDrag" && dragDim) {
        const doc = ctx.store.getSnapshot().document;
        if (!doc) return;
        offsetMm = quantizeOffset(signedPerpOffset(dragDim.fromWorld, dragDim.toWorld, e.page) - dragDeltaMm, e.shift);
        const cmds = updateDimensionOffsetCommands(doc, dragDim.groupId, offsetMm);
        ctx.store.setPreview(cmds.length > 0 ? cmds : null);
        const live = readDimensionInfo(ctx.store.displayDocument ?? doc, dragDim.groupId);
        ctx.setOverlay({
          ...(live ? { dimensionHandle: { p: live.handleWorld, active: true } } : {}),
          hint: `Separación: ${mmShort(Math.abs(offsetMm))} mm`,
        });
        return;
      }

      if ((phase === "measure" || phase === "dimDrag") && from && snapper) {
        const snapped = snapper.point(e.page, e);
        const pt = constrainedPoint(from, snapped.p, e.shift);
        to = pt;
        current = computeMeasurement(from, pt);
        ctx.setMeasurement?.(current);
        ctx.setOverlay(buildSnapOverlay(e.page, { ...snapped, p: pt }, { measure: current }));
      }
    },

    onPointerUp(e: ToolPointer, ctx: ToolContext) {
      if (phase === "handleDrag" && dragDim) {
        const groupId = dragDim.groupId;
        const nextOff = offsetMm;
        phase = "idle";
        dragDim = null;
        ctx.setOverlay(null);
        void execEdit(
          ctx.store,
          (now) => updateDimensionOffsetCommands(now, groupId, nextOff),
          "Ajustar cota",
        );
        return;
      }

      if (phase === "dimDrag" && from && snapper) {
        const snapped = snapper.point(e.page, e);
        const pt = constrainedPoint(from, snapped.p, e.shift);
        const dist = Math.hypot(pt.x - from.x, pt.y - from.y);
        if (dist < MIN_DIM_MM) {
          // Click without drag: switch to click-click mode so user can click point B.
          phase = "dimPickB";
          return;
        }
        to = pt;
        snapper = null;
        phase = "dimOffset";
        offsetMm = -10;
        current = computeMeasurement(from, to);
        ctx.setMeasurement?.(current);
        ctx.setOverlay({
          dimensionPreview: {
            from,
            to,
            offsetMm,
            label: `${mmShort(dist)} mm`,
          },
        });
        return;
      }

      if (phase === "measure") {
        phase = "idle";
        from = null;
        to = null;
        snapper = null;
        ctx.setOverlay(null);
      }
    },

    onPointerCancel(ctx) {
      resetGesture(ctx, true);
    },

    onDeactivate(ctx) {
      hoverOverHandle = false;
      resetGesture(ctx, true);
    },

    onKey(e, ctx) {
      if (e.key === "Enter" && phase === "dimOffset") {
        commitDimension(ctx);
        return true;
      }
      if (e.key === "Escape" && (phase !== "idle" || current !== null || ctx.measurement?.() !== null)) {
        resetGesture(ctx, true);
        return true;
      }
      return false;
    },
  };
}
