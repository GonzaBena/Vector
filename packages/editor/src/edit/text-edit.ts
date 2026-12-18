import {
  caretRect,
  createLayer,
  findNode,
  layoutText,
  nodeWorldMatrix,
  fromTransform,
  selectionRects,
  type Box,
  type Command,
  type FontLibrary,
  type Layer,
  type Matrix,
  type TextNode,
  type VectorDocument,
} from "@vector/core";
import type { DocStore } from "../doc/doc-store";
import type { ToolContext, ToolId } from "../tools/types";
import { displayOf, healEdit, rawToDisplay, snapOut, type Chip, type Display } from "./placeholders";
import { execEdit } from "./run-edit";

/** What a session edits: an existing text, or a new one that the commit adds under layer `parentId`. */
export type TextTarget = { id: string } | { create: TextNode; parentId: string };

/** Live geometry changes (resize / rotate) applied while a text edit session is open. */
export type TextGeometryPatch = {
  width?: number;
  height?: number;
  transform?: Partial<TextNode["transform"]>;
};

function mergeGeometry(node: TextNode, patch: TextGeometryPatch): TextNode {
  return {
    ...node,
    ...(patch.width !== undefined ? { width: patch.width } : {}),
    ...(patch.height !== undefined ? { height: patch.height } : {}),
    ...(patch.transform ? { transform: { ...node.transform, ...patch.transform } } : {}),
  };
}

/** How a session ended. */
export type EndOutcome = "committed" | "unchanged" | "deleted" | "cancelled" | "gone";

const LABEL = "Texto";
/** The name of the layer made for a document without a free one. */
const NEW_LAYER = "Capa 1";
/** The caret blinks on this period, ms (half on, half off). */
export const BLINK_MS = 530;

const usable = (l: Layer) => l.visible && !l.locked;

/**
 * The content of one text being edited on the canvas. Every change shows as a preview
 * (`updateNode {content}`, or `createNode` for a new text); `commit` sends one edit: only the
 * content for an existing text, the whole node for a new one (an empty new text is never created;
 * an existing one left empty is deleted). If the text leaves the document meanwhile, the session
 * ends without sending anything and says so.
 */
export class TextEditSession {
  content: string;
  selStart: number;
  selEnd: number;
  readonly id: string;
  readonly isNew: boolean;
  /** When the user last typed or moved the caret (the blink restarts there), ms. */
  activity = Date.now();
  private base: TextNode;
  private geoPreview: TextGeometryPatch | null = null;
  private readonly original: string;
  private readonly parentId: string;
  private madeLayer: Layer | null = null;
  private ended = false;
  private readonly unwatch: () => void;
  private readonly endListeners = new Set<(outcome: EndOutcome) => void>();
  private readonly changeListeners = new Set<() => void>();

  constructor(
    target: TextTarget,
    private readonly store: DocStore,
  ) {
    if ("create" in target) {
      this.isNew = true;
      this.base = target.create;
      this.parentId = target.parentId;
    } else {
      const found = store.getSnapshot().document && findNode(store.getSnapshot().document!, target.id);
      if (!found || found.node.type !== "text") throw new Error(`text node ${target.id} not found`);
      this.isNew = false;
      this.base = found.node;
      this.parentId = "";
    }
    this.id = this.base.id;
    this.original = this.base.content;
    this.content = this.base.content;
    // The caret starts at the end.
    this.selStart = this.selEnd = this.content.length;
    let seen = store.getSnapshot().document;
    this.unwatch = store.subscribe(() => {
      const doc = store.getSnapshot().document;
      if (doc !== seen) {
        seen = doc;
        this.onDocument(doc);
        return;
      }
      this.restorePreview();
    });
  }

  /** The text as it is being edited (the node's own style, any live geometry preview, and the content typed so far). */
  get node(): TextNode {
    const base = this.geoPreview ? mergeGeometry(this.base, this.geoPreview) : this.base;
    return { ...base, content: this.content };
  }

