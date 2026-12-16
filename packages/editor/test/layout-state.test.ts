import { describe, expect, it, vi } from "vitest";
import { clampWidth, DEFAULT_PANEL_WIDTH, LAYOUT_KEY, LayoutState } from "../src/view/layout-state";

function memoryStorage(initial: Record<string, string> = {}): Storage {
  const data = new Map(Object.entries(initial));
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (k) => data.get(k) ?? null,
    key: (i) => [...data.keys()][i] ?? null,
    removeItem: (k) => void data.delete(k),
    setItem: (k, v) => void data.set(k, v),
  };
}

describe("clampWidth", () => {
  it("keeps the panel between 200 and 480 px", () => {
    expect(clampWidth(100, 1600)).toBe(200);
    expect(clampWidth(900, 1600)).toBe(480);
    expect(clampWidth(320, 1600)).toBe(320);
  });

  it("never takes more than half of a narrow window", () => {
    expect(clampWidth(480, 800)).toBe(400);
    expect(clampWidth(300, 300)).toBe(200);
  });

  it("falls back to the default for a width that is not a number", () => {
    expect(clampWidth(Number.NaN, 1600)).toBe(DEFAULT_PANEL_WIDTH);
  });
});

describe("LayoutState", () => {
  it("starts at the default width", () => {
    expect(new LayoutState(memoryStorage()).getSnapshot().width).toBe(DEFAULT_PANEL_WIDTH);
  });

  it("saves the width and restores it in a new session", () => {
    const store = memoryStorage();
    new LayoutState(store).setWidth(360, 1600);
    expect(new LayoutState(store).getSnapshot().width).toBe(360);
  });

  it("clamps the width it is given", () => {
    const layout = new LayoutState(memoryStorage());
    layout.setWidth(5000, 1600);
    expect(layout.getSnapshot().width).toBe(480);
  });

  it("ignores corrupt saved data", () => {
    for (const raw of ["{", "[]", "null", '{"width":"wide"}']) {
      expect(new LayoutState(memoryStorage({ [LAYOUT_KEY]: raw })).getSnapshot().width).toBe(DEFAULT_PANEL_WIDTH);
    }
    expect(new LayoutState(memoryStorage({ [LAYOUT_KEY]: '{"width":99999}' })).getSnapshot().width).toBe(480);
  });

  it("notifies subscribers only when the width changes", () => {
    const layout = new LayoutState(memoryStorage());
    const fn = vi.fn();
    layout.subscribe(fn);
    layout.setWidth(DEFAULT_PANEL_WIDTH, 1600);
    expect(fn).not.toHaveBeenCalled();
    layout.setWidth(350, 1600);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("starts with every section shown, in order, and only Variables folded", () => {
    const snap = new LayoutState(memoryStorage()).getSnapshot();
    expect(snap.order).toEqual(["propiedades", "variables", "capas", "alinear"]);
    expect(snap.hidden).toEqual([]);
    expect(snap.collapsed).toEqual(["variables"]);
  });

  it("hides and folds sections, and keeps both for the next session", () => {
    const store = memoryStorage();
    const layout = new LayoutState(store);
    layout.toggleHidden("capas");
    layout.toggleCollapsed("variables");
    layout.toggleCollapsed("propiedades");
    const again = new LayoutState(store).getSnapshot();
    expect(again.hidden).toEqual(["capas"]);
    expect(again.collapsed).toEqual(["propiedades"]);
    layout.toggleHidden("capas");
    expect(layout.getSnapshot().hidden).toEqual([]);
  });

  it("drops unknown or repeated section ids from saved data and completes the order", () => {
    const raw = JSON.stringify({ order: ["capas", "capas", "nada"], hidden: ["x", "variables", "variables"], collapsed: 7 });
    const snap = new LayoutState(memoryStorage({ [LAYOUT_KEY]: raw })).getSnapshot();
    expect(snap.order).toEqual(["capas", "propiedades", "variables", "alinear"]);
    expect(snap.hidden).toEqual(["variables"]);
    expect(snap.collapsed).toEqual(["variables"]);
  });

  it("moves a section to an index and keeps the order for the next session", () => {
    const store = memoryStorage();
    const layout = new LayoutState(store);
    layout.moveSection("capas", 0);
    expect(layout.getSnapshot().order).toEqual(["capas", "propiedades", "variables", "alinear"]);
    layout.moveSection("propiedades", 99);
    expect(layout.getSnapshot().order).toEqual(["capas", "variables", "alinear", "propiedades"]);
    expect(new LayoutState(store).getSnapshot().order).toEqual(["capas", "variables", "alinear", "propiedades"]);
  });

  it("does not notify when a section is already where it is sent", () => {
    const layout = new LayoutState(memoryStorage());
    const fn = vi.fn();
    layout.subscribe(fn);
    layout.moveSection("propiedades", 0);
    layout.moveSection("capas", 2);
    expect(fn).not.toHaveBeenCalled();
  });

  it("restores the default sections but keeps the width", () => {
    const layout = new LayoutState(memoryStorage());
    layout.setWidth(400, 1600);
    layout.toggleHidden("capas");
    layout.resetSections();
    expect(layout.getSnapshot().hidden).toEqual([]);
    expect(layout.getSnapshot().width).toBe(400);
  });

  it("resets to the default width", () => {
    const layout = new LayoutState(memoryStorage());
    layout.setWidth(400, 1600);
    layout.resetWidth();
    expect(layout.getSnapshot().width).toBe(DEFAULT_PANEL_WIDTH);
  });
});
