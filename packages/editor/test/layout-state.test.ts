import { describe, expect, it, vi } from "vitest";
import {
  clampColumnWidth,
  LAYOUT_KEY,
  LayoutState,
  MAIN_PANEL_WIDTH,
  MAX_MAIN_PANEL_WIDTH,
  MAX_SECONDARY_PANEL_WIDTH,
  MIN_MAIN_PANEL_WIDTH,
  MIN_SECONDARY_PANEL_WIDTH,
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
  it("exposes default dock widths and safe resize bounds", () => {
    expect(MAIN_PANEL_WIDTH).toBe(320);
    expect(SECONDARY_EXPANDED_WIDTH).toBe(264);
    expect(SECONDARY_COMPACT_WIDTH).toBe(42);
    expect(MIN_MAIN_PANEL_WIDTH).toBeLessThan(MAIN_PANEL_WIDTH);
    expect(MAX_MAIN_PANEL_WIDTH).toBeGreaterThan(MAIN_PANEL_WIDTH);
    expect(MIN_SECONDARY_PANEL_WIDTH).toBeLessThan(SECONDARY_EXPANDED_WIDTH);
    expect(MAX_SECONDARY_PANEL_WIDTH).toBeGreaterThan(SECONDARY_EXPANDED_WIDTH);
  });

  it("starts with Capas above Propiedades in main, and Color + Paletas + Alinear + Variables + Historial in the compact secondary column", () => {
    const snap = new LayoutState(memoryStorage()).getSnapshot();
    expect(snap.main).toEqual(["capas", "propiedades"]);
    expect(snap.secondary).toEqual(["color", "paletas", "transparencia", "efectos", "alinear", "volumen", "variables", "historial"]);
    expect(snap.mainWidth).toBe(MAIN_PANEL_WIDTH);
    expect(snap.secondaryWidth).toBe(SECONDARY_EXPANDED_WIDTH);
    expect(snap.secondaryExpanded).toBe(false);
    expect(snap.hidden).toEqual([]);
    expect(snap.collapsed).toEqual([]);
  });

  it("ignores corrupt saved data and falls back to defaults", () => {
    for (const raw of ["{", "[]", "null", '{"main":"bad"}']) {
      const snap = new LayoutState(memoryStorage({ [LAYOUT_KEY]: raw })).getSnapshot();
      expect(snap.main).toEqual(["capas", "propiedades"]);
      expect(snap.secondary).toEqual(["color", "paletas", "transparencia", "efectos", "alinear", "volumen", "variables", "historial"]);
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
    expect(snap.secondary).toEqual(["alinear", "transparencia", "efectos", "color", "paletas", "volumen", "variables", "historial"]);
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
    expect(layout.getSnapshot().secondary).toEqual(["color", "paletas", "transparencia", "efectos", "volumen", "variables", "historial"]);
    layout.moveToOtherColumn("capas");
    expect(layout.getSnapshot().main).toEqual(["propiedades", "alinear"]);
    expect(layout.getSnapshot().secondary).toEqual(["color", "paletas", "transparencia", "efectos", "volumen", "variables", "historial", "capas"]);
    expect(new LayoutState(store).getSnapshot()).toEqual(layout.getSnapshot());
  });

  it("does not notify when a section is already where it is sent", () => {
    const layout = new LayoutState(memoryStorage());
    const fn = vi.fn();
    layout.subscribe(fn);
    layout.moveSection("capas", "main", 0);
    layout.moveSection("propiedades", "main", 1);
    layout.moveSection("color", "secondary", 0);
    expect(fn).not.toHaveBeenCalled();
  });

  it("restores the default columns, widths, visibility, folding, heights, and compact secondary state", () => {
    const layout = new LayoutState(memoryStorage());
    layout.toggleHidden("capas");
    layout.toggleSecondaryExpanded();
    layout.moveToOtherColumn("alinear");
    layout.setColumnWidth("main", 420);
    layout.setColumnWidth("secondary", 340);
    layout.setSectionHeight("capas", 340);
    layout.resetSections();
    const snap = layout.getSnapshot();
    expect(snap.main).toEqual(["capas", "propiedades"]);
    expect(snap.secondary).toEqual(["color", "paletas", "transparencia", "efectos", "alinear", "volumen", "variables", "historial"]);
    expect(snap.mainWidth).toBe(MAIN_PANEL_WIDTH);
    expect(snap.secondaryWidth).toBe(SECONDARY_EXPANDED_WIDTH);
    expect(snap.secondaryExpanded).toBe(false);
    expect(snap.hidden).toEqual([]);
    expect(snap.collapsed).toEqual([]);
    expect(snap.sectionHeights).toEqual({});
  });

  it("clamps, persists, and resets dock column widths while preserving canvas workspace", () => {
    const store = memoryStorage();
    const layout = new LayoutState(store);

    expect(clampColumnWidth("main", 100)).toBe(MIN_MAIN_PANEL_WIDTH);
    expect(clampColumnWidth("main", 999)).toBe(MAX_MAIN_PANEL_WIDTH);
    expect(clampColumnWidth("main", Number.NaN)).toBe(MAIN_PANEL_WIDTH);
    // On a 900px viewport with 264px secondary open, reserve 360px for workspace -> max 276px.
    expect(clampColumnWidth("main", 500, 900, 264)).toBe(276);

    layout.setColumnWidth("main", 420);
    layout.setColumnWidth("secondary", 330);
    const reloaded = new LayoutState(store).getSnapshot();
    expect(reloaded.mainWidth).toBe(420);
    expect(reloaded.secondaryWidth).toBe(330);

    layout.resetColumnWidth("main");
    layout.resetColumnWidth("secondary");
    expect(layout.getSnapshot().mainWidth).toBe(MAIN_PANEL_WIDTH);
    expect(layout.getSnapshot().secondaryWidth).toBe(SECONDARY_EXPANDED_WIDTH);
  });

  it("clamps, persists, and clears custom section heights", () => {
    const store = memoryStorage();
    const layout = new LayoutState(store);
    layout.setSectionHeight("capas", 40);
    expect(layout.getSnapshot().sectionHeights.capas).toBe(110);
    layout.setSectionHeight("capas", 420);
    expect(new LayoutState(store).getSnapshot().sectionHeights.capas).toBe(420);
    layout.setSectionHeight("capas", null);
    expect(layout.getSnapshot().sectionHeights).toEqual({});
  });

  it("saves and restores the floating toolbar", () => {
    const store = memoryStorage();
    const layout = new LayoutState(store);
    expect(layout.getSnapshot().floatingBar).toEqual({ visible: true, pin: null });
    layout.toggleFloatingBar();
    layout.setFloatingBarPin({ x: 40, y: 50 });
    expect(new LayoutState(store).getSnapshot().floatingBar).toEqual({ visible: false, pin: { x: 40, y: 50 } });
  });

  it("an older layout, or an invalid pin, gets the toolbar's defaults and keeps the rest", () => {
    for (const saved of ['{"mainWidth":400}', '{"mainWidth":400,"floatingBar":{"visible":"si","pin":{"x":null,"y":3}}}']) {
      const store = memoryStorage();
      store.setItem(LAYOUT_KEY, saved);
      const snap = new LayoutState(store).getSnapshot();
      expect(snap.floatingBar).toEqual({ visible: true, pin: null });
      expect(snap.mainWidth).toBe(400);
    }
  });

  it("the reset shows the floating toolbar again and unpins it", () => {
    const layout = new LayoutState(memoryStorage());
    layout.toggleFloatingBar();
    layout.setFloatingBarPin({ x: 40, y: 50 });
    layout.resetSections();
    expect(layout.getSnapshot().floatingBar).toEqual({ visible: true, pin: null });
  });
});
