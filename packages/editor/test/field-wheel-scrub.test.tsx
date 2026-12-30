import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Field } from "../src/ui/Field";
import { size } from "../src/ui/fields";

afterEach(cleanup);

function setup(value = "10", number: typeof size | undefined = size) {
  const onCommit = vi.fn(() => true);
  render(<Field label="Ancho" value={value} number={number} onCommit={onCommit} />);
  return { onCommit, input: screen.getByLabelText("Ancho") as HTMLInputElement };
}

const unit = () => document.querySelector<HTMLElement>(".affix .unit")!;

describe("wheel on a numeric field", () => {
  it("steps a focused field by 1 per notch (Shift: 10)", () => {
    const { onCommit, input } = setup();
    input.focus();
    fireEvent.wheel(input, { deltaY: -100 });
    expect(onCommit).toHaveBeenLastCalledWith("11");
    fireEvent.wheel(input, { deltaY: 100, shiftKey: true });
    expect(onCommit).toHaveBeenCalledTimes(2);
  });

  it("steps down when the wheel goes down, and a Shift notch moves 10", () => {
    const { onCommit, input } = setup("30");
    input.focus();
    fireEvent.wheel(input, { deltaY: 100, shiftKey: true });
    expect(onCommit).toHaveBeenLastCalledWith("20");
  });

  it("ignores an unfocused field and lets the panel scroll", () => {
    const { onCommit, input } = setup();
    const notCanceled = fireEvent.wheel(input, { deltaY: -100 });
    expect(onCommit).not.toHaveBeenCalled();
    expect(notCanceled).toBe(true);
  });

  it("does nothing on a field that is not numeric", () => {
    const { onCommit, input } = setup("abc", undefined);
    input.focus();
    fireEvent.wheel(input, { deltaY: -100 });
    expect(onCommit).not.toHaveBeenCalled();
  });
});

describe("scrubbing a numeric field by its unit", () => {
  const drag = (el: HTMLElement, from: number, to: number) => {
    fireEvent.pointerDown(el, { button: 0, pointerId: 1, clientX: from });
    fireEvent.pointerMove(el, { pointerId: 1, clientX: to });
  };

  it("sends one value on release: 1 step per pixel to the right", () => {
    const { onCommit, input } = setup();
    drag(unit(), 100, 108);
    expect(input.value).toBe("18");
    expect(onCommit).not.toHaveBeenCalled();
    fireEvent.pointerUp(unit(), { pointerId: 1, clientX: 108 });
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith("18");
  });

  it("moves 0.1 per pixel with Alt held", () => {
    const { onCommit } = setup();
    fireEvent.pointerDown(unit(), { button: 0, pointerId: 1, clientX: 100, altKey: true });
    fireEvent.pointerMove(unit(), { pointerId: 1, clientX: 110, altKey: true });
    fireEvent.pointerUp(unit(), { pointerId: 1, clientX: 110, altKey: true });
    expect(onCommit).toHaveBeenCalledWith("11");
  });

  it("respects the field's range", () => {
    const { onCommit } = setup("3");
    drag(unit(), 100, 80);
    fireEvent.pointerUp(unit(), { pointerId: 1, clientX: 80 });
    expect(onCommit).toHaveBeenCalledWith("0");
  });

  it("Esc during the drag restores the value and commits nothing", () => {
    const { onCommit, input } = setup();
    drag(unit(), 100, 120);
    expect(input.value).toBe("30");
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.pointerUp(unit(), { pointerId: 1, clientX: 120 });
    expect(input.value).toBe("10");
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("pointercancel restores too", () => {
    const { onCommit, input } = setup();
    drag(unit(), 100, 120);
    fireEvent.pointerCancel(unit(), { pointerId: 1 });
    expect(input.value).toBe("10");
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("a scrub after typing an uncommitted value leaves no stale draft to commit on blur", () => {
    const { onCommit, input } = setup();
    input.focus();
    fireEvent.change(input, { target: { value: "50" } });
    drag(unit(), 100, 130);
    fireEvent.pointerUp(unit(), { pointerId: 1, clientX: 130 });
    expect(onCommit).toHaveBeenLastCalledWith("80");
    fireEvent.blur(input);
    expect((onCommit.mock.calls as unknown as string[][]).map((c) => c[0])).toEqual(["80"]);
  });

  it("a click without movement commits nothing", () => {
    const { onCommit } = setup();
    fireEvent.pointerDown(unit(), { button: 0, pointerId: 1, clientX: 100 });
    fireEvent.pointerUp(unit(), { pointerId: 1, clientX: 100 });
    expect(onCommit).not.toHaveBeenCalled();
  });
});

describe("live preview of a numeric field", () => {
  function live(onCommit = vi.fn(() => true)) {
    const onPreview = vi.fn();
    const r = render(<Field label="Ancho" value="10" number={size} onCommit={onCommit} onPreview={onPreview} />);
    const texts = () => (onPreview.mock.calls as [string | null][]).map((c) => c[0]);
    return { ...r, onCommit, texts, input: screen.getByLabelText("Ancho") as HTMLInputElement };
  }
  const drag = (to: number) => {
    fireEvent.pointerDown(unit(), { button: 0, pointerId: 1, clientX: 100 });
    fireEvent.pointerMove(unit(), { pointerId: 1, clientX: to });
  };

  it("previews each step of a drag and leaves the last one for the edit to replace", () => {
    const { onCommit, texts } = live();
    drag(104);
    fireEvent.pointerMove(unit(), { pointerId: 1, clientX: 108 });
    fireEvent.pointerUp(unit(), { pointerId: 1, clientX: 108 });
    expect(texts()).toEqual(["14", "18"]);
    expect(onCommit).toHaveBeenCalledWith("18");
  });

  it("Esc during the drag takes the preview off and goes no further", () => {
    const { onCommit, texts } = live();
    const other = vi.fn();
    window.addEventListener("keydown", other);
    drag(108);
    fireEvent.keyDown(document.body, { key: "Escape" });
    window.removeEventListener("keydown", other);
    expect(texts()).toEqual(["18", null]);
    expect(onCommit).not.toHaveBeenCalled();
    expect(other).not.toHaveBeenCalled();
  });

  it("previews what is typed; Esc, the same value or a refused one take it off", () => {
    const { input, texts, onCommit } = live(vi.fn(() => false));
    fireEvent.change(input, { target: { value: "25" } });
    fireEvent.keyDown(input, { key: "Escape" });
    fireEvent.change(input, { target: { value: "1" } });
    fireEvent.change(input, { target: { value: "10" } });
    fireEvent.blur(input);
    expect(onCommit).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: "2," } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(texts()).toEqual(["25", null, "1", "10", null, "2,", null]);
  });

  it("a field that goes away half way leaves nothing on screen", () => {
    const { input, texts, unmount } = live();
    fireEvent.change(input, { target: { value: "25" } });
    unmount();
    expect(texts()).toEqual(["25", null]);
  });
});
