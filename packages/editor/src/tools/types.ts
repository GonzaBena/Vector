import type { BlendMeta, Box, FontLibrary, Guide, Matrix, Point, Quad, SnapVisuals, Subpath, TextNode } from "@vector/core";
import type { DocStore } from "../doc/doc-store";
import type { FontFamily, UploadedFont } from "../net/api";
import type { Selection } from "../edit/selection";
import type { Snapper } from "../edit/snapper";
import type { ContextMenuEntry } from "../ui/ContextMenu";
import type { PreferencesData } from "../view/preferences";
import type { ActivePaint, DrawMode, FreeTransformMode, Measurement } from "../view/view-state";
import type { Frame } from "../view/handles";
import type { Viewport } from "../view/viewport";

/** The toolbar's tools. */
export type ToolId =
  | "select"
  | "nodes"
  | "lasso"
  | "rect"
  | "ellipse"
  | "line"
  | "pen"
  | "brush"
  | "eraser"
  | "shapeBuilder"
  | "freeTransform"
  | "blend"
  | "text"
  | "artboard"
  | "measure"
  | "dimension"
  | "hand"
  | "zoom";
/** The tools that act on the canvas. */
export type CanvasToolId = ToolId;

/**
 * What a tool draws over the document: a selection box (page mm) and the measures label shown
 * under the selection while dragging, and the snap guides (page mm). The canvas adds the selection's frame and handles itself.
 */
export type Overlay = {
  marquee?: Box;
  label?: string;
  guides?: Guide[];
  /** Rich smart-guide visuals: finite alignment/edge highlights, contact markers, equal spacing, and center indicators. */
  snapVisuals?: SnapVisuals;
  /** The outline of the objects being edited node by node (page mm; 1 px accent line). */
  outline?: Subpath[];
  /** Their nodes (6 px squares: filled when selected) and, for the selected ones, the handles' points. */
  nodes?: { p: Point; selected: boolean; handles: Point[] }[];
  /** Node targeted for closing an active pen path (page mm; circular highlight ring). */
  closeTarget?: Point;
  /** The corner-rounding widgets of the selected rects (page mm; 7 px hollow circles). */
  corners?: Point[];
  /** A notice drawn over the canvas (not tied to the selection). */
  hint?: string;
  /** The text being edited: its caret (null while blinking off, or with a selection), selection, and optional box clip, in its local coordinates. */
  text?: { matrix: Matrix; caret: { x: number; top: number; height: number } | null; selection: Box[]; chips?: Box[]; clip?: Box };
  /** Texts that do not fit their box (their local frame is marked). Drawn whatever the tool. */
  overflow?: { matrix: Matrix; box: Box }[];
  /** Selection frame drawn by a frameless tool itself (e.g., the text currently being edited). */
  selection?: Frame;
  /** Artboard/page frame shown while the Artboard tool is active (8 resize handles, no rotation). */
  artboard?: { box: Box; title: string; label?: string };
  /** Freehand lasso selection polygon (page mm). */
  lasso?: Point[];
  /** Live freehand brush or eraser stroke preview (page mm). */
  brushStroke?: { points: Point[]; widthMm: number; kind: "brush" | "eraser"; color?: string };
  /** Circular cursor indicator for the eraser or brush tool (page mm). */
  cursorCircle?: { center: Point; radiusMm: number; kind: "brush" | "eraser" };
  /** Live measurement line & readout (page mm). */
  measure?: Measurement;
  /** Live technical dimension (cota) placement preview while choosing perpendicular offset (page mm). */
  dimensionPreview?: { from: Point; to: Point; offsetMm: number; label: string };
  /** Interactive handle on a selected dimension (cota) for dragging its offset distance. */
  dimensionHandle?: { p: Point; active?: boolean };
  /** Shape Builder region highlights and live merge/erase drag path (page mm). */
  shapeBuilder?: {
    regions: Subpath[][];
    activeIndices: number[];
    hoverIndex: number;
    mode: "merge" | "erase";
    trail?: Point[];
  };
  /** Free Transform / Perspective / Shear 4-corner distortion quad (page mm). */
  distortQuad?: {
    quad: Quad;
    activeCorner?: number;
    activeEdge?: number;
    mode: FreeTransformMode;
  };
  /** Blend tool target highlights (page mm), including optional picked/hovered vertex targets. */
  blendHighlight?: {
    firstOutline?: Subpath[];
    secondOutline?: Subpath[];
    firstVertex?: Point;
    secondVertex?: Point;
    spine?: [Point, Point];
  };
};

export type ToolPointer = {
  /** Page position, mm. */
  page: Point;
  /** Canvas position, CSS px. */
  screen: Point;
  shift: boolean;
  alt: boolean;
  ctrl: boolean;
  button: number;
  /** Click count of the press (the DOM event's `detail`): 2 is the second click of a double click. */
  detail?: number;
};

