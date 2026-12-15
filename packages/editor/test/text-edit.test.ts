import { describe, expect, it } from "vitest";
import { createDocument, createLayer, createText, type Command, type TextNode, type VectorDocument } from "@vector/core";
import type { DocStore } from "../src/doc/doc-store";
import { Selection } from "../src/edit/selection";
import { TextEditing, TextEditSession } from "../src/edit/text-edit";
import { FakeDocStore } from "./fake-doc-store";

function docWith(text?: TextNode): VectorDocument {
  const doc = createDocument();
  const layer = createLayer("Capa 1");
  if (text) layer.children = [text];
  doc.layers = [layer];
  return doc;
}
const setup = (text?: TextNode) => {
  const fake = new FakeDocStore(docWith(text));
  return { fake, store: fake as unknown as DocStore, layerId: fake.doc.layers[0]!.id };
};
const types = (c: Command[] | null) => (c ?? []).map((x) => x.type);

describe("TextEditSession (new text)", () => {
  it("previews a createNode on each input and commits one Texto edit", async () => {
    const { fake, store, layerId } = setup();
    const node = createText({ content: "" });
    const s = new TextEditSession({ create: node, parentId: layerId }, store);
    s.input("Hola", 4, 4);
    expect(types(fake.preview)).toEqual(["createNode"]);
    expect((fake.preview![0] as Extract<Command, { type: "createNode" }>).node).toMatchObject({ id: node.id, content: "Hola" });
    const ends: string[] = [];
    s.onEnd((o) => ends.push(o));
    await s.commit();
    expect(fake.execs).toHaveLength(1);
    expect(fake.execs[0]!.label).toBe("Texto");
    expect(types(fake.execs[0]!.commands)).toEqual(["createNode"]);
    expect(ends).toEqual(["committed"]);
  });

  it("creates the layer first when the document has none", async () => {
    const fake = new FakeDocStore(createDocument());
    fake.doc.layers = [];
    const s = new TextEditSession({ create: createText(), parentId: "" }, fake as unknown as DocStore);
    s.input("x", 1, 1);
    expect(types(fake.preview)).toEqual(["createLayer", "createNode"]);
    await s.commit();
    expect(types(fake.execs[0]!.commands)).toEqual(["createLayer", "createNode"]);
  });

  it("sends nothing for an empty new text", async () => {
    const { fake, store, layerId } = setup();
    const s = new TextEditSession({ create: createText(), parentId: layerId }, store);
    s.input("a", 1, 1);
    s.input("", 0, 0);
    await s.commit();
    expect(fake.execs).toHaveLength(0);
    expect(fake.preview).toBeNull();
  });
});

describe("TextEditSession (existing text)", () => {
  it("commits a single updateNode whose patch is only the content", async () => {
    const text = createText({ content: "Hola" });
    const { fake, store } = setup(text);
    const s = new TextEditSession({ id: text.id }, store);
    expect(s.content).toBe("Hola");
    expect([s.selStart, s.selEnd]).toEqual([4, 4]);
    s.input("Hola mundo", 10, 10);
    expect(fake.preview).toEqual([{ type: "updateNode", id: text.id, patch: { content: "Hola mundo" } }]);
    await s.commit();
    expect(fake.execs).toHaveLength(1);
    expect(fake.execs[0]!.commands).toEqual([{ type: "updateNode", id: text.id, patch: { content: "Hola mundo" } }]);
  });

  it("sends nothing when the content did not change", async () => {
    const text = createText({ content: "Hola" });
    const { fake, store } = setup(text);
    const s = new TextEditSession({ id: text.id }, store);
    s.input("Hola!", 5, 5);
    s.input("Hola", 4, 4);
    await s.commit();
    expect(fake.execs).toHaveLength(0);
  });

  it("deletes the text when it is left empty", async () => {
    const text = createText({ content: "Hola" });
    const { fake, store } = setup(text);
    const s = new TextEditSession({ id: text.id }, store);
    s.input("", 0, 0);
    await s.commit();
    expect(fake.execs[0]!.commands).toEqual([{ type: "deleteNode", id: text.id }]);
  });

  it("ends without an exec and says so when the text leaves the document", async () => {
    const text = createText({ content: "Hola" });
    const { fake, store } = setup(text);
    const s = new TextEditSession({ id: text.id }, store);
    const ends: string[] = [];
    s.onEnd((o) => ends.push(o));
    s.input("Hola!", 5, 5);
    fake.setDocument(docWith());
    expect(ends).toEqual(["gone"]);
    expect(fake.preview).toBeNull();
    expect(fake.notices).toEqual([expect.objectContaining({ kind: "error", message: "El objeto ya no existe" })]);
    await s.commit();
    expect(fake.execs).toHaveLength(0);
  });

  it("reports a text that vanished while its commit waited", async () => {
    const text = createText({ content: "Hola" });
    const { fake, store } = setup(text);
    const s = new TextEditSession({ id: text.id }, store);
    s.input("Hola!", 5, 5);
    const done = s.commit();
    fake.setDocument(docWith());
    await done;
    expect(fake.execs).toHaveLength(0);
    expect(fake.notices.some((n) => n.kind === "error" && n.message === "El objeto ya no existe")).toBe(true);
  });

  it("shows the typed content again when an edit elsewhere dropped the preview (document first, the preview after, as DocStore.exec does)", () => {
    const text = createText({ content: "Hola" });
    const { fake, store } = setup(text);
    const s = new TextEditSession({ id: text.id }, store);
    s.input("Hola!", 5, 5);
    const shown = [{ type: "updateNode", id: text.id, patch: { content: "Hola!" } }];
    expect(fake.preview).toEqual(shown);
    // The refreshed document arrives while the old preview is still set...
    fake.setDocument({ ...fake.doc });
    // ...and the exec then drops the preview: no document change in this notification.
    fake.preview = null;
    fake.setPreview(null);
    expect(fake.preview).toEqual(shown);
  });

  it("commitPending waits for a commit still in flight after the session was ended (Esc, a click outside)", async () => {
    const text = createText({ content: "Hola" });
    const { fake, store } = setup(text);
    const editing = new TextEditing();
    const s = new TextEditSession({ id: text.id }, store);
    editing.begin(s, { selection: new Selection(), setTool: () => {} } as never, null);
    s.input("Hola!", 5, 5);
    let release!: () => void;
    fake.hold = new Promise<void>((r) => (release = r));
    void editing.finish();
    expect(editing.session).toBeNull();
    let settled = false;
    const pending = editing.commitPending();
    expect(pending).not.toBeNull();
    void pending!.then(() => (settled = true));
    await new Promise((r) => setTimeout(r, 0));
    expect(settled).toBe(false);
    release();
    await pending;
    expect(settled).toBe(true);
    expect(fake.execs).toHaveLength(1);
    expect(editing.commitPending()).toBeNull();
  });

  it("keeps the selection within the content", () => {
    const text = createText({ content: "Hola" });
    const { store } = setup(text);
    const s = new TextEditSession({ id: text.id }, store);
    s.setSelection(1, 99);
    expect([s.selStart, s.selEnd]).toEqual([1, 4]);
  });
});
