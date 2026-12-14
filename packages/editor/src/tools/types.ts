import type { Box, Point, TextNode } from "@vector/core";
import type { DocStore } from "../doc/doc-store";
import type { Selection } from "../edit/selection";
import type { Viewport } from "../view/viewport";

/** The toolbar's tools (A, P and T are 3b). */
export type ToolId = "select" | "nodes" | "rect" | "ellipse" | "line" | "pen" | "text" | "hand" | "zoom";
/** The tools that act on the canvas in 3a. */
export type CanvasToolId = "select" | "rect" | "ellipse" | "line" | "hand" | "zoom";

/** What the canvas draws over the document, in page mm. Task 8 adds handles and labels. */
export type Overlay = { marquee?: Box };

export type ToolPointer = {
  /** Page position, mm. */
  page: Point;
  /** Canvas position, CSS px. */
  screen: Point;
  shift: boolean;
  alt: boolean;
  ctrl: boolean;
  button: number;
};

export type ToolContext = {
  store: DocStore;
  viewport: Viewport;
  selection: Selection;
  setOverlay(o: Overlay | null): void;
  /** The laid-out box of a text node in its local space (its frame when the font is missing). */
  measureText(n: TextNode): Box;
};

/**
 * A canvas tool. The canvas sends the pointer events of a gesture (down, moves, up) to the tool
 * that was active when it started, and keydowns to the active tool first: `onKey` returns true
 * when it used the key (then no shortcut runs).
 */
export interface Tool {
  id: CanvasToolId;
  /** CSS cursor; read on every pointer event, so a tool may change it during a gesture. */
  readonly cursor: string;
  onPointerDown(e: ToolPointer, ctx: ToolContext): void;
  onPointerMove(e: ToolPointer, ctx: ToolContext): void;
  onPointerUp(e: ToolPointer, ctx: ToolContext): void;
  onKey?(e: KeyboardEvent, ctx: ToolContext): boolean;
}
