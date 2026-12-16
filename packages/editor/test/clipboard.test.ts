import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDocument, createGroup, createImage, createRect, findNode, nodeWorldMatrix, selectionBox, type Asset, type SceneNode } from "@vector/core";
import { installClipboardEvents, placeImages, registerClipboardActions } from "../src/actions/clipboard";
import { importImageFile, importPdfPage } from "../src/actions/import-export";
import { ActionRegistry, type ActionContext } from "../src/actions/registry";
import type { DocStore } from "../src/doc/doc-store";
import { Clipboard, MAX_ASSET_BYTES, toBase64 } from "../src/edit/clipboard";
import { Selection } from "../src/edit/selection";
import { ViewState } from "../src/view/view-state";
import { FakeDocStore } from "./fake-doc-store";

const tick = () => new Promise((r) => setTimeout(r, 0));
const flush = async () => {
  for (let i = 0; i < 5; i++) await tick();
};

function setup(extra: (n: { rect: SceneNode }) => SceneNode[] = () => []) {
  const doc = createDocument();
  const rect = createRect({ name: "r", transform: { x: 10, y: 20, rotation: 0, scaleX: 1, scaleY: 1 } });
  doc.layers[0]!.children = [rect, ...extra({ rect })];
  const fake = new FakeDocStore(doc);
  const selection = new Selection();
  const ctx: ActionContext = { store: fake as unknown as DocStore, view: new ViewState(), selection };
  const fetchAsset = vi.fn(async (_p: string, _id: string) => new Uint8Array([1, 2, 3]));
  const clipboard = new Clipboard({ fetchAsset, now: () => Date.now() });
  const registry = new ActionRegistry();
  registerClipboardActions(registry, clipboard);
  const run = async (id: string) => {
    await registry.get(id)!.run(ctx);
  };
  return { doc, rect, fake, selection, ctx, clipboard, registry, run, fetchAsset };
}

const nodeOf = (op: Record<string, unknown>, i = 0) => (op.nodes as SceneNode[])[i]!;

describe("Clipboard", () => {
  it("pastes twice in the same document: the second is 10 mm from the original", async () => {
    const { rect, fake, selection, run } = setup();
    selection.set([rect.id]);
    await run("edit.copy");
    await run("edit.paste");
    await run("edit.paste");
    expect(fake.ops.map((o) => [o.op, o.label])).toEqual([
      ["pasteNodes", "Pegar"],
      ["pasteNodes", "Pegar"],
    ]);
    expect(nodeOf(fake.ops[0]!).transform).toMatchObject({ x: 15, y: 25 });
    expect(nodeOf(fake.ops[1]!).transform).toMatchObject({ x: 20, y: 30 });
    expect(fake.ops[0]!.parentId).toBe(fake.doc.layers[0]!.id);
    expect(selection.ids).toEqual(["new-1"]);
  });

  it("pastes in place: same position every time", async () => {
    const { rect, fake, selection, run } = setup();
    selection.set([rect.id]);
    await run("edit.copy");
    await run("edit.pasteInPlace");
    await run("edit.pasteInPlace");
    expect(nodeOf(fake.ops[0]!).transform).toMatchObject({ x: 10, y: 20 });
    expect(nodeOf(fake.ops[1]!).transform).toMatchObject({ x: 10, y: 20 });
  });

  it("pastes at the same place in another document", async () => {
    const { rect, fake, selection, clipboard } = setup();
    await clipboard.copy(fake.doc, "/otro.vct", [rect.id]);
    await clipboard.paste(fake as unknown as DocStore, { parentId: fake.doc.layers[0]!.id }, { inPlace: false });
    expect(nodeOf(fake.ops[0]!).transform).toMatchObject({ x: 10, y: 20 });
    expect(selection.ids).toEqual([]);
  });

  it("copies a rect inside a rotated group with its page transform", async () => {
    const inner = createRect({ name: "in", transform: { x: 5, y: 7, rotation: 0, scaleX: 1, scaleY: 1 } });
    const group = createGroup([inner], { transform: { x: 30, y: 10, rotation: 90, scaleX: 1, scaleY: 1 } });
    const { fake, selection, run } = setup(() => [group]);
    selection.set([inner.id]);
    const before = selectionBox(fake.doc, [inner.id])!;
    await run("edit.copy");
    await run("edit.pasteInPlace");
    const sent = nodeOf(fake.ops[0]!);
    const probe = createDocument();
    probe.layers[0]!.children = [sent];
    const after = selectionBox(probe, [sent.id])!;
    expect(after.rotation).toBeCloseTo(before.rotation);
    for (let i = 0; i < 6; i++) expect(nodeWorldMatrix(probe, sent.id)[i]).toBeCloseTo(nodeWorldMatrix(fake.doc, inner.id)[i]!);
    expect(findNode(fake.doc, inner.id)).not.toBeNull();
  });

  it("copies an image with the bytes of its asset", async () => {
    const asset: Asset = { id: "a1", kind: "image", mime: "image/png", path: "assets/a1.png", name: "foto.png", width: 4, height: 2 };
    const img = createImage("a1", { width: 20, height: 10 });
    const { fake, selection, run, fetchAsset } = setup(() => [img]);
    fake.setDocument({ ...fake.doc, assets: { a1: asset } });
    selection.set([img.id]);
    await run("edit.copy");
    await run("edit.paste");
    expect(fetchAsset).toHaveBeenCalledWith("/tmp/caja.vct", "a1");
    expect(fake.ops[0]!.assets).toEqual([{ id: "a1", kind: "image", mime: "image/png", name: "foto.png", width: 4, height: 2, data: "AQID" }]);
  });

  it("cuts: one Cortar edit and the object stays in the clipboard", async () => {
    const { rect, fake, selection, run, clipboard } = setup();
    selection.set([rect.id]);
    await run("edit.cut");
    expect(fake.execs.map((e) => e.label)).toEqual(["Cortar"]);
    expect(findNode(fake.doc, rect.id)).toBeNull();
    expect(clipboard.empty).toBe(false);
  });

  it("refuses to copy more than 45 MB: nothing held, a notice", async () => {
    const asset: Asset = { id: "a1", kind: "image", mime: "image/png", path: "assets/a1.png", name: "g.png" };
    const img = createImage("a1");
    const { fake, selection, run, fetchAsset, clipboard } = setup(() => [img]);
    fetchAsset.mockResolvedValue(new Uint8Array(MAX_ASSET_BYTES + 1));
    fake.setDocument({ ...fake.doc, assets: { a1: asset } });
    selection.set([img.id]);
    await run("edit.cut");
    expect(clipboard.empty).toBe(true);
    expect(fake.execs).toEqual([]);
    expect(fake.notices).toEqual([{ kind: "error", code: "TOO_LARGE", message: "Es demasiado grande para copiar (más de 45 MB)" }]);
  });
});

