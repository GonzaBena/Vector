import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { createDocument, createLayer, createText, FontLibrary, type Command, type Point, type TextNode } from "@vector/core";
import type { DocStore } from "../src/doc/doc-store";
import { Selection } from "../src/edit/selection";
import { Snapper } from "../src/edit/snapper";
import { TextEditing } from "../src/edit/text-edit";
import { resetLastFont, startTextEdit, textTool } from "../src/tools/text";
import type { Overlay, ToolContext, ToolPointer } from "../src/tools/types";
import { ViewState } from "../src/view/view-state";
import { FakeDocStore } from "./fake-doc-store";

const FONT = new Uint8Array(readFileSync(resolve(import.meta.dirname, "../../core/test/fixtures/fonts/NotoSans-Regular.ttf")));
const tick = () => new Promise((r) => setTimeout(r, 0));

function setup(text?: TextNode, opts: { fonts?: boolean; ensure?: boolean; families?: { family: string; faces: { weight: number; style: "normal" | "italic" }[] }[] } = {}) {
  const doc = createDocument();
  const layer = createLayer("Capa 1");
  if (text) layer.children = [text];
  doc.layers = [layer];
  const fake = new FakeDocStore(doc);
  const store = fake as unknown as DocStore;
  const view = new ViewState();
  const viewport = view.viewport;
  viewport.setSize(1000, 800);
  const selection = new Selection();
  const overlays: (Overlay | null)[] = [];
  const switched: string[] = [];
  const fonts = new FontLibrary();
  if (opts.fonts !== false) fonts.add("noto", FONT);
  const measureText = (n: { width: number; height: number }) => ({ x: 0, y: 0, width: n.width, height: n.height });
  const ctx: ToolContext = {
    store,
    viewport,
    selection,
    setOverlay: (o) => overlays.push(o),
    measureText,
    snapper: (exclude) => new Snapper(store.getSnapshot().document!, exclude, viewport, view.getSnapshot(), measureText),
    setTool: (id) => void switched.push(id),
    text: {
      fonts,
      ensureFont: async () => opts.ensure ?? opts.fonts !== false,
      listFonts: async () => opts.families ?? [{ family: "Noto Sans", faces: [{ weight: 400, style: "normal" }] }],
    },
  };
  const at = (page: Point, mods: Partial<ToolPointer> = {}): ToolPointer => ({
    page,
    screen: viewport.toScreen(page),
    shift: false,
    alt: false,
    ctrl: false,
    button: 0,
    ...mods,
  });
  const editing = new TextEditing();
  const tool = textTool(editing);
  return { fake, ctx, selection, at, overlays, switched, editing, tool };
}
type Setup = ReturnType<typeof setup>;

const drag = (s: Setup, a: Point, b: Point) => {
  s.tool.onPointerDown(s.at(a), s.ctx);
  s.tool.onPointerMove(s.at(b), s.ctx);
  s.tool.onPointerUp(s.at(b), s.ctx);
};
const created = (s: Setup): TextNode => {
  expect(s.fake.execs).toHaveLength(1);
  const c = s.fake.execs[0]!.commands.filter((x): x is Extract<Command, { type: "createNode" }> => x.type === "createNode");
  return c[0]!.node as TextNode;
};

beforeEach(() => resetLastFont());

