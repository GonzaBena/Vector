import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { createDocument, createText, type TextNode } from "@vector/core";
import type { DocStore } from "../src/doc/doc-store";
import { nodeEdits } from "../src/edit/node-edits";
import { resetLastFont } from "../src/tools/text";
import { useTextFonts } from "../src/ui/use-text-fonts";
import { FakeDocStore } from "./fake-doc-store";

afterEach(() => {
  cleanup();
  resetLastFont();
});

const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 0)));
const face = (weight: number, style: "normal" | "italic" = "normal") => ({ weight, style });
const FAMILIES = [
  { family: "Noto Sans", faces: [face(400), face(700)] },
  { family: "Noto Serif", faces: [face(300), face(400), face(600), face(400, "italic")] },
  { family: "Solo", faces: [face(400)] },
];
const text = (family: string, weight = 400, size = 12, style: "normal" | "italic" = "normal") =>
  createText({ content: "Hola", font: { family, weight, style, size } });

async function setup(...nodes: TextNode[]) {
  const doc = createDocument();
  doc.layers[0]!.children = nodes;
  const store = new FakeDocStore(doc);
  const texts = () => store.doc.layers[0]!.children as TextNode[];
  const edit = nodeEdits(store as unknown as DocStore, nodes.map((n) => n.id));
  const fonts = { ensureFont: async () => true, listFonts: async () => FAMILIES };
  const hook = renderHook(() => useTextFonts({ doc: store.doc, texts: texts(), fonts, apply: edit.apply }));
  await settle();
  const act_ = async (fn: (f: ReturnType<typeof useTextFonts>) => void) => {
    act(() => fn(hook.result.current));
    await settle();
    hook.rerender();
  };
  return { store, run: act_, now: () => hook.result.current, weights: () => texts().map((t) => t.font.weight), sizes: () => texts().map((t) => t.font.size), texts };
}

describe("toggleBold", () => {
  it("goes between 400 and the family's bold", async () => {
    const { run, now, weights } = await setup(text("Noto Sans"));
    expect(now().bold).toBe(false);
    await run((f) => f.toggleBold());
    expect(weights()).toEqual([700]);
    expect(now().bold).toBe(true);
    await run((f) => f.toggleBold());
    expect(weights()).toEqual([400]);
  });

  it("a 600 counts as bold where there is no 700", async () => {
    const { run, now, weights } = await setup(text("Noto Serif"));
    await run((f) => f.toggleBold());
    expect(weights()).toEqual([600]);
    expect(now().bold).toBe(true);
  });

  it("a mixed selection becomes all bold, in one step", async () => {
    const { store, run, now, weights } = await setup(text("Noto Sans", 400), text("Noto Sans", 700));
    expect(now().bold).toBeUndefined();
    await run((f) => f.toggleBold());
    expect(weights()).toEqual([700, 700]);
    expect(store.execs).toHaveLength(1);
  });

  it("a family without a bold is left alone", async () => {
    expect((await setup(text("Solo"))).now().hasBold).toBe(false);
    const { run, now, weights } = await setup(text("Solo"), text("Noto Sans"));
    expect(now().hasBold).toBe(true);
    await run((f) => f.toggleBold());
    expect(weights()).toEqual([400, 700]);
  });

  it("an italic without a bold italic does not lose its italic", async () => {
    const { now } = await setup(text("Noto Serif", 400, 12, "italic"));
    expect(now().hasBold).toBe(false);
  });
});

describe("stepSize", () => {
  it("changes each text by the step, in one undo step", async () => {
    const { store, run, sizes } = await setup(text("Noto Sans", 400, 12), text("Noto Sans", 400, 20));
    await run((f) => f.stepSize(1));
    expect(sizes()).toEqual([13, 21]);
    expect(store.execs).toHaveLength(1);
  });

  it("stays between 1 and 1000", async () => {
    const { run, sizes } = await setup(text("Noto Sans", 400, 1.5), text("Noto Sans", 400, 999.5));
    await run((f) => f.stepSize(-1));
    expect(sizes()).toEqual([1, 998.5]);
    await run((f) => f.stepSize(5));
    expect(sizes()).toEqual([6, 1000]);
  });

  it("quick steps add up", async () => {
    const { run, sizes } = await setup(text("Noto Sans"));
    await run((f) => {
      f.stepSize(1);
      f.stepSize(1);
    });
    expect(sizes()).toEqual([14]);
  });
});

it("a font uploaded in one place reaches the others that show the same list", async () => {
  const doc = createDocument();
  const t = text("Nueva");
  doc.layers[0]!.children = [t];
  let families = FAMILIES;
  const fonts = {
    ensureFont: async () => true,
    listFonts: async () => families,
    uploadFont: async (name: string) => {
      families = [...FAMILIES, { family: "Nueva", faces: [face(400), face(700)] }];
      return { family: "Nueva", weight: 400, style: "normal" as const, name };
    },
  };
  const use = () => renderHook(() => useTextFonts({ doc, texts: [t], fonts, apply: async () => {} }));
  const panel = use();
  const bar = use();
  await settle();
  expect(bar.result.current.hasBold).toBe(false);
  expect(bar.result.current.missing).toEqual(["Nueva"]);
  await act(() => panel.result.current.upload(new File([new Uint8Array([0])], "Nueva.ttf")));
  for (const h of [panel, bar]) {
    expect(h.result.current.system).toContain("Nueva");
    expect(h.result.current.hasBold).toBe(true);
    expect(h.result.current.missing).toEqual([]);
  }
});
