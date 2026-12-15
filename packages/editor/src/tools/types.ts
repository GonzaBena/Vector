import type { Box, Guide, Point, Subpath, TextNode } from "@vector/core";
import type { DocStore } from "../doc/doc-store";
import type { Selection } from "../edit/selection";
import type { Snapper } from "../edit/snapper";
import type { Viewport } from "../view/viewport";

/** The toolbar's tools (A, P and T are 3b). */
export type ToolId = "select" | "nodes" | "rect" | "ellipse" | "line" | "pen" | "text" | "hand" | "zoom";
/** The tools that act on the canvas in 3a. */
export type CanvasToolId = "select" | "nodes" | "rect" | "ellipse" | "line" | "pen" | "hand" | "zoom";

/**
 * What a tool draws over the document: a selection box (page mm) and the measures label shown
 * under the selection while dragging, and the snap guides (page mm). The canvas adds the selection's frame and handles itself.
 */
export type Overlay = {
  marquee?: Box;
  label?: string;
  guides?: Guide[];
  /** The outline of the objects being edited node by node (page mm; 1 px accent line). */
  outline?: Subpath[];
  /** Their nodes (6 px squares: filled when selected) and, for the selected ones, the handles' points. */
  nodes?: { p: Point; selected: boolean; handles: Point[] }[];
  /** A notice drawn over the canvas (not tied to the selection). */
  hint?: string;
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
  /** Switches the active tool (absent where there is no toolbar to switch). */
  setTool?(id: ToolId): void;
};

/** Where the pointer is over the canvas (CSS px; null: not over it) and whether Alt is held. */
export type Hover = { screen: Point | null; alt: boolean };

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
}
