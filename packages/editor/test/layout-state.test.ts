import { describe, expect, it, vi } from "vitest";
import {
  LAYOUT_KEY,
  LayoutState,
  MAIN_PANEL_WIDTH,
  SECONDARY_COMPACT_WIDTH,
  SECONDARY_EXPANDED_WIDTH,
} from "../src/view/layout-state";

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

describe("LayoutState", () => {
  it("exposes fixed Illustrator dock widths so buttons never break", () => {
    expect(MAIN_PANEL_WIDTH).toBe(320);
    expect(SECONDARY_EXPANDED_WIDTH).toBe(264);
    expect(SECONDARY_COMPACT_WIDTH).toBe(42);
  });

  it("starts with Capas above Propiedades in main, and Alinear + Variables in the compact secondary column", () => {
    const snap = new LayoutState(memoryStorage()).getSnapshot();
    expect(snap.main).toEqual(["capas", "propiedades"]);
    expect(snap.secondary).toEqual(["alinear", "variables"]);
    expect(snap.secondaryExpanded).toBe(false);
    expect(snap.hidden).toEqual([]);
    expect(snap.collapsed).toEqual([]);
  });

  it("ignores corrupt saved data and falls back to defaults", () => {
    for (const raw of ["{", "[]", "null", '{"main":"bad"}']) {
      const snap = new LayoutState(memoryStorage({ [LAYOUT_KEY]: raw })).getSnapshot();
      expect(snap.main).toEqual(["capas", "propiedades"]);
      expect(snap.secondary).toEqual(["alinear", "variables"]);
      expect(snap.secondaryExpanded).toBe(false);
    }
  });

  it("expands and compacts the secondary column and persists across sessions", () => {
    const store = memoryStorage();
    const layout = new LayoutState(store);
    const fn = vi.fn();
    layout.subscribe(fn);
    layout.setSecondaryExpanded(false);
    expect(fn).not.toHaveBeenCalled();
    layout.toggleSecondaryExpanded();
    expect(fn).toHaveBeenCalledTimes(1);
    expect(layout.getSnapshot().secondaryExpanded).toBe(true);
    expect(new LayoutState(store).getSnapshot().secondaryExpanded).toBe(true);
  });

  it("hides and folds sections, and keeps both for the next session", () => {
    const store = memoryStorage();
    const layout = new LayoutState(store);
    layout.toggleHidden("capas");
    layout.toggleCollapsed("propiedades");
    const again = new LayoutState(store).getSnapshot();
    expect(again.hidden).toEqual(["capas"]);
    expect(again.collapsed).toEqual(["propiedades"]);
    layout.toggleHidden("capas");
    expect(layout.getSnapshot().hidden).toEqual([]);
  });

  it("drops unknown or duplicate section ids from saved data and restores missing ones", () => {
    const raw = JSON.stringify({
      main: ["propiedades", "propiedades", "nada"],
      secondary: ["propiedades", "alinear"],
      hidden: ["x", "variables", "variables"],
      collapsed: 7,
    });
    const snap = new LayoutState(memoryStorage({ [LAYOUT_KEY]: raw })).getSnapshot();
    expect(snap.main).toEqual(["propiedades", "capas"]);
    expect(snap.secondary).toEqual(["alinear", "variables"]);
    expect(snap.hidden).toEqual(["variables"]);
    expect(snap.collapsed).toEqual([]);
  });

  it("reorders sections within a column and moves sections between main and secondary", () => {
    const store = memoryStorage();
    const layout = new LayoutState(store);
    layout.moveSection("propiedades", "main", 0);
    expect(layout.getSnapshot().main).toEqual(["propiedades", "capas"]);
    layout.moveSection("alinear", "main", 99);
    expect(layout.getSnapshot().main).toEqual(["propiedades", "capas", "alinear"]);
    expect(layout.getSnapshot().secondary).toEqual(["variables"]);
    layout.moveToOtherColumn("capas");
    expect(layout.getSnapshot().main).toEqual(["propiedades", "alinear"]);
    expect(layout.getSnapshot().secondary).toEqual(["variables", "capas"]);
    expect(new LayoutState(store).getSnapshot()).toEqual(layout.getSnapshot());
  });

  it("does not notify when a section is already where it is sent", () => {
    const layout = new LayoutState(memoryStorage());
    const fn = vi.fn();
    layout.subscribe(fn);
    layout.moveSection("capas", "main", 0);
    layout.moveSection("propiedades", "main", 1);
    layout.moveSection("alinear", "secondary", 0);
    expect(fn).not.toHaveBeenCalled();
  });

  it("restores the default columns, visibility, folding, and compact secondary state", () => {
    const layout = new LayoutState(memoryStorage());
    layout.toggleHidden("capas");
    layout.toggleSecondaryExpanded();
    layout.moveToOtherColumn("alinear");
    layout.resetSections();
    const snap = layout.getSnapshot();
    expect(snap.main).toEqual(["capas", "propiedades"]);
    expect(snap.secondary).toEqual(["alinear", "variables"]);
    expect(snap.secondaryExpanded).toBe(false);
    expect(snap.hidden).toEqual([]);
    expect(snap.collapsed).toEqual([]);
  });
});