describe("text tool", () => {
  it("a drag makes a box text of that size", async () => {
    const s = setup();
    drag(s, { x: 10, y: 10 }, { x: 60, y: 30 });
    s.editing.session!.input("Hola", 4, 4);
    await s.editing.finish();
    const n = created(s);
    expect(n).toMatchObject({ mode: "box", width: 50, height: 20, content: "Hola", transform: { x: 10, y: 10 } });
    expect(s.fake.execs[0]!.label).toBe("Texto");
  });

  it("a drag with a zero-length axis makes a point text", async () => {
    const s = setup();
    drag(s, { x: 10, y: 10 }, { x: 60, y: 10 });
    s.editing.session!.input("Hola", 4, 4);
    await s.editing.finish();
    expect(created(s).mode).toBe("point");
  });

  it("a click makes a point text with its top-left corner at the click", async () => {
    const s = setup();
    s.tool.onPointerDown(s.at({ x: 20, y: 25 }), s.ctx);
    s.tool.onPointerUp(s.at({ x: 20, y: 25 }), s.ctx);
    s.editing.session!.input("Hola", 4, 4);
    await s.editing.finish();
    expect(created(s)).toMatchObject({ mode: "point", transform: { x: 20, y: 25 } });
    expect(s.selection.ids).toEqual([created(s).id]);
  });

  it("starting a new text clears the selection, so the panels do not edit the previous object", () => {
    const other = createText({ content: "Otro", transform: { x: 200, y: 200, rotation: 0, scaleX: 1, scaleY: 1 } });
    const s = setup(other);
    s.selection.set([other.id]);
    s.tool.onPointerDown(s.at({ x: 20, y: 25 }), s.ctx);
    s.tool.onPointerUp(s.at({ x: 20, y: 25 }), s.ctx);
    expect(s.editing.session?.isNew).toBe(true);
    expect(s.selection.ids).toEqual([]);
  });

  it("uses the last font of the session for the next text, else Noto Sans 400 12", async () => {
    const s = setup();
    s.tool.onPointerDown(s.at({ x: 5, y: 5 }), s.ctx);
    s.tool.onPointerUp(s.at({ x: 5, y: 5 }), s.ctx);
    await tick();
    expect(s.editing.session!.node.font).toEqual({ family: "Noto Sans", weight: 400, style: "normal", size: 12 });
    s.editing.session!.setFont({ family: "Noto Sans", weight: 400, style: "normal", size: 30 });
    s.editing.session!.input("a", 1, 1);
    await s.editing.finish();
    const next = setup();
    next.tool.onPointerDown(next.at({ x: 50, y: 50 }), next.ctx);
    next.tool.onPointerUp(next.at({ x: 50, y: 50 }), next.ctx);
    expect(next.editing.session!.node.font.size).toBe(30);
  });

  it("falls back to the server's first family when it has no Noto Sans", async () => {
    const s = setup(undefined, { families: [{ family: "Arial", faces: [{ weight: 700, style: "normal" }] }] });
    s.tool.onPointerDown(s.at({ x: 5, y: 5 }), s.ctx);
    s.tool.onPointerUp(s.at({ x: 5, y: 5 }), s.ctx);
    await tick();
    expect(s.editing.session!.node.font).toMatchObject({ family: "Arial", weight: 700 });
  });

  it("a click on a text edits it; a click outside ends the editing and selects it", async () => {
    const t = createText({ content: "Hola", font: { family: "Noto Sans", weight: 400, style: "normal", size: 12 } });
    const s = setup(t);
    s.tool.onPointerDown(s.at({ x: 1, y: 2 }), s.ctx);
    s.tool.onPointerUp(s.at({ x: 1, y: 2 }), s.ctx);
    expect(s.editing.session?.id).toBe(t.id);
    s.editing.session!.input("Hola!", 5, 5);
    s.tool.onPointerDown(s.at({ x: 150, y: 150 }), s.ctx);
    s.tool.onPointerUp(s.at({ x: 150, y: 150 }), s.ctx);
    await tick();
    expect(s.editing.session).toBeNull();
    expect(s.fake.execs).toHaveLength(1);
    expect(s.fake.execs[0]!.commands).toEqual([{ type: "updateNode", id: t.id, patch: { content: "Hola!" } }]);
    expect(s.selection.ids).toEqual([t.id]);
  });

  it("a press inside the edited text moves the caret and a drag selects", () => {
    const t = createText({ content: "Hola mundo", font: { family: "Noto Sans", weight: 400, style: "normal", size: 12 } });
    const s = setup(t);
    s.tool.onPointerDown(s.at({ x: 1, y: 2 }), s.ctx);
    s.tool.onPointerUp(s.at({ x: 1, y: 2 }), s.ctx);
    const first = s.editing.session!;
    expect(first.selStart).toBe(first.selEnd);
    s.tool.onPointerDown(s.at({ x: 1, y: 2 }), s.ctx);
    s.tool.onPointerMove(s.at({ x: 25, y: 2 }), s.ctx);
    s.tool.onPointerUp(s.at({ x: 25, y: 2 }), s.ctx);
    expect(first.selStart).toBe(0);
    expect(first.selEnd).toBeGreaterThan(3);
    expect(s.editing.session).toBe(first);
    const g = s.editing.geometry(s.fake.displayDocument)!;
    expect(g.selection.length).toBe(1);
  });

  it("Esc ends the editing; leaving the tool commits without going back", async () => {
    const t = createText({ content: "Hola", font: { family: "Noto Sans", weight: 400, style: "normal", size: 12 } });
    const s = setup(t);
    s.tool.onPointerDown(s.at({ x: 1, y: 2 }), s.ctx);
    s.tool.onPointerUp(s.at({ x: 1, y: 2 }), s.ctx);
    s.editing.session!.input("Hola!", 5, 5);
    expect(s.tool.onKey!(new KeyboardEvent("keydown", { key: "Escape" }), s.ctx)).toBe(true);
    await tick();
    expect(s.fake.execs).toHaveLength(1);
    expect(s.tool.onKey!(new KeyboardEvent("keydown", { key: "Escape" }), s.ctx)).toBe(false);

    const u = setup(createText({ content: "Hola", font: { family: "Noto Sans", weight: 400, style: "normal", size: 12 } }));
    u.tool.onPointerDown(u.at({ x: 1, y: 2 }), u.ctx);
    u.tool.onPointerUp(u.at({ x: 1, y: 2 }), u.ctx);
    u.editing.session!.input("Hola!", 5, 5);
    u.tool.onDeactivate!(u.ctx);
    await tick();
    expect(u.fake.execs).toHaveLength(1);
    expect(u.switched).toEqual([]);
  });

  it("a double click from Seleccionar edits and goes back to it when the editing ends", async () => {
    const t = createText({ content: "Hola", font: { family: "Noto Sans", weight: 400, style: "normal", size: 12 } });
    const s = setup(t);
    expect(startTextEdit(s.editing, t, s.ctx)).toBe(true);
    expect(s.switched).toEqual(["text"]);
    s.editing.session!.input("Hola!", 5, 5);
    await s.editing.finish();
    expect(s.switched).toEqual(["text", "select"]);
    expect(s.selection.ids).toEqual([t.id]);
  });

  it("shows the caret and the raw content in the overlay, computing the geometry once per change", () => {
    const t = createText({ content: "{{numero}}", font: { family: "Noto Sans", weight: 400, style: "normal", size: 12 } });
    const s = setup(t);
    startTextEdit(s.editing, t, s.ctx);
    const a = s.editing.geometry(s.fake.displayDocument)!;
    const b = s.editing.geometry(s.fake.displayDocument)!;
    expect(a.caret).toBe(b.caret);
    expect(a.caret!.x).toBeGreaterThan(0);
    const o = s.tool.overlay!(s.ctx)!;
    expect(o.text).toBeDefined();
  });

  it("Review Focus 2: a double click on a text with a missing font starts the session with a notice", () => {
    const t = createText({ content: "Hola", font: { family: "Fantasma", weight: 400, style: "normal", size: 12 } });
    const s = setup(t, { fonts: false });
    expect(() => startTextEdit(s.editing, t, s.ctx)).not.toThrow();
    expect(s.editing.session).not.toBeNull();
    expect(s.editing.session!.selStart).toBe(4);
    const g = s.editing.geometry(s.fake.displayDocument)!;
    expect(g.missingFont).toBe(true);
    expect(g.box).toEqual({ x: 0, y: 0, width: t.width, height: t.height });
    return tick().then(() => {
      expect(s.fake.notices).toContainEqual(expect.objectContaining({ message: "Falta la fuente «Fantasma»" }));
    });
  });
});
