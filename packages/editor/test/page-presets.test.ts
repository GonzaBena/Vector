import { beforeEach, describe, expect, it } from "vitest";
import { findNewDocPreset, NEW_DOC_PRESETS, readRecentPresets, rememberPreset } from "../src/ui/page-presets";

function memoryStorage() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
}

describe("new document presets", () => {
  it("has unique ids and valid sizes", () => {
    const ids = NEW_DOC_PRESETS.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const p of NEW_DOC_PRESETS) expect(p.width > 0 && p.height > 0).toBe(true);
  });

  it("converts screen formats from px to mm at 96 ppi", () => {
    const hd = NEW_DOC_PRESETS.find((p) => p.id === "hd-1080")!;
    expect(hd.category).toBe("screen");
    expect(hd.px).toEqual([1920, 1080]);
    expect(hd.width).toBe(508);
    expect(hd.height).toBe(285.75);
  });

  it("finds a preset by size within 0.1 mm", () => {
    expect(findNewDocPreset({ width: 297.05, height: 210 })?.id).toBe("a4-l");
    expect(findNewDocPreset({ width: 301, height: 210 })).toBeUndefined();
  });

  describe("recent", () => {
    let storage: ReturnType<typeof memoryStorage>;
    beforeEach(() => (storage = memoryStorage()));

    it("remembers most recent first without duplicates, capped", () => {
      for (const id of ["a4-l", "a3-p", "a4-l", "a5-p"]) rememberPreset(id, storage);
      expect(readRecentPresets(storage)).toEqual(["a5-p", "a4-l", "a3-p"]);
      for (const p of NEW_DOC_PRESETS) rememberPreset(p.id, storage);
      expect(readRecentPresets(storage).length).toBe(8);
    });

    it("ignores unknown ids, corrupt data and missing storage", () => {
      storage.setItem("vector.recentPresets", '["nope","a4-p"]');
      expect(readRecentPresets(storage)).toEqual(["a4-p"]);
      storage.setItem("vector.recentPresets", "{bad");
      expect(readRecentPresets(storage)).toEqual([]);
      expect(readRecentPresets(null)).toEqual([]);
      expect(() => rememberPreset("a4-l", null)).not.toThrow();
    });
  });
});