function pasteEvent(files: File[]): Event {
  const e = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(e, "clipboardData", { value: { files } });
  return e;
}

describe("edge cases", () => {
  it("toBase64 round-trips a buffer longer than one chunk", () => {
    const bytes = Uint8Array.from({ length: 0x8000 * 2 + 5 }, (_, i) => (i * 31) % 256);
    const back = Uint8Array.from(atob(toBase64(bytes)), (c) => c.charCodeAt(0));
    expect(back).toEqual(bytes);
  });

  it("cut with nothing copyable deletes nothing", async () => {
    const { fake, selection, run, clipboard } = setup();
    selection.set(["ghost"]);
    await run("edit.cut");
    expect(fake.execs).toEqual([]);
    expect(clipboard.empty).toBe(true);
  });

  it("cut deletes the objects that were selected when it started, even if the selection changes while the copy runs", async () => {
    const other = createRect({ name: "other" });
    const { rect, fake, selection, ctx, clipboard } = setup(() => [other]);
    selection.set([rect.id]);
    const real = clipboard.copy.bind(clipboard);
    vi.spyOn(clipboard, "copy").mockImplementation(async (...a) => {
      await tick();
      selection.set([other.id]);
      return real(...a);
    });
    const { cutSelection } = await import("../src/actions/clipboard");
    await cutSelection(ctx, clipboard);
    expect(fake.doc.layers[0]!.children.map((n) => n.id)).toEqual([other.id]);
  });

  it("a copied image with no asset in the document fails the copy with a notice", async () => {
    const img = createImage("missing");
    const { fake, selection, run, clipboard } = setup(() => [img]);
    selection.set([img.id]);
    await run("edit.cut");
    expect(clipboard.empty).toBe(true);
    expect(fake.execs).toEqual([]);
    expect(fake.notices).toHaveLength(1);
  });

  it("a failed paste does not advance the offset", async () => {
    const { rect, fake, selection, run } = setup();
    selection.set([rect.id]);
    await run("edit.copy");
    const op = fake.op.bind(fake);
    fake.op = (() => Promise.reject(new Error("x"))) as typeof fake.op;
    await run("edit.paste");
    fake.op = op;
    await run("edit.paste");
    expect(nodeOf(fake.ops[0]!).transform).toMatchObject({ x: 15, y: 25 });
  });
});