  /** True while the session is open and its content differs from what it started with. */
  get hasChanges(): boolean {
    return !this.ended && this.content !== this.original;
  }

  /** Replaces the content and the selection (what the text field says after an input). */
  input(content: string, selStart: number, selEnd: number): void {
    if (this.ended) return;
    const healed = healEdit(this.content, content, this.chips());
    if (healed) {
      content = healed.content;
      selStart = selEnd = healed.caret;
    }
    const [a, b] = this.snap(Math.min(selStart, content.length), Math.min(selEnd, content.length), content);
    this.content = content;
    this.selStart = a;
    this.selEnd = b;
    this.activity = Date.now();
    this.showPreview();
    this.changed();
  }

  setSelection(a: number, b: number): void {
    if (this.ended) return;
    const max = this.content.length;
    const [start, end] = this.snap(Math.max(0, Math.min(a, max)), Math.max(0, Math.min(b, max)), this.content);
    const snapped = start !== Math.max(0, Math.min(a, max)) || end !== Math.max(0, Math.min(b, max));
    if (start === this.selStart && end === this.selEnd) {
      // The field moved the caret into a variable: tell it where the caret really is.
      if (snapped) this.changed();
      return;
    }
    this.selStart = start;
    this.selEnd = end;
    this.activity = Date.now();
    this.changed();
  }

  /** The variables of the content that act as one block (their `{{name}}` is never cut). */
  chips(content = this.content): Chip[] {
    return displayOf(content, this.store.getSnapshot().document?.variables ?? []).chips;
  }

  /** A selection moved out of the variables it falls inside: a caret goes the way it moved, a range grows to cover them. */
  private snap(a: number, b: number, content: string): [number, number] {
    const chips = this.chips(content);
    if (chips.length === 0) return [a, b];
    if (a === b) {
      const at = snapOut(chips, a, a >= this.selEnd ? 1 : -1);
      return [at, at];
    }
    const lo = snapOut(chips, Math.min(a, b), -1);
    const hi = snapOut(chips, Math.max(a, b), 1);
    return a <= b ? [lo, hi] : [hi, lo];
  }

  /** The font of a new text (the one that was a guess until the server's list arrived). */
  setFont(font: TextNode["font"]): void {
    if (this.ended || !this.isNew) return;
    this.base = { ...this.base, font };
    this.showPreview();
    this.changed();
  }

  /** Shows a live geometry drag (resize/rotate) combined with the text typed so far. */
  setGeometryPreview(patch: TextGeometryPatch | null): void {
    if (this.ended) return;
    this.geoPreview = patch;
    this.showPreview();
    this.changed();
  }

  /** Commits a geometry drag into a new (not yet created) text so it is created with that geometry. */
  applyGeometry(patch: TextGeometryPatch): void {
    if (this.ended || !this.isNew) return;
    this.base = mergeGeometry(this.base, patch);
    this.geoPreview = null;
    this.showPreview();
    this.changed();
  }

  /** Ends the session sending its edit. */
  async commit(): Promise<void> {
    if (this.ended) return;
    this.ended = true;
    this.geoPreview = null;
    this.unwatch();
    this.finish(await this.send());
  }

  /** Ends the session dropping what was typed. */
  cancel(): void {
    if (this.ended) return;
    this.ended = true;
    this.geoPreview = null;
    this.unwatch();
    this.store.setPreview(null);
    this.finish("cancelled");
  }

  onEnd(fn: (outcome: EndOutcome) => void): () => void {
    this.endListeners.add(fn);
    return () => void this.endListeners.delete(fn);
  }

  /** Called when the content, the selection or the font changed. */
  onChange(fn: () => void): () => void {
    this.changeListeners.add(fn);
    return () => void this.changeListeners.delete(fn);
  }

  private changed(): void {
    for (const fn of [...this.changeListeners]) fn();
  }

  private finish(outcome: EndOutcome): void {
    for (const fn of [...this.endListeners]) fn(outcome);
    this.endListeners.clear();
    this.changeListeners.clear();
  }

