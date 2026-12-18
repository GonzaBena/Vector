import { describe, expect, it } from "vitest";
import { createDocument, createLayer, createText, type Variable } from "@vector/core";
import type { DocStore } from "../src/doc/doc-store";
import { displayOf, displayToRaw, healEdit, rawToDisplay } from "../src/edit/placeholders";
import { TextEditSession } from "../src/edit/text-edit";
import { FakeDocStore } from "./fake-doc-store";

const vars: Variable[] = [
  { name: "nombre", type: "text", value: "Juan" },
  { name: "n", type: "number", value: 7 },
];

describe("displayOf", () => {
  it("replaces resolvable variables and maps offsets both ways", () => {
    const d = displayOf("Hola {{nombre}}!", vars);
    expect(d.text).toBe("Hola Juan!");
    expect(d.chips).toEqual([{ rs: 5, re: 15, ds: 5, de: 9 }]);
    expect(rawToDisplay(d, 15)).toBe(9);
    expect(rawToDisplay(d, 8)).toBe(5);
    expect(displayToRaw(d, 9)).toBe(15);
    expect(displayToRaw(d, 6)).toBe(5);
    expect(displayToRaw(d, 8)).toBe(15);
    expect(displayToRaw(d, 10)).toBe(16);
  });

  it("leaves unknown or invalid placeholders as plain editable text", () => {
    expect(displayOf("{{nada}} {{Mal Nombre}}", vars)).toEqual({ text: "{{nada}} {{Mal Nombre}}", chips: [] });
  });
});

describe("healEdit", () => {
  const chips = displayOf("a{{nombre}}b", vars).chips;
  it("deleting one brace removes the whole variable", () => {
    expect(healEdit("a{{nombre}}b", "a{{nombre}b", chips)).toEqual({ content: "ab", caret: 1 });
  });
  it("leaves edits outside the variable alone", () => {
    expect(healEdit("a{{nombre}}b", "a{{nombre}}bc", chips)).toBeNull();
  });
});

describe("TextEditSession with a variable", () => {
  const make = (content: string) => {
    const doc = createDocument();
    doc.variables = vars;
    const t = createText({ content });
    const layer = createLayer("Capa 1");
    layer.children = [t];
    doc.layers = [layer];
    const fake = new FakeDocStore(doc);
    return new TextEditSession({ id: t.id }, fake as unknown as DocStore);
  };

  it("never leaves the caret inside the variable", () => {
    const s = make("a{{nombre}}b");
    s.setSelection(1, 1);
    s.setSelection(2, 2); // the field stepped one char into it, going right
    expect(s.selStart).toBe(11);
    s.setSelection(10, 10); // stepped back into it, going left
    expect(s.selStart).toBe(1);
  });

  it("a range grows to cover the variable it cuts", () => {
    const s = make("a{{nombre}}b");
    s.setSelection(0, 4);
    expect([s.selStart, s.selEnd]).toEqual([0, 11]);
  });

  it("Backspace after the variable removes it whole", () => {
    const s = make("a{{nombre}}b");
    s.input("a{{nombre}b", 10, 10);
    expect(s.content).toBe("ab");
    expect(s.selStart).toBe(1);
  });
});
