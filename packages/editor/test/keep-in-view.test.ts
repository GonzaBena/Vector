import { afterEach, describe, expect, it } from "vitest";
import { fitInViewport } from "../src/ui/keep-in-view";

function popover(rect: { left: number; top: number; width: number; height: number }, cls = "menu"): HTMLElement {
  const el = document.createElement("div");
  el.className = cls;
  document.body.append(el);
  Object.defineProperty(el, "offsetWidth", { value: rect.width });
  Object.defineProperty(el, "offsetHeight", { value: rect.height });
  el.getBoundingClientRect = () =>
    ({ left: rect.left, top: rect.top, right: rect.left + rect.width, bottom: rect.top + rect.height, width: rect.width, height: rect.height }) as DOMRect;
  return el;
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("fitInViewport", () => {
  const { innerWidth: vw, innerHeight: vh } = window;

  it("shifts a popover that overflows the right and bottom edges back inside", () => {
    const el = popover({ left: vw - 50, top: vh - 40, width: 200, height: 150 });
    fitInViewport(el);
    expect(el.style.translate).toBe(`${-158}px ${-118}px`);
  });

  it("leaves a popover that already fits alone", () => {
    const el = popover({ left: 20, top: 20, width: 100, height: 100 });
    fitInViewport(el);
    expect(el.style.translate).toBe("");
  });

  it("opens a submenu to the left when it would overflow on the right", () => {
    const el = popover({ left: vw - 20, top: 50, width: 200, height: 100 }, "menu submenu");
    fitInViewport(el);
    expect(el.dataset.flip).toBe("left");
  });
});