  private onDocument(doc: VectorDocument | null): void {
    if (this.ended) return;
    if (this.isNew) {
      if (doc === null) this.cancel();
      return;
    }
    const found = doc === null ? null : findNode(doc, this.id);
    if (found && found.node.type === "text") {
      this.base = found.node;
      this.restorePreview();
      return;
    }
    this.ended = true;
    this.unwatch();
    this.store.setPreview(null);
    this.reportGone();
    this.finish("gone");
  }

  private restoring = false;

  /**
   * An edit landed under the preview and dropped it (the document changes first, the preview goes
   * after: two notifications): show what is typed again, whichever notification sees it gone.
   */
  private restorePreview(): void {
    if (this.ended || this.restoring) return;
    const hasContentPreview = this.content !== (this.isNew ? "" : this.original);
    const hasGeoPreview = this.geoPreview !== null && (!this.isNew || this.content !== "");
    if (this.store.getSnapshot().preview !== null || (!hasContentPreview && !hasGeoPreview)) return;
    this.restoring = true;
    try {
      this.showPreview();
    } finally {
      this.restoring = false;
    }
  }

  private reportGone(): void {
    this.store.report({ kind: "error", code: "NODE_GONE", message: "El objeto ya no existe" });
  }

  /** Where a new text goes: its layer if it is free, else the first free one, else a new one. */
  private commands(doc: VectorDocument): Command[] {
    const node = this.node;
    const layer = doc.layers.find((l) => l.id === this.parentId && usable(l)) ?? doc.layers.find(usable);
    if (layer) return [{ type: "createNode", parentId: layer.id, node }];
    this.madeLayer ??= createLayer(NEW_LAYER);
    return [
      { type: "createLayer", layer: this.madeLayer },
      { type: "createNode", parentId: this.madeLayer.id, node },
    ];
  }

  private showPreview(): void {
    const doc = this.store.getSnapshot().document;
    if (doc === null) return;
    if (this.isNew) {
      this.store.setPreview(this.content === "" ? null : this.commands(doc));
    } else {
      const patch: Record<string, unknown> = {};
      if (this.content !== this.original) patch.content = this.content;
      if (this.geoPreview) {
        if (this.geoPreview.width !== undefined) patch.width = this.geoPreview.width;
        if (this.geoPreview.height !== undefined) patch.height = this.geoPreview.height;
        if (this.geoPreview.transform !== undefined) patch.transform = this.geoPreview.transform;
      }
      this.store.setPreview(Object.keys(patch).length === 0 ? null : [{ type: "updateNode", id: this.id, patch }]);
    }
  }

  private async send(): Promise<EndOutcome> {
    const { store } = this;
    if (this.isNew) {
      if (this.content === "") {
        store.setPreview(null);
        return "cancelled";
      }
      const done = await execEdit(store, (doc) => this.commands(doc), LABEL);
      if (!done) store.setPreview(null);
      return done ? "committed" : "cancelled";
    }
    if (this.content === this.original) {
      store.setPreview(null);
      return "unchanged";
    }
    let gone = false;
    const content = this.content;
    const done = await execEdit(
      store,
      (doc) => {
        if (findNode(doc, this.id)?.node.type !== "text") {
          gone = true;
          return [];
        }
        return content === ""
          ? [{ type: "deleteNode", id: this.id }]
          : [{ type: "updateNode", id: this.id, patch: { content } }];
      },
      LABEL,
    );
    if (gone) {
      store.setPreview(null);
      this.reportGone();
      return "gone";
    }
    if (!done) store.setPreview(null);
    return done ? (content === "" ? "deleted" : "committed") : "cancelled";
  }
}

/** The caret and selection of the edited text, with the box that counts as "inside" it (local coordinates). */
export type TextGeometry = {
  node: TextNode;
  matrix: Matrix;
  caret: { x: number; top: number; height: number } | null;
  selection: Box[];
  /** Where each variable's value sits (they are edited as one block). */
  chips: Box[];
  /** The text as shown (variables replaced by their values) and where each variable is: the layout and hit tests use it. */
  display: Display;
  /** A click inside it moves the caret; outside it ends the editing. */
  box: Box;
  /** The resizable frame in local coordinates (null when an empty point text has zero size). */
  frame: Box | null;
  /** The font is not available: the box is the node's frame and the caret an estimate. */
  missingFont: boolean;
};