describe("paste events", () => {
  let off: () => void;
  beforeEach(() => vi.useFakeTimers({ toFake: ["Date"] }));
  afterEach(() => {
    off?.();
    vi.useRealTimers();
    document.body.innerHTML = "";
  });
  const png = (bytes = 8) => new File([new Uint8Array(bytes)], "captura.png", { type: "image/png" });

  it("a PNG in the system clipboard becomes an image asset sized from its pixels", async () => {
    const { fake, ctx, clipboard } = setup();
    off = installClipboardEvents({ ctx, clipboard, imageSize: async () => ({ width: 2, height: 1 }) });
    const e = pasteEvent([png()]);
    document.body.dispatchEvent(e);
    await flush();
    expect(e.defaultPrevented).toBe(true);
    const op = fake.ops[0]!;
    expect(op).toMatchObject({ op: "pasteNodes", label: "Pegar" });
    expect(op.assets).toEqual([expect.objectContaining({ kind: "image", mime: "image/png", width: 2, height: 1, name: "captura.png" })]);
    const node = nodeOf(op);
    expect(node.type).toBe("image");
    // 2 px at 300 dpi, ratio 2:1
    expect((node as { width: number }).width).toBeCloseTo((2 / 300) * 25.4);
    expect((node as { height: number }).height).toBeCloseTo((1 / 300) * 25.4);
  });

  it("more than 45 MB: no request, a notice", async () => {
    const { fake, ctx, clipboard } = setup();
    off = installClipboardEvents({ ctx, clipboard, imageSize: async () => ({ width: 2, height: 1 }) });
    document.body.dispatchEvent(pasteEvent([png(MAX_ASSET_BYTES + 1)]));
    await flush();
    expect(fake.ops).toEqual([]);
    expect(fake.notices).toEqual([{ kind: "error", code: "TOO_LARGE", message: "Es demasiado grande para pegar (más de 45 MB)" }]);
  });

  it("the internal clipboard wins over an image unless the window lost focus after the copy", async () => {
    const { rect, fake, selection, ctx, clipboard } = setup();
    off = installClipboardEvents({ ctx, clipboard, imageSize: async () => ({ width: 2, height: 1 }) });
    selection.set([rect.id]);
    vi.setSystemTime(1000);
    await clipboard.copy(fake.doc, "/tmp/caja.vct", [rect.id]);
    vi.setSystemTime(2000);
    document.body.dispatchEvent(pasteEvent([png()]));
    await flush();
    expect(nodeOf(fake.ops[0]!).type).toBe("rect");
    vi.setSystemTime(3000);
    window.dispatchEvent(new Event("blur"));
    document.body.dispatchEvent(pasteEvent([png()]));
    await flush();
    expect(nodeOf(fake.ops[1]!).type).toBe("image");
  });

  it("leaves copy, cut and paste to a focused text field", async () => {
    const { rect, fake, selection, ctx, clipboard } = setup();
    off = installClipboardEvents({ ctx, clipboard, imageSize: async () => ({ width: 2, height: 1 }) });
    const ta = document.createElement("textarea");
    document.body.append(ta);
    ta.focus();
    selection.set([rect.id]);
    const copy = new Event("copy", { bubbles: true, cancelable: true });
    ta.dispatchEvent(copy);
    const paste = pasteEvent([png()]);
    ta.dispatchEvent(paste);
    await flush();
    expect(copy.defaultPrevented).toBe(false);
    expect(paste.defaultPrevented).toBe(false);
    expect(clipboard.empty).toBe(true);
    expect(fake.ops).toEqual([]);
  });

  it("a Shift+V that went to a text field does not make the next paste in place", async () => {
    const { rect, fake, selection, ctx, clipboard } = setup();
    off = installClipboardEvents({ ctx, clipboard });
    selection.set([rect.id]);
    await clipboard.copy(fake.doc, "/tmp/caja.vct", [rect.id]);
    const ta = document.createElement("textarea");
    document.body.append(ta);
    ta.focus();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "V", ctrlKey: true, shiftKey: true }));
    ta.dispatchEvent(pasteEvent([]));
    ta.blur();
    document.body.dispatchEvent(pasteEvent([]));
    await flush();
    expect(nodeOf(fake.ops[0]!).transform).toMatchObject({ x: 15, y: 25 });
  });

  it("files dragged over the window are held so the browser does not open them", () => {
    const { ctx, clipboard } = setup();
    off = installClipboardEvents({ ctx, clipboard });
    const e = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(e, "dataTransfer", { value: { files: [], types: ["Files"] } });
    document.body.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
  });

  it("Ctrl+Shift+V pastes in place", async () => {
    const { rect, fake, selection, ctx, clipboard } = setup();
    off = installClipboardEvents({ ctx, clipboard });
    selection.set([rect.id]);
    await clipboard.copy(fake.doc, "/tmp/caja.vct", [rect.id]);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "V", ctrlKey: true, shiftKey: true }));
    document.body.dispatchEvent(pasteEvent([]));
    await flush();
    expect(nodeOf(fake.ops[0]!).transform).toMatchObject({ x: 10, y: 20 });
  });
});

