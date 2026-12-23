import { describe, expect, it } from "vitest";
import {
  buildInitialUrl,
  clampWindowState,
  DEFAULT_DESKTOP_PORT,
  extractDocArgs,
  resolveDesktopPort,
} from "../src/helpers";

describe("desktop helpers", () => {
  it("extracts .vct and .vctt paths from argv and ignores flags/duplicates", () => {
    const args = extractDocArgs(
      ["--dev", "caja.vct", "/tmp/plantilla.vctt", "README.md", "./caja.vct", "/tmp/UPPER.VCT"],
      "/work",
    );
    expect(args).toEqual(["/work/caja.vct", "/tmp/plantilla.vctt", "/tmp/UPPER.VCT"]);
  });

  it("resolves desktop port from env with safe fallback", () => {
    expect(resolveDesktopPort({})).toBe(DEFAULT_DESKTOP_PORT);
    expect(resolveDesktopPort({ VECTOR_DESKTOP_PORT: "8123" })).toBe(8123);
    expect(resolveDesktopPort({ VECTOR_DESKTOP_PORT: "0" })).toBe(0);
    expect(resolveDesktopPort({ VECTOR_DESKTOP_PORT: "invalid" })).toBe(DEFAULT_DESKTOP_PORT);
  });

  it("builds initial URL with encoded hash for a document path", () => {
    expect(buildInitialUrl("http://127.0.0.1:7430")).toBe("http://127.0.0.1:7430/");
    expect(buildInitialUrl("http://127.0.0.1:7430/", "/home/u/mi caja.vct")).toBe(
      "http://127.0.0.1:7430/#/home/u/mi%20caja.vct",
    );
  });

  it("clamps window state and discards off-screen positions", () => {
    const displays = [{ x: 0, y: 0, width: 1920, height: 1080 }];
    expect(clampWindowState({ x: 100, y: 80, width: 1200, height: 700, maximized: true }, displays)).toEqual({
      x: 100,
      y: 80,
      width: 1200,
      height: 700,
      maximized: true,
    });
    expect(clampWindowState({ x: 5000, y: 5000, width: 400, height: 300 }, displays)).toEqual({
      width: 800,
      height: 560,
      maximized: false,
    });
  });
});