const MM_PER_PT = 25.4 / 72;
/** Reach around the text that still counts as inside it, mm. */
const INSIDE_PAD_MM = 1;

type Computed = { caret: TextGeometry["caret"]; selection: Box[]; chips: Box[]; box: Box; frame: Box | null; missingFont: boolean };

function compute(node: TextNode, display: Display, rawA: number, rawB: number, fonts: FontLibrary | null): Computed {
  const content = display.text;
  const a = rawToDisplay(display, rawA);
  const b = rawToDisplay(display, rawB);
  const declared: Box = { x: 0, y: 0, width: node.width, height: node.height };
  try {
    if (fonts === null) throw new Error("no fonts");
    const caret = caretRect(node, content, fonts, b);
    const selection = a === b ? [] : selectionRects(node, content, fonts, a, b);
    const chips = display.chips.flatMap((c) => (c.de > c.ds ? selectionRects(node, content, fonts, c.ds, c.de) : []));
    let box = declared;
    let frame: Box | null = declared;
    if (node.mode !== "box") {
      const { bounds } = layoutText(node, content, fonts);
      const x = Math.min(bounds.x, caret.x);
      const y = Math.min(bounds.y, caret.top);
      box = {
        x: x - INSIDE_PAD_MM,
        y: y - INSIDE_PAD_MM,
        width: Math.max(bounds.x + bounds.width, caret.x, x + 2) - x + 2 * INSIDE_PAD_MM,
        height: Math.max(bounds.y + bounds.height, caret.top + caret.height) - y + 2 * INSIDE_PAD_MM,
      };
      frame = bounds.width > 0 && bounds.height > 0 ? bounds : null;
    }
    return { caret, selection, chips, box, frame, missingFont: false };
  } catch {
    // Without the font the frame is the box and the caret an estimate at the end of the last line.
    const sizeMm = node.font.size * MM_PER_PT;
    const lines = content.slice(0, b).split("\n");
    const last = lines[lines.length - 1]!;
    return {
      caret: { x: Math.min(node.width, last.length * sizeMm * 0.5), top: (lines.length - 1) * node.lineHeight * sizeMm, height: sizeMm },
      selection: [],
      chips: [],
      box: declared,
      frame: declared.width > 0 && declared.height > 0 ? declared : null,
      missingFont: true,
    };
  }
}

/**
 * The text being edited on the canvas, shared by the Text tool, the canvas (overlay) and the
 * `TextEditor` field. At most one session; it ends with Esc, a click outside the text or leaving
 * the tool. When the session ends the text is selected and, if it began with a double click, the
 * tool it began from comes back.
 */
export class TextEditing {
  private current: TextEditSession | null = null;
  private fonts: FontLibrary | null = null;
  private readonly listeners = new Set<() => void>();
  private cache: { key: string; value: Computed } | null = null;
  /** Bumped when fonts arrive: the cached geometry no longer holds. */
  private rev = 0;

