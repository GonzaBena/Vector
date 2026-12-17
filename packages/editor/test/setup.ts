import { beforeEach, vi } from "vitest";
import { recordingContext } from "./recording-ctx";

// jsdom has no ResizeObserver and no 2D canvas (it would log "Not implemented"): components that
// mount the canvas get a no-op observer and a recording context. Tests may stub over these.
beforeEach(() => {
  if (typeof globalThis.sessionStorage !== "undefined") {
    globalThis.sessionStorage.clear();
  }
  if (typeof window !== "undefined" && window.location.hash !== "" && window.history?.replaceState) {
    window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);
  }
  if (typeof globalThis.ResizeObserver === "undefined") {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  }
  if (typeof HTMLCanvasElement !== "undefined") {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
      () => recordingContext() as unknown as CanvasRenderingContext2D,
    );
  }
});