describe("where new objects go", () => {
  const png = () => new File([new Uint8Array([1, 2, 3])], "a.png", { type: "image/png" });
  const layer = (id: string, extra: { locked?: boolean; visible?: boolean } = {}) => ({ id, name: id, visible: true, locked: false, children: [], ...extra });

  /** layers[0] is the bottom one. */
  function layered(...layers: ReturnType<typeof layer>[]) {
    const s = setup();
    const doc = createDocument();
    doc.layers = layers;
    s.fake.setDocument(doc);
    return s;
  }

  it("paste and dropped images go to a free layer, never the locked or hidden one", async () => {
    const s = layered(layer("bottom"), layer("top", { locked: true }));
    const r = createRect({ name: "r" });
    const src = createDocument();
    src.layers[0]!.children = [r];
    await s.clipboard.copy(src, "/tmp/caja.vct", [r.id]);
    await s.run("edit.paste");
    expect(s.fake.ops.at(-1)).toMatchObject({ op: "pasteNodes", parentId: "bottom" });
    await placeImages(s.ctx, [png()], "Importar", { x: 0, y: 0 }, async () => ({ width: 10, height: 10 }));
    expect(s.fake.ops.at(-1)).toMatchObject({ op: "pasteNodes", parentId: "bottom", label: "Importar" });
  });

  it("with every layer locked or hidden the server is left to create one (no parentId)", async () => {
    const s = layered(layer("a", { locked: true }), layer("b", { visible: false }));
    await placeImages(s.ctx, [png()], "Pegar", { x: 0, y: 0 }, async () => ({ width: 10, height: 10 }));
    expect(s.fake.ops.at(-1)).not.toHaveProperty("parentId");
  });

  it("Importar sends the free layer's id (never none) and the Importar label", async () => {
    const s = layered(layer("bottom", { locked: true }), layer("top"));
    const vp = s.ctx.view.viewport;
    vp.setSize(800, 600);
    await importImageFile(s.fake as unknown as DocStore, s.selection, vp, "/tmp/a.png");
    expect(s.fake.ops.at(-1)).toMatchObject({ op: "importImage", parentId: "top", label: "Importar" });
    s.fake.setDocument({ ...s.fake.doc, layers: [layer("bottom"), layer("top", { locked: true })] });
    await importPdfPage(s.fake as unknown as DocStore, s.selection, "/tmp/a.pdf", 1);
    expect(s.fake.ops.at(-1)).toMatchObject({ op: "importPdf", parentId: "bottom", label: "Importar" });
  });
});

describe("edit.paste from menu with navigator.clipboard.read", () => {
  it("inserts an image/png blob from navigator.clipboard.read via placeImages", async () => {
    vi.stubGlobal("createImageBitmap", async () => ({ width: 20, height: 10, close() {} }));
    const read = vi.fn(async () => [
      {
        types: ["image/png"],
        getType: async () => new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" }),
      },
    ]);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { read } });
    try {
      const s = setup();
      expect(s.registry.get("edit.paste")!.enabled({ doc: s.fake.getSnapshot(), view: s.ctx.view.getSnapshot(), selection: [] })).toBe(true);
      await s.run("edit.paste");
      expect(read).toHaveBeenCalledTimes(1);
      const op = s.fake.ops.at(-1)!;
      expect(op).toMatchObject({ op: "pasteNodes", label: "Pegar" });
      expect((op.assets as { mime: string }[])[0]!.mime).toBe("image/png");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("falls back silently to the internal clipboard when navigator.clipboard.read rejects", async () => {
    const read = vi.fn(async () => {
      throw new DOMException("NotAllowedError");
    });
    vi.stubGlobal("navigator", { ...navigator, clipboard: { read } });
    try {
      const r = createRect({ name: "interno" });
      const s = setup(() => [r]);
      await s.clipboard.copy(s.fake.doc, "/tmp/caja.vct", [r.id]);
      await s.run("edit.paste");
      expect(read).toHaveBeenCalledTimes(1);
      const op = s.fake.ops.at(-1)!;
      expect(op).toMatchObject({ op: "pasteNodes", label: "Pegar" });
      expect((op.nodes as { name?: string }[])[0]!.name).toBe("interno");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