  get session(): TextEditSession | null {
    return this.current;
  }

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };

  /** Starts editing `session`. `returnTo`: the tool to go back to when it ends. */
  begin(session: TextEditSession, ctx: ToolContext, returnTo: ToolId | null): void {
    void this.finish(false);
    this.current = session;
    this.fonts = ctx.text?.fonts ?? null;
    this.cache = null;
    let leaving = false;
    this.leaving.set(session, () => (leaving = true));
    session.onChange(() => this.notify());
    session.onEnd((outcome) => {
      this.leaving.delete(session);
      if (this.current === session) {
        this.current = null;
        this.notify();
      }
      if (outcome === "committed" || outcome === "unchanged") ctx.selection.set([session.id]);
      if (!leaving && returnTo !== null) ctx.setTool?.(returnTo);
    });
    this.notify();
  }

  private readonly leaving = new Map<TextEditSession, () => void>();

  /** The commits of ended sessions that have not finished: an action must wait for them too. */
  private readonly inFlight = new Set<Promise<void>>();

  /** Ends the current session sending its edit. `leaving`: the tool is being switched, so none to go back to. */
  finish(leaving = false): Promise<void> {
    const s = this.current;
    if (s === null) return Promise.resolve();
    if (leaving) this.leaving.get(s)?.();
    this.current = null;
    this.notify();
    const done: Promise<void> = s.commit().finally(() => void this.inFlight.delete(done));
    this.inFlight.add(done);
    return done;
  }

  /** Commits the session, if any, and waits for every commit still in flight (what an action waits for before it runs). */
  commitPending = (): Promise<void> | null => {
    if (this.current !== null) void this.finish();
    return this.inFlight.size === 0 ? null : Promise.all([...this.inFlight]).then(() => undefined);
  };

  /** True when a live text edit has uncommitted changes or a commit is still in flight. */
  hasPendingEdit(): boolean {
    return (this.current !== null && this.current.hasChanges) || this.inFlight.size > 0;
  }

  private readonly focusListeners = new Set<() => void>();
  private escapeHandler: (() => boolean) | null = null;

  /** Registers a handler tried on Escape before finishing the session (returns true if it consumed Esc). */
  setEscapeHandler(fn: (() => boolean) | null): void {
    this.escapeHandler = fn;
  }

  /** Handles Escape from the hidden text field: cancels an active handle drag first, else finishes editing. */
  handleEscape(): void {
    if (this.escapeHandler?.()) return;
    void this.finish();
  }

  /** Asks the field to take the focus back (a click on the canvas may have moved it). */
  requestFocus(): void {
    for (const fn of [...this.focusListeners]) fn();
  }

  onFocusRequest(fn: () => void): () => void {
    this.focusListeners.add(fn);
    return () => void this.focusListeners.delete(fn);
  }

  /** The fonts changed (one arrived): geometry is computed again. */
  fontsChanged(): void {
    this.rev++;
    this.cache = null;
    this.notify();
  }

  /** The edited text's caret, selection and box, computed once per change of content, selection or style (not per frame). */
  geometry(doc: VectorDocument | null): TextGeometry | null {
    const s = this.current;
    if (s === null) return null;
    const node = s.node;
    const found = doc === null ? null : findNode(doc, s.id);
    const matrix = doc !== null && found ? nodeWorldMatrix(doc, s.id) : fromTransform(node.transform);
    const display = displayOf(s.content, doc?.variables ?? []);
    const key = JSON.stringify([
      s.content,
      display.text,
      s.selStart,
      s.selEnd,
      node.mode,
      node.width,
      node.height,
      node.font,
      node.lineHeight,
      node.align,
      node.verticalAlign,
      node.letterSpacing,
      node.wordSpacing,
      node.paragraphSpacing,
      node.ligatures,
      node.kerning,
      node.textTransform,
      node.underline,
      node.strikethrough,
      node.overflow,
      this.rev,
    ]);
    if (this.cache === null || this.cache.key !== key) {
      this.cache = { key, value: compute(node, display, s.selStart, s.selEnd, this.fonts) };
    }
    return { node, matrix, display, ...this.cache.value };
  }

  private notify(): void {
    for (const fn of [...this.listeners]) fn();
  }
}

const activeTextEditors = new Set<TextEditing>();

/** Registers a mounted canvas's `TextEditing` instance for unload protection; returns unregister. */
export function registerTextEditing(editing: TextEditing): () => void {
  activeTextEditors.add(editing);
  return () => void activeTextEditors.delete(editing);
}

/** True when any mounted canvas has an uncommitted text edit with unsaved typing. */
export function hasPendingTextEdit(): boolean {
  for (const ed of activeTextEditors) if (ed.hasPendingEdit()) return true;
  return false;
}
