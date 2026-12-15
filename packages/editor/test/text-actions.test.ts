import { afterEach, describe, expect, it } from "vitest";
import { createDocument, createLayer, createText } from "@vector/core";
import { registerEditActions } from "../src/actions/edit";
import { actionGuards, ActionRegistry, type ActionContext } from "../src/actions/registry";
import type { DocStore } from "../src/doc/doc-store";
import { Selection } from "../src/edit/selection";
import { TextEditing, TextEditSession } from "../src/edit/text-edit";
import type { ToolContext } from "../src/tools/types";
import { ViewState } from "../src/view/view-state";
import { FakeDocStore } from "./fake-doc-store";

afterEach(() => actionGuards.clear());

function setup() {
  const doc = createDocument();
  const t = createText({ content: "Hola" });
  const layer = createLayer("Capa 1");
  layer.children = [t];
  doc.layers = [layer];
  const fake = new FakeDocStore(doc);
  const store = fake as unknown as DocStore;
  const selection = new Selection();
  const editing = new TextEditing();
  const session = new TextEditSession({ id: t.id }, store);
  editing.begin(session, { selection } as unknown as ToolContext, null);
  actionGuards.add(editing.commitPending);
  const ctx: ActionContext = { store, view: new ViewState(), selection };
  return { fake, ctx, session, editing, t };
}

describe("actions while a text is being edited", () => {
  it("any action commits the typed text first, then runs (Ctrl+S: the Texto exec comes before the save)", async () => {
    const { fake, ctx, session } = setup();
    const order: string[] = [];
    const orig = fake.exec.bind(fake);
    fake.exec = async (c, label) => {
      order.push(`exec:${label}`);
      await orig(c, label);
    };
    const r = new ActionRegistry();
    r.register({ id: "file.save", label: "Guardar", shortcut: "Ctrl+S", enabled: () => true, run: () => void order.push("save") });
    session.input("Hola!", 5, 5);
    await r.get("file.save")!.run(ctx);
    expect(order).toEqual(["exec:Texto", "save"]);
  });

  it("Ctrl+D duplicates the committed content", async () => {
    const { fake, ctx, session, t } = setup();
    ctx.selection.set([t.id]);
    const r = new ActionRegistry();
    registerEditActions(r);
    session.input("Hola mundo", 10, 10);
    await r.get("edit.duplicate")!.run(ctx);
    expect(fake.execs.map((e) => e.label)).toEqual(["Texto", "Duplicar"]);
    const contents = fake.doc.layers[0]!.children.map((n) => (n as { content: string }).content);
    expect(contents).toEqual(["Hola mundo", "Hola mundo"]);
  });

  it("runs at once when nothing is being edited", () => {
    const r = new ActionRegistry();
    let ran = false;
    r.register({ id: "x", label: "x", enabled: () => true, run: () => void (ran = true) });
    r.get("x")!.run({} as ActionContext);
    expect(ran).toBe(true);
  });
});

describe("focus", () => {
  it("a request puts the focus back on the field", async () => {
    const { render, screen, cleanup } = await import("@testing-library/react");
    const { TextEditor } = await import("../src/ui/TextEditor");
    const { Viewport } = await import("../src/view/viewport");
    const { editing, fake } = setup();
    const vp = new Viewport();
    vp.setSize(100, 100);
    const React = await import("react");
    render(React.createElement(TextEditor, { editing, viewport: vp, store: fake as unknown as DocStore }));
    const field = screen.getByLabelText("Editor de texto");
    (field as HTMLElement).blur();
    expect(document.activeElement).toBe(document.body);
    editing.requestFocus();
    expect(document.activeElement).toBe(field);
    cleanup();
  });
});
