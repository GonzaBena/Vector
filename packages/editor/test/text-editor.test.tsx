import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { createDocument, createLayer, createText } from "@vector/core";
import type { DocStore } from "../src/doc/doc-store";
import { Selection } from "../src/edit/selection";
import { TextEditing, TextEditSession } from "../src/edit/text-edit";
import type { ToolContext } from "../src/tools/types";
import { TextEditor } from "../src/ui/TextEditor";
import { Viewport } from "../src/view/viewport";
import { FakeDocStore } from "./fake-doc-store";

afterEach(cleanup);

function setup() {
  const doc = createDocument();
  const t = createText({ content: "Hola" });
  const layer = createLayer("Capa 1");
  layer.children = [t];
  doc.layers = [layer];
  const fake = new FakeDocStore(doc);
  const store = fake as unknown as DocStore;
  const viewport = new Viewport();
  viewport.setSize(800, 600);
  const editing = new TextEditing();
  const session = new TextEditSession({ id: t.id }, store);
  editing.begin(session, { selection: new Selection() } as unknown as ToolContext, null);
  render(<TextEditor editing={editing} viewport={viewport} store={store} />);
  return { fake, editing, session, field: screen.getByLabelText("Editor de texto") as HTMLTextAreaElement };
}

describe("TextEditor", () => {
  it("is an invisible, focused field holding the content with the caret at the end", () => {
    const { field } = setup();
    expect(document.activeElement).toBe(field);
    expect(field.value).toBe("Hola");
    expect([field.selectionStart, field.selectionEnd]).toEqual([4, 4]);
  });

  it("gives the session what is typed, accents and ñ included, with the selection", () => {
    const { field, session, fake } = setup();
    field.value = "Hola, niño á";
    field.setSelectionRange(12, 12);
    fireEvent.input(field);
    expect(session.content).toBe("Hola, niño á");
    expect(session.selEnd).toBe(12);
    expect(fake.preview).not.toBeNull();
  });

  it("shows a selection made on the canvas and Esc ends the editing", async () => {
    const { field, session, editing, fake } = setup();
    session.setSelection(1, 3);
    expect([field.selectionStart, field.selectionEnd]).toEqual([1, 3]);
    session.input("Hola!", 5, 5);
    fireEvent.keyDown(field, { key: "Escape" });
    expect(editing.session).toBeNull();
    await new Promise((r) => setTimeout(r, 0));
    expect(fake.execs).toHaveLength(1);
    expect(screen.queryByLabelText("Editor de texto")).toBeNull();
  });
});