/** What the text tool needs from the canvas: the fonts (as the scene draws them) and the server's. */
export type TextSupport = {
  fonts: FontLibrary;
  ensureFont(family: string, weight: number, style: "normal" | "italic"): Promise<boolean>;
  listFonts(opts?: { refresh?: boolean }): Promise<FontFamily[]>;
  uploadFont?(name: string, data: string): Promise<UploadedFont>;
};

/** What the properties panel needs of the fonts: the canvas's face loader, the server's list and user upload. */
export type FontSupport = Pick<TextSupport, "ensureFont" | "listFonts" | "uploadFont">;

/** The laid-out box of a text node in its local space. */
export type MeasureText = (n: TextNode) => Box;

/** The measurer without fonts: a text node's frame. */
export const measureFrame: MeasureText = (n) => ({ x: 0, y: 0, width: n.width, height: n.height });

export type ToolContext = {
  store: DocStore;
  viewport: Viewport;
  selection: Selection;
  setOverlay(o: Overlay | null): void;
  /** The laid-out box of a text node in its local space (its frame when the font is missing). */
  measureText: MeasureText;
  /** Snapping for a gesture: the targets are those of the document now, without `exclude`. */
  snapper(exclude: string[]): Snapper;
  /** Fonts for editing texts (absent: every font counts as missing). */
  text?: TextSupport;
  /** Switches the active tool (absent where there is no toolbar to switch). */
  setTool?(id: ToolId): void;
  /** User preferences (nudge steps, grid). */
  prefs?(): PreferencesData;
  /** Current Zoom tool click mode (`in` or `out`). */
  zoomMode?(): "in" | "out";
  /** Active drawing insertion mode (`normal` | `behind` | `inside`). */
  drawMode?(): DrawMode;
  /** User-chosen default fill/stroke for newly drawn shapes (null = document defaults). */
  activePaint?(): ActivePaint | null;
  /** Brush stroke width (mm) & smoothing (0..100). */
  brushSize?(): number;
  brushSmooth?(): number;
  /** Eraser diameter (mm). */
  eraserSize?(): number;
  /** Latest Measure tool reading & setter (null clears). */
  measurement?(): Measurement | null;
  setMeasurement?(m: Measurement | null): void;
  /** Free Transform sub-mode (`free` | `perspective` | `shear`). */
  freeTransformMode?(): FreeTransformMode;
  /** Blend tool default options (`mode`, `steps`, `distanceMm`, `orientation`, `reverse`, `easing`, `appearance`). */
  blendOptions?(): BlendMeta;
  /** The artboard the Artboard tool works on (absent or unknown id: the first one). */
  activeArtboard?(): string | null;
  setActiveArtboard?(id: string): void;
};

/** Where the pointer is over the canvas (CSS px; null: not over it) and modifier states. */
export type Hover = { screen: Point | null; alt: boolean; shift?: boolean };

/**
 * A canvas tool. The canvas sends the pointer events of a gesture (down, moves, up) to the tool
 * that was active when it started, and keydowns to the active tool first: `onKey` returns true
 * when it used the key (then no shortcut runs).
 */
export interface Tool {
  id: CanvasToolId;
  /** CSS cursor; read on every pointer event, so a tool may change it during a gesture. */
  readonly cursor: string;
  /**
   * The cursor for the pointer at `h`, when it depends on where the pointer is or on Alt (else
   * `cursor` is used). The canvas asks at most once per animation frame on pointer moves, and on
   * presses, releases and Alt; during its own gesture the tool keeps that gesture's cursor.
   */
  cursorAt?(h: Hover, ctx: ToolContext): string;
  onPointerDown(e: ToolPointer, ctx: ToolContext): void;
  onPointerMove(e: ToolPointer, ctx: ToolContext): void;
  onPointerUp(e: ToolPointer, ctx: ToolContext): void;
  /**
   * The gesture was taken away (pointercancel: a touch or pen cancel, the browser taking over).
   * Undo what the gesture showed and commit nothing. Without it, the canvas calls `onPointerUp`.
   */
  onPointerCancel?(ctx: ToolContext): void;
  onKey?(e: KeyboardEvent, ctx: ToolContext): boolean;
  /** The pointer moved over the canvas with no gesture going on (the tool is active). */
  onHover?(e: ToolPointer, ctx: ToolContext): void;
  /** Another tool took over: finish or drop what this one has pending. */
  onDeactivate?(ctx: ToolContext): void;
  /**
   * What the tool shows while it is active, whatever the gesture (the canvas asks on every frame
   * and merges it under the overlay set by `setOverlay`). A tool with `frameless` has no selection frame.
   */
  overlay?(ctx: ToolContext): Overlay | null;
  /** The canvas draws no selection frame while this tool is active. */
  readonly frameless?: boolean;
  /** Optional tool-specific items shown at the top of the canvas context menu (right-click). */
  contextItems?(p: ToolPointer, ctx: ToolContext): ContextMenuEntry[] | null;
}
